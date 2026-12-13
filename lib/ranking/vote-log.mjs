// The vote log (the votes table) as face-offs for the tier rating
// (lib/tiers-rating.mjs, lib/tiers-store.mjs loadFaceoffs).
//
// Only people's votes count (owner, 2026-12-13, docs/DECISIONS.md): a row
// whose rater_type is 'human'. A practice vote ('anon') counts once its
// visitor signs in and claims it, which turns it into a 'human' row. A row
// of the retired AI judge ('ai') is never read, whether or not the owner's
// cleanup (scripts/retire-ai-ranking.mjs) has deleted it yet.
import { validRanking } from "./engine.mjs";

/** The rater_type of the only votes that move a rating. */
export const COUNTED_RATER = "human";

/** "2026-11-10 13:00:00" (SQLite datetime) or any ISO string -> ISO UTC string. */
export function toIso(at) {
  if (at instanceof Date) return at.toISOString();
  const s = String(at ?? "");
  if (/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(s)) return `${s.replace(" ", "T")}.000Z`;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? s : d.toISOString();
}

/** A ranking (JSON text or array), or null. */
export function parseRanking(ranking) {
  if (ranking == null) return null;
  let r = ranking;
  if (typeof r === "string") {
    try {
      r = JSON.parse(r);
    } catch {
      return null;
    }
  }
  return validRanking(r) ? r : null;
}

/**
 * People's votes as face-offs, oldest first, without writing anything; null
 * when there is no votes table.
 * @returns {Promise<{ id: number, created_at: string, rater_type: string, rater_id: string, ranking: string[][], starred: number }[] | null>}
 */
export async function readVoteComparisons(db) {
  const have = new Set((await db.execute("PRAGMA table_info(votes)")).rows.map((r) => String(r.name)));
  if (!have.size) return null;
  const res = await db.execute({
    sql: `SELECT id, winner, loser, rater_type, rater_id, created_at, ${have.has("starred") ? "starred" : "0"} AS starred
          FROM votes WHERE rater_type = ? ORDER BY id`,
    args: [COUNTED_RATER],
  });
  return res.rows.map((r) => ({
    id: Number(r.id),
    created_at: toIso(r.created_at),
    rater_type: String(r.rater_type),
    rater_id: String(r.rater_id),
    ranking: [[String(r.winner)], [String(r.loser)]],
    starred: Number(r.starred) ? 1 : 0,
  }));
}
