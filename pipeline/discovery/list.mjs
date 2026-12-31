// Lists the sites discovery cleared (docs/DISCOVERY.md "Joining the list"):
// each `approved` row goes into data/additions.json ({ name, url, source:
// "discovery" }) and data/feed.json, and becomes `listed`. The roster sync
// then lists it, the nightly capture measures it like every listed site, and
// its place starts from its code score.
//
// Pace (owner, 2026-12-13: nothing spikes): at most AUTO_LIST_PER_DAY sites
// the rule cleared a Pacific day, oldest first, is-a.dev names after all the
// others (owner, 2026-12-28). Sites the owner confirmed on /admin/review are
// not capped, and go first. While AUTO_LISTING is off
// (confidence.mjs), only those are listed and the rule's wait.
//
// A site its verified owner removed is never listed, whoever cleared it, and
// leaves discovery for good (leaveOutRemoved). While a removal waits out its
// day the site waits too, neither listed nor dropped: after a cancel the next
// run lists it as if nothing had been asked.
//
// Every run also puts back any `listed` row whose entry is missing from
// additions.json (a data pull request that never merged), unless an
// exclusion keeps it out: a site removed later (the trial's cleanup, an
// owner's removal, the health check) is never listed again by this.
//
// Each site is listed once: a cleared address is compared with the list and
// the exclusions by site (known.mjs), as another address of its site may have
// been listed, or taken off, while it waited. While a site is on the list, no
// other address of it is listed: what the rule cleared is dropped, and an
// address the owner confirmed waits, as the owner may be taking the other one
// off. A site taken off stays off at every address, except one the owner
// confirmed: that one is kept out only when it was itself taken off, or when
// the person whose site it is asked for that. Of one site's cleared addresses
// the nearest to its home page is listed, the owner's before the rule's.
//
// Run by the daily upstream sync before it rebuilds the feed
// (.github/workflows/sync-upstream.yml), so the additions go out with its
// data pull request. Does nothing while discovery has cleared nothing.
//   node pipeline/discovery/list.mjs [--dry-run]
// The trial tag stays in the database only (discovery_sites.trial): the
// additions file is public, the tag is not.
//
// Before it lists anything, the script takes back the owner's confirmations
// that were undone, off the list included (taken-back.mjs).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ensureDiscoveryTables, settle } from "../../lib/discovery/sites.mjs";
import { ownerMarks } from "../../lib/ownership/same-site.mjs";
import { closeRemovedReviews, removalCounts } from "../../lib/reviews/owner-removed.mjs";
import { listKey } from "../list-key.mjs";
import { excludedUrl, readJson } from "../exclusions.mjs";
import { quotaDay } from "../quota-day.mjs";
import { AUTO_LISTING, AUTO_LIST_PER_DAY, LAST_SOURCE } from "./confidence.mjs";
import { depth, siteScope } from "./known.mjs";
import { normalizeCandidate } from "./normalize.mjs";
import { RULE_ACTOR, syncReviewDecisions } from "./route.mjs";

/** The `source` of the additions entries discovery writes. */
export const DISCOVERY_SOURCE = "discovery";

/** The page and the site (known.mjs) of an address, spelled one way. A platform's address (normalize.mjs) is a site of its own. */
const placeOf = (url) => {
  const n = normalizeCandidate(url);
  return n.ok ? { page: n.key, site: siteScope(n.key) } : { page: listKey(url), site: listKey(url) };
};

/** The pages and the sites of a list's addresses; `out`: the pages to leave out. */
const placesOf = (urls, out = new Set()) => {
  const places = urls.map(placeOf).filter((p) => !out.has(p.page));
  return { pages: new Set(places.map((p) => p.page)), sites: new Set(places.map((p) => p.site)) };
};

/** One site's rows side by side, at the place of its first: the nearest to its home page first. */
const homeFirst = (rows) => {
  const far = (r) => depth(placeOf(r.url).page);
  return [...Map.groupBy(rows, (r) => placeOf(r.url).site).values()].flatMap((site) => site.sort((a, b) => far(a) - far(b)));
};

/**
 * Pure: which rows to list now and what the files become.
 * `approved`: [{ key, url, name, decidedBy, source }] oldest first;
 * `listed`: rows already listed ([{ key, url, name }]); `listedToday`: how
 * many the rule's pace has used today.
 * Returns { list: rows to mark listed, restored, excludedRows, duplicates: the rule's rows whose
 * site is on the list at another address, behind: the owner's, which wait, additions, feed }.
 */
export function planDiscoveryAdditions({ approved, listed = [], listedToday = 0, perDay = AUTO_LIST_PER_DAY, additions, excluded, feed }) {
  const off = placesOf(excluded.map((e) => excludedUrl(e) ?? ""));
  // An entry taken off may still be in additions.json: it is not on the list.
  const on = placesOf([...feed, ...additions].map((e) => e.url), off.pages);
  const askedOff = placesOf(excluded.filter((e) => e?.kind === "owner_request").map((e) => excludedUrl(e) ?? ""));
  // `settled`: this very address was confirmed by the owner or listed before, so another page of its site taken off does not count against it.
  const keptOut = (at, settled) => off.pages.has(at.page) || (settled ? askedOff : off).sites.has(at.site);
  const added = [];
  const list = [];
  const excludedRows = [];
  const duplicates = [];
  const behind = [];
  const restored = [];
  const take = (r, at) => {
    // Without a person's name the entry has its domain, as the site shows any portfolio without one.
    added.push({ name: String(r.name ?? "").trim() || at.page.split("/")[0], url: r.url, source: DISCOVERY_SOURCE });
    on.sites.add(at.site);
  };
  for (const r of listed) {
    const at = placeOf(r.url);
    if (keptOut(at, true) || on.sites.has(at.site)) continue;
    take(r, at);
    restored.push(r);
  }
  // The owner's confirmations first, then the rule's, oldest first, inside the day's pace. LAST_SOURCE's go after all
  // others; a site with a cleared row from another source too has that row's place.
  const owner = homeFirst(approved.filter((r) => r.decidedBy !== RULE_ACTOR));
  const cleared = approved.filter((r) => r.decidedBy === RULE_ACTOR);
  const rule = homeFirst([...cleared.filter((r) => r.source !== LAST_SOURCE), ...cleared.filter((r) => r.source === LAST_SOURCE)]);
  let room = Math.max(0, perDay - listedToday);
  for (const r of [...owner, ...rule]) {
    const at = placeOf(r.url);
    const byRule = r.decidedBy === RULE_ACTOR;
    // Already on the list (the community list has it now): listed, and it takes no place in the pace.
    if (on.pages.has(at.page)) list.push(r);
    else if (keptOut(at, !byRule)) excludedRows.push(r);
    else if (on.sites.has(at.site)) (byRule ? duplicates : behind).push(r);
    else if (!byRule || room > 0) {
      take(r, at);
      list.push(r);
      if (byRule) room--;
    }
  }
  return {
    list,
    restored,
    excludedRows,
    duplicates,
    behind,
    added,
    additions: [...additions, ...added],
    feed: [...feed, ...added.map(({ name, url }) => ({ name, url }))],
  };
}

/** How many sites the rule listed in the Pacific day of `now`. */
export async function listedToday(db, now = new Date()) {
  const { start } = quotaDay(now);
  const r = await db.execute({
    sql: "SELECT COUNT(*) AS n FROM discovery_sites WHERE status = 'listed' AND decided_by = ? AND listed_at >= ?",
    args: [RULE_ACTOR, start.toISOString()],
  });
  return Number(r.rows[0]?.n ?? 0);
}

const rowOf = (r) => ({
  key: String(r.k),
  url: String(r.url),
  name: r.name == null ? null : String(r.name),
  decidedBy: r.decided_by == null ? null : String(r.decided_by),
  source: String(r.source),
});

/**
 * Sites that are cleared or in the owner's review while their verified owner removed them: dropped for good, as
 * the route drops one it meets first (route.mjs), and their open question on /admin/review is closed. A removal
 * still on hold changes nothing here. Returns how many sites are in each case; a dry run only counts.
 */
async function leaveOutRemoved(db, { marks, now, dryRun }) {
  const rows = (
    await db.execute(
      `SELECT CAST(id AS TEXT) AS k, url FROM discovery_sites WHERE status = 'approved' AND url IS NOT NULL
       UNION ALL SELECT CAST(id AS TEXT) AS k, url FROM discovery_sites WHERE status = 'review' AND url IS NOT NULL`
    )
  ).rows.map(rowOf);
  const removed = rows.filter((r) => marks.isRemoved(r.url));
  if (!dryRun) {
    await settle(db, removed.map((r) => ({ key: r.key, status: "dropped", reason: "owner_removed" })), { now });
    await closeRemovedReviews(db, { marks, now });
  }
  return { ownerRemoved: removed.length, ownerHeld: rows.filter((r) => marks.isHeld(r.url)).length };
}

/**
 * The daily run: reads the owner's answers, leaves out what the sites' own
 * owners removed (leaveOutRemoved), and lists the rest (listCleared).
 * Returns the counts of all three.
 * @param {any} db
 * @param {{ dataDir: string, now?: Date, dryRun?: boolean, perDay?: number }} o
 */
export async function listDiscovered(db, { dataDir, now = new Date(), dryRun = false, perDay = AUTO_LISTING ? AUTO_LIST_PER_DAY : 0 }) {
  await ensureDiscoveryTables(db);
  const decisions = dryRun ? { approved: 0, rejected: 0 } : await syncReviewDecisions(db, { now });
  const marks = await ownerMarks(db, { fresh: true });
  const left = await leaveOutRemoved(db, { marks, now, dryRun });
  return { ...(await listCleared(db, { dataDir, now, dryRun, perDay, decisions, marks })), ...left };
}

/**
 * Reads the database and the data files, plans, and (unless dryRun) writes
 * the files and marks the rows. A site its verified owner removed, or asked
 * to remove, is not in the plan; one on hold counts as waiting. Returns the plan's counts.
 */
async function listCleared(db, { dataDir, now, dryRun, perDay, decisions, marks }) {
  const mayList = (r) => !marks.isRemoved(r.url) && !marks.isHeld(r.url);
  const approved = (
    await db.execute("SELECT CAST(id AS TEXT) AS k, url, name, decided_by, source FROM discovery_sites WHERE status = 'approved' AND url IS NOT NULL ORDER BY first_seen, id")
  ).rows.map(rowOf);
  const listed = (await db.execute("SELECT CAST(id AS TEXT) AS k, url, name, decided_by, source FROM discovery_sites WHERE status = 'listed' AND url IS NOT NULL")).rows.map(rowOf);
  const file = (f) => path.join(dataDir, f);
  const plan = planDiscoveryAdditions({
    approved: approved.filter(mayList),
    listed: listed.filter(mayList),
    listedToday: await listedToday(db, now),
    perDay,
    additions: readJson(file("additions.json"), []),
    excluded: readJson(file("excluded.json"), []),
    feed: readJson(file("feed.json"), []),
  });
  if (!dryRun) {
    if (plan.added.length) {
      // Files first: a row is marked listed only once its entry is written (and a lost write is put back next run).
      fs.writeFileSync(file("additions.json"), `${JSON.stringify(plan.additions, null, 2)}\n`);
      fs.writeFileSync(file("feed.json"), `${JSON.stringify(plan.feed, null, 2)}\n`);
    }
    const at = now.toISOString();
    await settle(
      db,
      [
        ...plan.list.map((r) => ({ key: r.key, status: "listed", listedAt: at })),
        ...plan.excludedRows.map((r) => ({ key: r.key, status: "dropped", reason: "excluded" })),
        ...plan.duplicates.map((r) => ({ key: r.key, status: "dropped", reason: "duplicate" })),
      ],
      { now }
    );
  }
  const [excluded, duplicates] = [plan.excludedRows.length, plan.duplicates.length];
  const waiting = approved.length - plan.list.length - excluded - duplicates;
  return { decisions, listed: plan.list.length, added: plan.added.length, restored: plan.restored.length, excluded, duplicates, waiting, behind: plan.behind.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { pipelineDb } = await import("../roster.mjs");
  const { takeBackUndone } = await import("./taken-back.mjs");
  const ROOT = path.join(import.meta.dirname, "..", "..");
  const back = await takeBackUndone(pipelineDb(ROOT), { dataDir: path.join(ROOT, "data"), dryRun: process.argv.includes("--dry-run") });
  const undone = `Discovery, confirmations taken back: ${back.waiting} back in review, ${back.dropped} left off, ${back.unlisted} list entries taken out`;
  console.log(undone);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Discovery, taken back\n\n${undone}.\n\n`);
  const r = await listDiscovered(pipelineDb(ROOT), { dataDir: path.join(ROOT, "data"), dryRun: process.argv.includes("--dry-run") });
  const behind = r.behind ? `, ${r.behind} of them confirmed by the owner, until another address of the site leaves the list` : "";
  const line = `Discovery: ${r.listed} listed (${r.added} new list entries, ${r.restored} put back), ${r.waiting} cleared and waiting for a later day${behind}, ${r.excluded} kept out by an exclusion, ${r.duplicates} of a site already listed at another address; owner decisions: ${r.decisions.approved} confirmed, ${r.decisions.rejected} rejected`;
  console.log(line);
  const removals = `Discovery, owner removals: ${removalCounts({ removed: r.ownerRemoved, held: r.ownerHeld })}`;
  console.log(removals);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Discovery listings\n\n${line}.\n\n${removals}.\n`);
}
