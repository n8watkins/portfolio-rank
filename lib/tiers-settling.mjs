// How far the library is from settled (owner, 2026-11-13): the face-offs it
// would take for every member to reach SETTLED_FACEOFFS, and how long that is
// at a given pace of people's votes, the only votes that count (owner,
// 2026-12-13). A projection only: nothing here spends anything.
// scripts/settling.mjs prints it for a database; RANKING.md "Settling" keeps
// the latest numbers.
import { SETTLED_FACEOFFS } from "./tiers.mjs";

const round2 = (x) => Math.round(x * 100) / 100;

/**
 * The plan for a library: `faceoffs` is each member's face-off count now.
 * Each vote gives both sides one face-off, so at best (two sites that both
 * still need face-offs every time) the votes needed are half the missing
 * total.
 * { members, settled, missing (face-offs short, summed over members),
 *   pairs (all distinct pairs of members), people (people's votes needed) }.
 * @param {number[]} faceoffs
 * @param {{ target?: number }} [options]
 */
export function settlingPlan(faceoffs, { target = SETTLED_FACEOFFS } = {}) {
  const members = faceoffs.length;
  const missing = round2(faceoffs.reduce((s, f) => s + Math.max(0, target - (Number(f) || 0)), 0));
  const settled = faceoffs.filter((f) => round2(Number(f) || 0) >= target).length;
  return { members, settled, missing, pairs: (members * (members - 1)) / 2, people: Math.ceil(missing / 2) };
}

/** Days to do `count` at `perDay` a day (whole days, rounded up). */
export const daysAt = (count, perDay) => (count && perDay > 0 ? Math.ceil(count / perDay) : 0);
