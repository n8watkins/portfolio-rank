// The rating behind tiers by ELO (lib/tiers.mjs): every face-off replayed in
// time order through OpenSkill (lib/ranking/engine.mjs, Plackett-Luce), from
// a start that comes from code checks (no AI-grade seed).
//
// Only a person's vote counts: fully, and a Superstar vote twice, as in the
// ELO board. A practice vote never does, and neither does a vote of the
// retired AI judge (rater_type "ai"; owner, 2026-12-13, docs/DECISIONS.md):
// one in the list is skipped, so it moves no rating, no face-off count and
// no win.
//
// Pure and deterministic: the same face-offs always give the same ratings.
// Kept apart from lib/tiers.mjs so the browser never loads OpenSkill.
import { rateRanking } from "./ranking/engine.mjs";
import { MU, SIGMA_UNSURE, STARRED_WEIGHT } from "./ranking/config.mjs";
import { COUNTED_RATER, parseRanking, toIso } from "./ranking/vote-log.mjs";

/**
 * Rates every portfolio from its face-offs.
 *   faceoffs  [{ id, created_at, rater_type, ranking (winner first, JSON or
 *             array), starred }], as lib/ranking/vote-log.mjs reads the vote log
 *   seeds     url -> { mu, sigma }: starting ratings from automated checks
 *             (lib/tiers-store.mjs); anyone else starts fresh
 * Returns url -> { mu, sigma, faceoffs, wins, losses, won } for every seeded
 * portfolio and every one with face-offs (anyone else has the fresh rating).
 * No vote is invented: a seed is only where the replay starts.
 */
export function rateFaceoffs(faceoffs, { seeds = new Map() } = {}) {
  const state = new Map();
  for (const [url, s] of seeds) state.set(url, { mu: s.mu, sigma: s.sigma, faceoffs: 0, wins: 0, losses: 0, won: 0 });
  const get = (url) => state.get(url) ?? { mu: MU, sigma: SIGMA_UNSURE, faceoffs: 0, wins: 0, losses: 0, won: 0 };
  const events = faceoffs
    .filter((c) => c && c.rater_type === COUNTED_RATER)
    .map((c) => ({ c, at: toIso(c.created_at), id: Number(c.id ?? 0) }))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id - b.id));
  for (const { c } of events) {
    const ranking = parseRanking(c.ranking);
    // A face-off is one winner and one loser.
    if (!ranking || ranking.length !== 2 || ranking[0].length !== 1 || ranking[1].length !== 1) continue;
    const out = rateRanking(get, ranking, c.starred ? STARRED_WEIGHT : 1);
    if (!out) continue;
    const [winner, loser] = [ranking[0][0], ranking[1][0]];
    for (const [url, r] of out) {
      const s = get(url);
      const won = url === winner ? 1 : 0;
      state.set(url, { mu: r.mu, sigma: r.sigma, faceoffs: s.faceoffs + 1, wins: s.wins + won, losses: s.losses + (url === loser ? 1 : 0), won: s.won + won });
    }
  }
  return state;
}
