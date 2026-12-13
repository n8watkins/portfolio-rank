// The ELO board's arithmetic (the ratings table), in plain JavaScript so the
// app (lib/elo.ts) and the rebuild from the vote log (lib/elo-rebuild.mjs)
// take the same step.

export const BASE_ELO = 1200;
/** How far one vote can move a rating; a Superstar vote uses twice this. */
export const K = 32;
export const K_STARRED = 64;

/**
 * Direction-independent key for a matchup, so "A beat B" and "B beat A" map to
 * the same value. Backs the UNIQUE(rater_id, pair_key) index that enforces
 * one vote per pair per rater atomically (no check-then-insert race). The
 * separator must be a byte that can't appear in a URL and isn't NUL (SQLite
 * truncates stored TEXT at a NUL byte) - a newline satisfies both.
 * @param {string} a
 * @param {string} b
 */
export function pairKey(a, b) {
  return [a, b].sort().join("\n");
}

/**
 * Zero-sum ELO step: the loser loses exactly what the winner gains (rounded
 * once), so a vote can be reverted by applying the same delta in reverse.
 * @param {number} winnerElo
 * @param {number} loserElo
 * @param {number} [k]
 */
export function eloUpdate(winnerElo, loserElo, k = K) {
  const expectedWin = 1 / (1 + 10 ** ((loserElo - winnerElo) / 400));
  const gain = Math.round(k * (1 - expectedWin));
  return { winner: winnerElo + gain, loser: loserElo - gain, delta: gain };
}
