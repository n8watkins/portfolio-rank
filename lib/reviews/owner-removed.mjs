// The open question on /admin/review about a site whose verified owner has
// removed it (portfolio_owner, lib/games/claims.mjs). Whatever the answer,
// the site is not listed (pipeline/discovery/list.mjs,
// pipeline/review-additions.mjs), so there is nothing left to ask: the row is
// closed, with the reason. The hour a removal takes effect
// (worker/owner-removals.ts), and again by those two daily jobs. A removal
// that is only asked for waits out its day and may be cancelled, so its
// question stays open.
//
// The admin may take a removal back later. The question is then asked again,
// as long as an answer still does something: a closed row has no buttons and
// a batch asks about a site only once, so the site would otherwise wait for an
// answer nobody can give.
//
// Only a question whose answer would list the site ("relist"). One that asks
// to take it off the list or to look at it is the door's (./door.mjs).
import { NOT_ARCHIVED_SQL } from "../archived-key.mjs";
import { seen } from "../discovery/sites.mjs";
import { ownerMarks, ownerSiteKey } from "../ownership/same-site.mjs";
import { DISCOVERY_BATCH } from "./store.mjs";

/** Who closes such a row (its plain name: ./rule-names.mjs). */
export const REMOVED_ACTOR = "rule:owner-removed";
/** Why, as the page shows it ("Closed without acting: ..."). */
const REMOVED_WHY = "the site's verified owner removed it from PortfolioRank";

/** Whether an answer to a closed question still does something: discovery reads it only while the site is in review, any other confirm changes the site's own row. */
async function answerable(db, { batch, url }) {
  if (batch === DISCOVERY_BATCH) return (await seen(db, url))?.status === "review";
  return (await db.execute({ sql: "SELECT 1 FROM portfolios WHERE url = ?", args: [url] })).rows.length > 0;
}

/**
 * Closes the open questions about removed sites, under any spelling of the address, and asks again those this closed
 * whose removal was taken back (not while another question about the site is open). What a row said before stays on
 * it, such as who took an earlier answer back.
 * @param {any} db
 * @param {{ marks?: { isRemoved: (url: string) => boolean, isHeld: (url: string) => boolean }, now?: Date }} [o] marks: ownerMarks, when the caller has just read them
 * @returns {Promise<{ closed: number, reopened: number }>}
 */
export async function closeRemovedReviews(db, { marks, now = new Date() } = {}) {
  let rows;
  try {
    rows = (
      await db.execute({
        sql: `SELECT id, batch, url, proposed, status FROM status_reviews
              WHERE (status = 'pending' OR (status = 'closed' AND decided_by = ?)) AND ${NOT_ARCHIVED_SQL("url")} ORDER BY id`,
        args: [REMOVED_ACTOR],
      })
    ).rows.map((r) => ({ id: Number(r.id), batch: String(r.batch), url: String(r.url), relist: r.proposed === "relist", open: r.status === "pending" }));
  } catch (e) {
    if (/no such table/i.test(String(e?.message ?? e))) return { closed: 0, reopened: 0 };
    throw e;
  }
  const { isRemoved, isHeld } = marks ?? (await ownerMarks(db, { fresh: true }));
  const close = rows.filter((r) => r.open && r.relist && isRemoved(r.url));
  const asked = new Set(rows.filter((r) => r.open).map((r) => ownerSiteKey(r.url)));
  const again = [];
  for (const r of rows) {
    if (r.open || isRemoved(r.url) || isHeld(r.url) || asked.has(ownerSiteKey(r.url)) || !(await answerable(db, r))) continue;
    asked.add(ownerSiteKey(r.url));
    again.push(r);
  }
  if (!close.length && !again.length) return { closed: 0, reopened: 0 };
  const done = await db.batch(
    [
      ...close.map((r) => ({
        sql: `UPDATE status_reviews SET status = 'closed', decided_at = ?, decided_by = ?, applied = json_set(COALESCE(applied, '{}'), '$.closed', ?)
              WHERE id = ? AND status = 'pending'`,
        args: [now.toISOString(), REMOVED_ACTOR, REMOVED_WHY, r.id],
      })),
      // With the site's pictures of today: the old ones may be gone.
      ...again.map((r) => ({
        sql: `UPDATE status_reviews SET status = 'pending', decided_at = NULL, decided_by = NULL, applied = NULLIF(json_remove(applied, '$.closed'), '{}'),
                shot_key = COALESCE((SELECT p.shot_key FROM portfolios p WHERE p.url = status_reviews.url), shot_key)
              WHERE id = ? AND status = 'closed' AND decided_by = ?`,
        args: [r.id, REMOVED_ACTOR],
      })),
    ],
    "write"
  );
  const count = (results) => results.reduce((n, r) => n + r.rowsAffected, 0);
  return { closed: count(done.slice(0, close.length)), reopened: count(done.slice(close.length)) };
}

/** The two counts of a daily job's public summary; never an address. */
export const removalCounts = ({ removed, held }) => `${removed} left out (removed by the site's verified owner), ${held} waiting while a removal is on hold`;
