// Relists the owner confirmed, or the review rule applied (/admin/review,
// lib/reviews/store.mjs), of sites that are no longer on data/feed.json, most
// of them dropped from the community list: each goes into
// data/additions.json ({ name, url, source: "review" }, our own entries, kept
// by generate_feed.py whatever the community list does) and into
// data/feed.json, and out of data/excluded.json when a "down" or
// "not_portfolio" entry keeps it out (the owner saw it working and judged it
// a portfolio). Owner requests and duplicates always stay excluded: a site its
// owner removed is never relisted here, and neither is a copy; nor is a site
// the owner ruled out on a later day than the relist (ownerRuledLater). An entry this
// script added whose relist was undone comes back out.
// A site its verified owner removed is left out as soon as the removal takes
// effect, before the exclusion that says so reaches the file, and one whose
// removal is on hold waits: it is listed with the first run after a cancel.
// The open questions about removed sites are closed here too
// (lib/reviews/owner-removed.mjs).
// Removals taken back (a "remove" row undone, such as the door's automatic
// removal, lib/reviews/door.mjs) count as relists too: when the weekly export
// already moved the site to data/excluded.json and off the feed, this is what
// lists it again (store.mjs undoneRemovals, owner 2026-11-16).
//
// Run by the daily upstream sync before it rebuilds the feed
// (.github/workflows/sync-upstream.yml), so a relist is listed within a day,
// and by the weekly health workflow before its data pull request
// (.github/workflows/health.yml). The roster sync then lists them again
// (pipeline/roster.mjs syncRoster).
//   node pipeline/review-additions.mjs [--dry-run]
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { normKey } from "./health.mjs";
import { excludedUrl, readJson } from "./exclusions.mjs";
import { pipelineDb } from "./roster.mjs";
import { confirmedRelists, undoneRemovals } from "../lib/reviews/store.mjs";
import { closeRemovedReviews, removalCounts } from "../lib/reviews/owner-removed.mjs";
import { ownerMarks } from "../lib/ownership/same-site.mjs";

/** Exclusion kinds a confirmed relist overrides. */
export const OVERRIDABLE = new Set(["down", "not_portfolio"]);

/**
 * True when the owner ruled the site out on a later day than the relist was
 * decided: an exclusion with decided_by "owner" and a `removed` day after the
 * relist's day. The newer ruling stands, so an old confirmed relist never
 * brings back a site the owner has since taken off the list (trixum.net and
 * michellebrenner.com, 2026-11-24). A removal on the same day as the relist,
 * or a relist with no date, keeps the old behaviour: the relist wins.
 */
export function ownerRuledLater(exclusion, relist) {
  if (typeof exclusion !== "object" || exclusion?.decided_by !== "owner") return false;
  const removed = String(exclusion.removed ?? "").slice(0, 10);
  const decided = String(relist?.decidedAt ?? "").slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(removed) && /^\d{4}-\d{2}-\d{2}$/.test(decided) && removed > decided;
}

/**
 * Pure: { added, unexcluded, blocked, additions, excluded, feed } without
 * writing. `relists`: [{ url, name }]; a site already on the feed or in
 * additions is left alone; one kept out by an owner request or as a
 * duplicate is `blocked`. `undone`: removals taken back ([{ url, name }],
 * store.mjs undoneRemovals); one counts as a relist only while our own
 * removal keeps it out (a "not_portfolio" exclusion) or this script already
 * brought it back (its additions entry), so an undo never relists a site the
 * community list itself dropped. `marks`: the removals the sites' own owners
 * asked for (lib/ownership/same-site.mjs ownerMarks); a relist of such a site
 * does nothing, neither adds it nor lifts its exclusion, and is in
 * `ownerRemoved` or, while the removal is on hold, `ownerHeld`. An entry that
 * is there already stays: its exclusion takes it off the list, and a removal
 * taken back needs it (pipeline/owner-removals.mjs).
 */
export function planReviewAdditions({ relists: confirmed, undone = [], additions: allAdditions, excluded, feed: allFeed, marks = null }) {
  const ours = new Set([
    ...excluded.filter((e) => typeof e === "object" && e?.kind === "not_portfolio").map((e) => normKey(e.url)),
    ...allAdditions.filter((a) => a?.source === "review").map((a) => normKey(a.url)),
  ]);
  const have = new Set(confirmed.map((r) => normKey(r.url)));
  const relists = [...confirmed, ...undone.filter((u) => ours.has(normKey(u.url)) && !have.has(normKey(u.url)))];
  // A relist taken back (an automatic apply undone): its entry, marked source "review", leaves additions and the feed.
  const wanted = new Set(relists.map((r) => normKey(r.url)));
  const withdrawn = allAdditions.filter((a) => a?.source === "review" && !wanted.has(normKey(a.url))).map((a) => a.url);
  const gone = new Set(withdrawn.map(normKey));
  const additions = allAdditions.filter((a) => !gone.has(normKey(a.url)));
  const feed = allFeed.filter((p) => !gone.has(normKey(p.url)));
  const onFeed = new Set(feed.map((p) => normKey(p.url)));
  const inAdditions = new Set(additions.map((a) => normKey(a.url)));
  const exclusionOf = new Map(excluded.map((e) => [normKey(excludedUrl(e)), e]));
  const added = [];
  const blocked = [];
  const ownerRemoved = [];
  const ownerHeld = [];
  const lift = new Set();
  for (const r of relists) {
    const key = normKey(r.url);
    const ex = exclusionOf.get(key);
    if (ex !== undefined) {
      const kind = typeof ex === "string" ? "down" : ex.kind ?? "down";
      if (!OVERRIDABLE.has(kind)) {
        blocked.push({ url: r.url, kind });
        continue;
      }
      if (ownerRuledLater(ex, r)) {
        blocked.push({ url: r.url, kind: "owner_ruling" });
        continue;
      }
    }
    const there = onFeed.has(key) || inAdditions.has(key);
    if (there && ex === undefined) continue;
    const kept = marks?.isRemoved(r.url) ? ownerRemoved : marks?.isHeld(r.url) ? ownerHeld : null;
    if (kept) {
      kept.push(r.url);
      continue;
    }
    if (ex !== undefined) lift.add(key);
    if (there) continue;
    inAdditions.add(key);
    onFeed.add(key);
    // generate_feed.py reads name, url and tagline; source marks the entries this script owns.
    added.push({ name: String(r.name ?? "").trim() || r.url, url: r.url, source: "review" });
  }
  const unexcluded = excluded.filter((e) => lift.has(normKey(excludedUrl(e)))).map(excludedUrl);
  return {
    added,
    unexcluded,
    withdrawn,
    blocked,
    ownerRemoved,
    ownerHeld,
    additions: [...additions, ...added],
    excluded: excluded.filter((e) => !lift.has(normKey(excludedUrl(e)))),
    feed: [...feed, ...added.map(({ name, url }) => ({ name, url }))],
  };
}

/**
 * The whole step: reads the answers, the removals and the data files, plans,
 * and (unless dryRun) writes the files and closes the open questions about
 * removed sites. Returns the plan, with how many questions it `closed` and
 * `reopened`.
 * @param {any} db
 * @param {{ dataDir: string, now?: Date, dryRun?: boolean }} o
 */
export async function relistConfirmed(db, { dataDir, now = new Date(), dryRun = false }) {
  const file = (f) => path.join(dataDir, f);
  const marks = await ownerMarks(db, { fresh: true });
  const plan = planReviewAdditions({
    relists: await confirmedRelists(db),
    undone: await undoneRemovals(db),
    additions: readJson(file("additions.json"), []),
    excluded: readJson(file("excluded.json"), []),
    feed: readJson(file("feed.json"), []),
    marks,
  });
  if ((plan.added.length || plan.unexcluded.length || plan.withdrawn.length) && !dryRun) {
    fs.writeFileSync(file("additions.json"), `${JSON.stringify(plan.additions, null, 2)}\n`);
    fs.writeFileSync(file("excluded.json"), `${JSON.stringify(plan.excluded, null, 2)}\n`);
    fs.writeFileSync(file("feed.json"), `${JSON.stringify(plan.feed, null, 2)}\n`);
  }
  const questions = dryRun ? { closed: 0, reopened: 0 } : await closeRemovedReviews(db, { marks, now });
  return { ...plan, ...questions };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const ROOT = path.join(import.meta.dirname, "..");
  const r = await relistConfirmed(pipelineDb(ROOT), { dataDir: path.join(ROOT, "data"), dryRun: process.argv.includes("--dry-run") });
  const line =
    `Owner-confirmed relists: ${r.added.length} added, ${r.unexcluded.length} no longer excluded, ${r.withdrawn.length} withdrawn (undone), ${r.blocked.length} blocked (owner request or duplicate), ` +
    `${removalCounts({ removed: r.ownerRemoved.length, held: r.ownerHeld.length })}; ` +
    `review questions about sites their owners removed: ${r.closed} closed, ${r.reopened} asked again`;
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Owner-confirmed relists\n\n${line}.\n`);
}
