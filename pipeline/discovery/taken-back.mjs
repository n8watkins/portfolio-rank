// "Add to the list" on a site discovery found, taken back with Undo on
// /admin/review. The daily sync runs this before it lists anything (list.mjs):
// a site cleared or listed by that answer goes back to the owner's review, or
// is dropped as not a portfolio when the owner has pressed "Leave it off"
// since, and its entry leaves data/additions.json and data/feed.json.
//
// Only an entry discovery wrote is taken out: a site that is on the list some
// other way (the community list, another review) stays. The entry is looked
// for on every run while the answer stands, so one that comes back with a data
// pull request that never merged is taken out again.
import fs from "node:fs";
import path from "node:path";
import { ensureDiscoveryTables, seenKey, settle } from "../../lib/discovery/sites.mjs";
import { DISCOVERY_BATCH, ensureReviewSchema } from "../../lib/reviews/store.mjs";
import { readJson } from "../exclusions.mjs";
import { listKey } from "../list-key.mjs";
import { RULE_ACTOR } from "./route.mjs";

/** The `source` of discovery's entries (list.mjs DISCOVERY_SOURCE, which imports the other way). */
const SOURCE = "discovery";

/**
 * Returns { waiting: sites back in review, dropped, unlisted: entries taken
 * out }. A dry run only counts.
 * @param {any} db
 * @param {{ dataDir: string, now?: Date, dryRun?: boolean }} o
 */
export async function takeBackUndone(db, { dataDir, now = new Date(), dryRun = false }) {
  await ensureDiscoveryTables(db);
  await ensureReviewSchema(db);
  // The few review rows that carry an Undo first, then each site by its key: asked the other way round,
  // this would read the whole seen-set.
  const answers = (
    await db.execute({
      sql: `SELECT url, status, decided_by, undone_by FROM status_reviews
            WHERE batch = ? AND undone_at IS NOT NULL AND status IN ('pending', 'rejected')`,
      args: [DISCOVERY_BATCH],
    })
  ).rows;
  const rows = [];
  for (const r of answers) {
    const key = seenKey(String(r.url));
    const site = (await db.execute({ sql: "SELECT status, decided_by FROM discovery_sites WHERE id = ?", args: [BigInt(key)] })).rows[0];
    // A site the rule cleared, or one that joins some other way by now, does not hang on this answer.
    if (!site || !["approved", "listed", "review", "dropped"].includes(String(site.status)) || site.decided_by === RULE_ACTOR) continue;
    rows.push({ key, url: r.url, site: site.status, answer: r.status, decided_by: r.decided_by, undone_by: r.undone_by });
  }

  const keys = new Set(rows.map((r) => listKey(String(r.url))));
  const file = (f) => path.join(dataDir, f);
  const additions = readJson(file("additions.json"), []);
  const ours = (a) => a?.source === SOURCE && keys.has(listKey(a.url ?? ""));
  const kept = additions.filter((a) => !ours(a));
  const unlisted = additions.length - kept.length;
  if (unlisted && !dryRun) {
    const still = new Set(kept.map((a) => listKey(a?.url ?? "")));
    const gone = new Set(additions.filter(ours).map((a) => listKey(a.url)).filter((k) => !still.has(k)));
    const feed = readJson(file("feed.json"), []).filter((p) => !gone.has(listKey(p?.url ?? "")));
    // Files first, as when listing: a run that stops here is finished by the next one.
    fs.writeFileSync(file("additions.json"), `${JSON.stringify(kept, null, 2)}\n`);
    fs.writeFileSync(file("feed.json"), `${JSON.stringify(feed, null, 2)}\n`);
  }

  const moves = rows
    .filter((r) => ["approved", "listed"].includes(String(r.site)))
    .map((r) =>
      String(r.answer) === "rejected"
        ? { key: r.key, status: "dropped", reason: "not_portfolio", decidedBy: String(r.decided_by ?? "owner") }
        : { key: r.key, status: "review", decidedBy: String(r.undone_by ?? "owner") }
    );
  if (!dryRun) await settle(db, moves, { now });
  const dropped = moves.filter((m) => m.status === "dropped").length;
  return { waiting: moves.length - dropped, dropped, unlisted };
}
