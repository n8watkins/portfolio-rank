// Where a site stands in the ranked list, said as one of five bands beside
// its code score (components/profile-next/ProfileNext.tsx CodeScore), from
// its place (1 is the best) and how many sites are ranked. A percentage read
// badly for the weak end: place 1,878 of 2,086 is "top 91%", which sounds
// like praise. The bands name the part of the list the site is in, and the
// page colours them from good to weak.

/**
 * @typedef {"top10" | "top25" | "topHalf" | "bottomHalf" | "bottom25"} RankBandId
 * @typedef {{ id: RankBandId, label: string }} RankBand
 */

/** Best first. `within` is the share of the list, from the top, the band reaches (whole numbers, so the edges are exact). */
export const RANK_BANDS = /** @type {const} */ ([
  { id: "top10", label: "Top 10%", within: [1, 10] },
  { id: "top25", label: "Top 25%", within: [1, 4] },
  { id: "topHalf", label: "Top half", within: [1, 2] },
  { id: "bottomHalf", label: "Bottom half", within: [3, 4] },
  { id: "bottom25", label: "Bottom 25%", within: [1, 1] },
]);

/**
 * The band of a place in a ranked list of `total`: the first band whose share
 * of the list the place is within. A band's size is its share of the list
 * rounded up to a whole site (place <= ceil(share x total)), so place 10 of
 * 100 is in the top 10% and place 11 is not, the top 10% of 2,086 is its
 * first 209 sites, and the first place is in the top band however short the
 * list. Null when either number is missing or the place is outside the list.
 * @param {number | null | undefined} place
 * @param {number | null | undefined} total
 * @returns {RankBand | null}
 */
export function rankBand(place, total) {
  if (!Number.isInteger(place) || !Number.isInteger(total)) return null;
  const p = /** @type {number} */ (place);
  const n = /** @type {number} */ (total);
  if (p < 1 || n < 1 || p > n) return null;
  // place <= ceil(n x num / den), in whole numbers: the sites ahead of it are fewer than the band's share.
  const band = RANK_BANDS.find(({ within: [num, den] }) => (p - 1) * den < n * num);
  return band ? { id: band.id, label: band.label } : null;
}
