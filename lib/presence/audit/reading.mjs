// @ts-check
// Everything a stage read, whole, for code to search.
//
// The model is shown a text cut to length, and the stages after it were given
// less still: GitHub was compared with the first 1,500 characters of the
// site, so an employer named further down "did not match". Each stage now also
// leaves its whole texts behind (types.ts SurfaceDraft.reading), with the
// links it tried and what they answered. Code looks things up here before a
// finding says that something is missing, or that two places disagree
// (facts-check.mjs), and before it calls a link dead (links.mjs).
//
// The texts have been through redactContacts, like everything else in the
// audit's state, and they are never sent to the model as they are: a stage
// that shows it more of a text cuts that text itself.

/** @typedef {import("./types").AuditState} AuditState */
/** @typedef {import("./types").SurfaceId} SurfaceId */
/** @typedef {import("./types").ReadText} ReadText */
/** @typedef {import("./types").TriedLink} TriedLink */

/** The state is one database row: a very long text is kept up to here, and a place's texts together up to the second. */
export const READ_TEXT_MAX = 40_000;
export const READ_SURFACE_MAX = 160_000;

/**
 * A stage's reading, within the limits.
 * @param {ReadText[]} texts already without contact details
 * @param {TriedLink[]} [links]
 * @returns {{ texts: ReadText[], links: TriedLink[] }}
 */
export function keepReading(texts, links = []) {
  let room = READ_SURFACE_MAX;
  /** @type {ReadText[]} */
  const kept = [];
  for (const t of texts) {
    const text = String(t.text ?? "").slice(0, Math.min(READ_TEXT_MAX, room));
    if (!text.trim()) continue;
    room -= text.length;
    kept.push({ ...t, text });
  }
  return { texts: kept, links };
}

/** Every text the read places left behind, each with its place. */
export function textsOf(/** @type {Pick<AuditState, "surfaces">} */ state) {
  return Object.values(state.surfaces).flatMap((d) => (d?.status === "read" ? (d.reading?.texts ?? []).map((t) => ({ ...t, surface: d.id })) : []));
}

/** Every link the read places tried, the first answer for each address. */
export function linksOf(/** @type {Pick<AuditState, "surfaces">} */ state) {
  /** @type {Map<string, TriedLink>} */
  const byUrl = new Map();
  for (const d of Object.values(state.surfaces)) for (const l of d?.reading?.links ?? []) if (!byUrl.has(linkKey(l.url))) byUrl.set(linkKey(l.url), l);
  return byUrl;
}

/** An address without what does not change where it leads, to tell two spellings of one link. */
export const linkKey = (/** @type {string} */ url) => String(url).trim().replace(/^https?:\/\/(www\.)?/i, "").replace(/#.*$/, "").replace(/\/+$/, "").toLowerCase();

/** One line, one kind of quote and dash, so that the same words written twice are the same text. */
const flat = (/** @type {string} */ s) =>
  String(s ?? "")
    .normalize("NFKC")
    .replace(/[‘’‚′`]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[‐-―−]/g, "-")
    .replace(/\s+/g, " ")
    .trim();

const wordy = (/** @type {string | undefined} */ c) => c !== undefined && /[\p{L}\p{N}]/u.test(c);
/** The most places of one word that are looked at. */
const MAX_HITS = 20;

/**
 * Everywhere `needle` stands in a text as whole words, whatever the case,
 * with the words around it. Nothing for a needle too short to mean anything.
 * @param {string} text
 * @param {string} needle
 * @returns {{ at: number, passage: string, before: string, after: string }[]}
 */
export function findAllWords(text, needle) {
  const what = flat(needle).toLowerCase();
  if (what.length < 3) return [];
  const whole = flat(text);
  const lower = whole.toLowerCase();
  // A few letters change length when lowercased: then the lowercase text is the one with the right places.
  const from = lower.length === whole.length ? whole : lower;
  const hits = [];
  for (let at = lower.indexOf(what); at >= 0 && hits.length < MAX_HITS; at = lower.indexOf(what, at + 1)) {
    if ((wordy(lower[at - 1]) && wordy(what[0])) || (wordy(lower[at + what.length]) && wordy(what[what.length - 1]))) continue;
    const start = Math.max(0, at - 70);
    const end = Math.min(from.length, at + what.length + 90);
    const passage = from.slice(start, end).replace(start > 0 ? /^\S*\s/ : /^/, "").replace(end < from.length ? /\s\S*$/ : /$/, "").trim();
    hits.push({ at, passage, before: from.slice(Math.max(0, at - 45), at), after: from.slice(at + what.length, at + what.length + 120) });
  }
  return hits;
}

/** The first of them, or null. */
export const findWords = (/** @type {string} */ text, /** @type {string} */ needle) => findAllWords(text, needle)[0] ?? null;
