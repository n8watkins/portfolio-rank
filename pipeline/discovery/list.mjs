// Lists the sites discovery cleared (docs/DISCOVERY.md "Joining the list"):
// each `approved` row goes into data/additions.json ({ name, url, source:
// "discovery" }) and data/feed.json, and becomes `listed`. The roster sync
// then lists it, the nightly capture measures it like every listed site, and
// its place starts from its code score.
//
// Pace (owner, 2026-12-13: nothing spikes): at most AUTO_LIST_PER_DAY sites
// the rule cleared a Pacific day, oldest first. Sites the owner confirmed on
// /admin/review are not capped, and go first. While AUTO_LISTING is off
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
// Run by the daily upstream sync before it rebuilds the feed
// (.github/workflows/sync-upstream.yml), so the additions go out with its
// data pull request. Does nothing while discovery has cleared nothing.
//   node pipeline/discovery/list.mjs [--dry-run]
// The trial tag stays in the database only (discovery_sites.trial): the
// additions file is public, the tag is not.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ensureDiscoveryTables, settle } from "../../lib/discovery/sites.mjs";
import { ownerMarks } from "../../lib/ownership/same-site.mjs";
import { closeRemovedReviews, removalCounts } from "../../lib/reviews/owner-removed.mjs";
import { listKey } from "../list-key.mjs";
import { excludedUrl, readJson } from "../exclusions.mjs";
import { quotaDay } from "../quota-day.mjs";
import { AUTO_LISTING, AUTO_LIST_PER_DAY } from "./confidence.mjs";
import { RULE_ACTOR, syncReviewDecisions } from "./route.mjs";

/** The `source` of the additions entries discovery writes. */
export const DISCOVERY_SOURCE = "discovery";

/**
 * Pure: which rows to list now and what the files become.
 * `approved`: [{ key, url, name, decidedBy, firstSeen }] oldest first;
 * `listed`: rows already listed ([{ key, url, name }]); `listedToday`: how
 * many the rule's pace has used today.
 * Returns { list: rows to mark listed, restored, excludedRows, additions, feed }.
 */
export function planDiscoveryAdditions({ approved, listed = [], listedToday = 0, perDay = AUTO_LIST_PER_DAY, additions, excluded, feed }) {
  const onFeed = new Set(feed.map((p) => listKey(p.url)));
  const inAdditions = new Set(additions.map((a) => listKey(a.url)));
  const out = new Set(excluded.map((e) => listKey(excludedUrl(e) ?? "")));
  const added = [];
  const list = [];
  const excludedRows = [];
  const restored = [];
  const take = (r) => {
    const k = listKey(r.url);
    if (!inAdditions.has(k) && !onFeed.has(k)) added.push({ name: String(r.name ?? "").trim() || r.url, url: r.url, source: DISCOVERY_SOURCE });
    inAdditions.add(k);
    onFeed.add(k);
  };
  for (const r of listed) {
    const k = listKey(r.url);
    if (out.has(k) || inAdditions.has(k) || onFeed.has(k)) continue;
    take(r);
    restored.push(r);
  }
  // The owner's confirmations first, then the rule's, oldest first, inside the day's pace.
  const owner = approved.filter((r) => r.decidedBy !== RULE_ACTOR);
  const rule = approved.filter((r) => r.decidedBy === RULE_ACTOR);
  let room = Math.max(0, perDay - listedToday);
  for (const r of [...owner, ...rule]) {
    const k = listKey(r.url);
    if (out.has(k)) {
      excludedRows.push(r);
      continue;
    }
    const byRule = r.decidedBy === RULE_ACTOR;
    // Already on the list (the community list has it now): listed, and it takes no place in the pace.
    const already = inAdditions.has(k) || onFeed.has(k);
    if (byRule && !already && room <= 0) continue;
    take(r);
    list.push(r);
    if (byRule && !already) room--;
  }
  return {
    list,
    restored,
    excludedRows,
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
    await db.execute("SELECT CAST(id AS TEXT) AS k, url, name, decided_by FROM discovery_sites WHERE status = 'approved' AND url IS NOT NULL ORDER BY first_seen, id")
  ).rows.map(rowOf);
  const listed = (await db.execute("SELECT CAST(id AS TEXT) AS k, url, name, decided_by FROM discovery_sites WHERE status = 'listed' AND url IS NOT NULL")).rows.map(rowOf);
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
      ],
      { now }
    );
  }
  return { decisions, listed: plan.list.length, added: plan.added.length, restored: plan.restored.length, excluded: plan.excludedRows.length, waiting: approved.length - plan.list.length - plan.excludedRows.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { pipelineDb } = await import("../roster.mjs");
  const ROOT = path.join(import.meta.dirname, "..", "..");
  const r = await listDiscovered(pipelineDb(ROOT), { dataDir: path.join(ROOT, "data"), dryRun: process.argv.includes("--dry-run") });
  const line = `Discovery: ${r.listed} listed (${r.added} new list entries, ${r.restored} put back), ${r.waiting} cleared and waiting for a later day, ${r.excluded} kept out by an exclusion; owner decisions: ${r.decisions.approved} confirmed, ${r.decisions.rejected} rejected`;
  console.log(line);
  const removals = `Discovery, owner removals: ${removalCounts({ removed: r.ownerRemoved, held: r.ownerHeld })}`;
  console.log(removals);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Discovery listings\n\n${line}.\n\n${removals}.\n`);
}
