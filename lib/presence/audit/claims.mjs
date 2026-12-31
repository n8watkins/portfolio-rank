// @ts-check
// Numbers a person repeats about their own work ("1,700+ portfolios" in a
// README, "2,000+ portfolios" on the site). Code pulls every such claim out of
// the texts the stages read and lists the ones where two places give a
// different number for what looks like the same thing. They are candidates,
// not findings: only the words around a number say whether two numbers count
// the same thing, so the model confirms each before it reaches the person
// (together.mjs).

/** Numbers under this are counts of small things ("3 projects"), which differ honestly from place to place. */
export const MIN_CLAIM_VALUE = 50;
export const MAX_CLAIMS_PER_SOURCE = 60;
export const MAX_CANDIDATES = 8;

/** Words after a number that make it a measure, a date or a version, not a count of things. */
const NOT_A_THING = new Set([
  "px", "ms", "kb", "mb", "gb", "kbps", "mbps", "fps", "hz", "dpi", "rem", "em", "seconds", "second", "secs", "minutes", "minute", "mins", "hours", "hour", "days", "day", "weeks", "week", "months", "month", "years", "year",
  "bytes", "characters", "chars", "words", "lines", "times", "percent", "points", "pixels", "degrees", "steps", "bits", "errors", "status", "and", "the", "for", "with", "from", "into", "per", "was", "were", "are", "has", "have",
]);

/**
 * @typedef {{ source: string, value: number, plus: boolean, thing: string, quote: string }} NumericClaim
 */

const toNumber = (/** @type {string} */ digits, /** @type {string} */ unit) => Number(digits.replace(/,/g, "")) * (unit === "k" ? 1_000 : unit === "m" ? 1_000_000 : 1);

/**
 * Every "number, then a thing" in a text: "1,700+ community-curated
 * portfolios" is 1700 of "portfolios". The thing is the first plural word
 * among the three after the number.
 * @param {string} text
 * @param {string} source where the text is from, as the person would name it
 * @returns {NumericClaim[]}
 */
export function numericClaims(text, source) {
  /** @type {NumericClaim[]} */
  const out = [];
  const seen = new Set();
  const re = /(?<![\w.,$#/:-])(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)([kKmM])?(\+)?(?![\w.%:/-]|,\d)\s+((?:[A-Za-z][A-Za-z'-]*\s+){0,2}[A-Za-z][A-Za-z'-]*)/g;
  for (const m of String(text ?? "").matchAll(re)) {
    const value = toNumber(m[1], (m[2] ?? "").toLowerCase());
    if (!Number.isFinite(value) || value < MIN_CLAIM_VALUE) continue;
    // A bare four-digit number from 1900 to 2100 is a year.
    if (!m[2] && !m[3] && /^\d{4}$/.test(m[1]) && value >= 1900 && value <= 2100) continue;
    const words = m[4].toLowerCase().split(/\s+/);
    if (NOT_A_THING.has(words[0])) continue;
    const thing = words.find((w) => w.length > 3 && /s$/.test(w) && !/(ss|us|is)$/.test(w) && !NOT_A_THING.has(w));
    if (!thing) continue;
    const key = `${value}|${thing}`;
    if (seen.has(key)) continue;
    seen.add(key);
    // The quote stops at the thing: "1,700+ community-curated portfolios", not the word after it.
    const upTo = m[0].toLowerCase().indexOf(thing, m[0].length - m[4].length) + thing.length;
    out.push({ source, value, plus: Boolean(m[3]), thing, quote: m[0].slice(0, upTo).replace(/\s+/g, " ").trim() });
    if (out.length >= MAX_CLAIMS_PER_SOURCE) break;
  }
  return out;
}

/**
 * The claims that disagree: the same thing counted differently in two
 * different places. Claims told in the very same words come first ("1.2M
 * printed recipes" and "400,000 printed recipes"): among a dozen other counts
 * of recipes those two would be lost. Then the largest gap first.
 * @param {NumericClaim[]} claims from every place read
 * @returns {{ thing: string, sameWords?: true, values: { source: string, value: number, quote: string }[] }[]}
 */
export function conflictingClaims(claims) {
  /** @type {Map<string, NumericClaim[]>} */
  const byWords = new Map();
  /** @type {Map<string, NumericClaim[]>} */
  const byThing = new Map();
  for (const c of claims ?? []) {
    byThing.set(c.thing, [...(byThing.get(c.thing) ?? []), c]);
    const words = c.quote.toLowerCase().replace(/^\S+\s+/, "");
    if (words !== c.thing) byWords.set(words, [...(byWords.get(words) ?? []), c]);
  }
  const same = disagreeing(byWords);
  const covers = (/** @type {{ values: unknown[] }} */ c) => same.some((s) => s.values.length === c.values.length && s.values.every((v, i) => JSON.stringify(v) === JSON.stringify(c.values[i])));
  return [...same.map((c) => ({ ...c, sameWords: /** @type {const} */ (true) })), ...disagreeing(byThing).filter((c) => !covers(c))].slice(0, MAX_CANDIDATES);
}

/** The groups in which two places give different numbers, largest gap first. */
function disagreeing(/** @type {Map<string, NumericClaim[]>} */ groups) {
  const out = [];
  for (const [thing, list] of groups) {
    const places = new Set(list.map((c) => c.source));
    const values = new Set(list.map((c) => c.value));
    if (places.size < 2 || values.size < 2) continue;
    // Each place's own numbers must not all be shared with another place: keep it only if some pair of places disagrees.
    const disagree = list.some((a) => list.some((b) => a.source !== b.source && a.value !== b.value));
    if (!disagree) continue;
    const sorted = [...list].sort((a, b) => a.value - b.value || a.source.localeCompare(b.source));
    out.push({ thing, spread: sorted[sorted.length - 1].value / sorted[0].value, values: sorted.map((c) => ({ source: c.source, value: c.value, quote: c.quote })) });
  }
  return out
    .sort((a, b) => b.spread - a.spread || a.thing.localeCompare(b.thing))
    .map(({ thing, values }) => ({ thing, values }));
}

/** The candidates as lines for the prompt, or "" when there are none. */
export function candidateLines(/** @type {ReturnType<typeof conflictingClaims>} */ candidates) {
  return candidates.map((c) => `- "${c.thing}"${c.sameWords ? " (the same words, another number)" : ""}: ${c.values.map((v) => `${v.source} says "${v.quote}"`).join("; ")}`).join("\n");
}
