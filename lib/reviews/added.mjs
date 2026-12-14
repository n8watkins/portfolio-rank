// A site added through /add, as the review queue and its profile know it
// (the nightly side is pipeline/added.mjs). Shared by the app, the pipeline and
// the daily Lighthouse refresh, so it reads only the database.

/** The review batch and group of an added site's row (components/admin/StatusReviewQueue.tsx labels it). */
export const ADDED_BATCH = "added";
export const ADDED_GROUP = "added";

/** SQL: a portfolios row (alias `p`) that is an added site, not on the list. */
export const ADDED_SQL = (p = "portfolios") => `(${p}.added_at IS NOT NULL AND ${p}.delisted_at IS NOT NULL)`;

/**
 * Where an added site stands with the owner, for its profile: "waiting" (its row is pending), "approved"
 * (confirmed: it is listed with the next daily list update), "declined" (rejected), or null (no row yet).
 * @param {{ execute: Function }} db
 * @param {string} url
 * @returns {Promise<"waiting" | "approved" | "declined" | null>}
 */
export async function addedReview(db, url) {
  try {
    const row = (
      await db.execute({
        sql: "SELECT status FROM status_reviews WHERE batch = ? AND url = ? ORDER BY id DESC LIMIT 1",
        args: [ADDED_BATCH, url],
      })
    ).rows[0];
    if (!row) return null;
    const s = String(row.status);
    return s === "pending" ? "waiting" : s === "confirmed" || s === "auto_applied" ? "approved" : s === "rejected" ? "declined" : null;
  } catch (e) {
    if (/no such table/i.test(String(e?.message ?? e))) return null;
    throw e;
  }
}
