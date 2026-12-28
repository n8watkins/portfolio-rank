// The decisions discovery made on its own (lib/discovery/sites.mjs decisionLog), read back for
// the owner: what it listed, dropped and sent to his review, with what he decided on each
// review since. Read by scripts/discovery-decisions.mjs and the trial week's closing email
// (pipeline/discovery/trial-end.mjs). Reads only.
import { DISCOVERY_BATCH } from "../reviews/store.mjs";

/**
 * @typedef {{ url: string, outcome: string, reason: string | null, by: string, at: string, confirmed: string | null, owner?: string }} Decision
 */

/** The owner's answer on a discovery review row, in plain words; closed: a rule closed it before they answered (somebody added the site, say). */
const OWNER_ANSWER = { confirmed: "approved", auto_applied: "approved", rejected: "rejected", pending: "waiting", closed: "closed" };

/**
 * The logged decisions in a window, the latest per site (a site rechecked twice shows once),
 * grouped as { listed, dropped, review } with the drops counted by reason; each review row
 * carries `owner`: approved, rejected, waiting or closed.
 * @param {any} db
 * @param {{ since: string, until?: string | null }} o
 */
export async function decisionsIn(db, { since, until = null }) {
  const rows = (
    await db.execute({
      sql: `SELECT d.url, d.outcome, d.reason, d.decided_by, d.at, d.confirmed,
                   (SELECT r.status FROM status_reviews r WHERE r.url = d.url AND r.batch = ?) AS owner
            FROM discovery_decisions d
            WHERE d.at >= ? AND (? IS NULL OR d.at < ?)
              AND d.id = (SELECT MAX(x.id) FROM discovery_decisions x WHERE x.site_key = d.site_key AND x.at >= ? AND (? IS NULL OR x.at < ?))
            ORDER BY d.outcome, d.reason, d.url`,
      args: [DISCOVERY_BATCH, since, until, until, since, until, until],
    })
  ).rows.map((r) => ({
    url: String(r.url),
    outcome: String(r.outcome),
    reason: r.reason == null ? null : String(r.reason),
    by: String(r.decided_by),
    at: String(r.at),
    confirmed: r.confirmed == null ? null : String(r.confirmed),
    ...(String(r.outcome) === "review" ? { owner: OWNER_ANSWER[String(r.owner)] ?? "waiting" } : {}),
  }));
  const listed = rows.filter((r) => r.outcome === "listed");
  const dropped = rows.filter((r) => r.outcome === "dropped");
  const review = rows.filter((r) => r.outcome === "review");
  const byReason = {};
  for (const r of dropped) byReason[r.reason ?? "unknown"] = (byReason[r.reason ?? "unknown"] ?? 0) + 1;
  return { since, until, listed, dropped, review, byReason };
}
