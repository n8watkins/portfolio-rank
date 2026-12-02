// The tier letter the new profile shows beside the code score: the letter
// the ranking system stored for the site (tier_ratings.tier, written by the
// daily tiers run and a full rebuild, lib/tiers-db.mjs dailyTiers), with its
// place as "top N%" of the library from the same daily meta the board reads
// (tier_meta: n and the rating histogram, lib/tiers.mjs placeForRating via
// lib/tiers-db.mjs standingOf). Nothing is ranked or written here.
//
// Read only, for a visitor's request: one row by key and the one meta row,
// with no schema step; before the tier tables exist, no site has a letter.
import { COLS, peekTierMeta, rowOf, standingOf } from "../tiers-db.mjs";
import { isTier } from "../tiers.mjs";

/**
 * @typedef {{ tier: string, top: number | null, of: number | null }} CodeTier
 */

/**
 * The stored tier of a library member, with its "top N%" and the library's
 * size when the daily meta places it; null for a site outside the library,
 * one with no stored letter, or when the tier tables are not there.
 * `meta` is the daily meta when already read (undefined reads it).
 * @param {any} db
 * @param {string} url
 * @param {any} [meta]
 * @returns {Promise<CodeTier | null>}
 */
export async function codeTier(db, url, meta = undefined) {
  let raw;
  try {
    raw = (await db.execute({ sql: `SELECT ${COLS} FROM tier_ratings WHERE url = ?`, args: [url] })).rows[0];
  } catch (e) {
    if (/no such table/i.test(String(e?.message ?? e))) return null;
    throw e;
  }
  if (!raw) return null;
  const row = rowOf(raw);
  if (row.member !== 1 || !isTier(row.tier)) return null;
  const m = meta === undefined ? await peekTierMeta(db) : meta;
  const s = standingOf(row, m);
  return { tier: row.tier, top: s.top ?? null, of: s.top != null ? (s.of ?? null) : null };
}
