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

/** How far back purgeAddedProfiles looks, and how many profiles one purge takes. */
const PURGE_LOOKBACK_MS = 2 * 60 * 60 * 1000;
const PURGE_MAX = 100;

/**
 * Drops the edge's copies of the profiles of sites added in the last two hours, each hour (worker/index.ts). The
 * add drops the copy at once (lib/tools/server.ts remember), but Next keeps a page of its own for five minutes
 * (app/p/[slug] revalidate): a profile opened just before the add may still say that nobody added the site, and the
 * edge may take that page in for a day. `origin(url)` asks the app for the page past the edge, which makes Next
 * render an old one again; then `purge(urls)` drops the edge's. Two hours, because one run can come within those
 * five minutes, and the next one cannot. The newest PURGE_MAX, one purge call.
 * @param {{ execute: Function }} db
 * @param {{ origin: (url: string) => Promise<unknown>, purge: (urls: string[]) => Promise<boolean>, now?: Date }} o
 * @returns {Promise<{ purged: string[], failed: string[] }>}
 */
export async function purgeAddedProfiles(db, { origin, purge, now = new Date() }) {
  const { rows } = await db.execute({
    sql: `SELECT url FROM discovery_sites WHERE status = 'pending' AND source = 'tools' AND first_seen >= ? AND url IS NOT NULL
          ORDER BY first_seen DESC LIMIT ?`,
    args: [new Date(now.getTime() - PURGE_LOOKBACK_MS).toISOString(), PURGE_MAX],
  });
  const urls = rows.map((r) => String(r.url));
  if (!urls.length) return { purged: [], failed: [] };
  // A page the app fails to answer is purged all the same.
  for (const url of urls) await origin(url).catch(() => null);
  return (await purge(urls)) ? { purged: urls, failed: [] } : { purged: [], failed: urls };
}
