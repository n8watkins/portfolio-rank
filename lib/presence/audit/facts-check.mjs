// @ts-check
// Two kinds of finding are worse than none when they are wrong: "this is
// missing" and "these two places disagree". Someone who follows one of them
// deletes something true. Code settles what it can before and after the model
// writes:
//
//   lookUpFields       GitHub's company, name and location, each looked up in
//                      the whole text of every other place. Found there: the
//                      two agree, and the model is told so with the passage.
//   realMismatches     of the disagreements the model lists, the ones where
//                      neither value is found in the other place
//   checkStatements    what a finding says is missing, looked up in the place
//                      it names, for the second pass to read
//   withoutFalseClaims what is still false after the second pass is taken out
//                      of the finding, or the finding is dropped
//
// Only whole texts are searched (reading.mjs), never the part a prompt showed.
import { findAllWords, findWords } from "./reading.mjs";

/** @typedef {import("./types").FindingDraft} FindingDraft */
/** @typedef {import("./types").SurfaceId} SurfaceId */
/** @typedef {import("./types").ReadText & { surface: SurfaceId }} PlacedText */
/**
 * One field looked up elsewhere. `now`, for a company that was found: true
 * when the words around it say it is a job of today, false when they give
 * years that are over, null when they say neither. Only "found and not over"
 * for a name or a place, and "found and today" for a company, is settled.
 * @typedef {{ field: "company" | "name" | "location", value: string, found: { surface: SurfaceId, where: string, passage: string } | null, now: boolean | null, searched: string[] }} LookedUp
 */

const LEGAL = /[\s,]+(?:inc|incorporated|llc|ltd|limited|gmbh|corp|corporation|co|plc|pty|ag|bv|b\.v|s\.?a|s\.?r\.?l|llp|oy|ab|kg)\.?$/i;

/** A company's name as people write it in a sentence: without "@", "Inc." or "Ltd". */
export function companyCore(/** @type {string} */ name) {
  let core = String(name ?? "").trim().replace(/^@/, "").trim();
  while (LEGAL.test(core)) core = core.replace(LEGAL, "").trim();
  return core;
}

const TODAY = /\b(?:present|now|today|current(?:ly)?|these days|ongoing)\b/i;
const YEARS_OVER = /(?:19|20)\d{2}\s*(?:-|to|until)\s*(?:[a-z]{3,9}\.?\s+)?(?:19|20)\d{2}(?!\d)/i;

/**
 * Is the company at this place in the text a job of today? The dates right
 * after a name are its own; the ones right before it may be, or may be the
 * job above it, so they only count when nothing after the name says more.
 * @param {{ before: string, after: string }} hit
 * @returns {boolean | null}
 */
function jobOfToday({ before, after }) {
  const today = TODAY.exec(after)?.index ?? Infinity;
  const over = YEARS_OVER.exec(after)?.index ?? Infinity;
  const overBefore = YEARS_OVER.test(before);
  if (today < over) return overBefore ? null : true;
  if (over < today) return false;
  return overBefore ? false : TODAY.test(before) ? true : null;
}

/** Settled: found elsewhere, and nothing suggests it is out of date. */
export const isSettled = (/** @type {LookedUp} */ l) => Boolean(l.found) && (l.field !== "company" || l.now === true);

const PLACE = /** @type {Record<SurfaceId, string>} */ ({ site: "the site", github: "GitHub", linkedin: "LinkedIn", resume: "the resume", photo: "the photos", together: "" });

/**
 * GitHub's own fields, each looked up in everything the other places say.
 * @param {{ company?: unknown, name?: unknown, location?: unknown }} profile
 * @param {PlacedText[]} texts of the other places
 * @returns {LookedUp[]}
 */
export function lookUpFields(profile, texts) {
  const elsewhere = texts.filter((t) => t.surface !== "github" && t.surface !== "photo" && t.surface !== "together");
  if (!elsewhere.length) return [];
  const searched = [...new Set(elsewhere.map((t) => t.surface))].map((s) => `${PLACE[s]} (${elsewhere.filter((t) => t.surface === s).reduce((n, t) => n + t.text.length, 0).toLocaleString("en-US")} characters)`);
  /** @type {LookedUp[]} */
  const out = [];
  for (const field of /** @type {const} */ (["company", "name", "location"])) {
    const value = typeof profile[field] === "string" ? /** @type {string} */ (profile[field]).trim() : "";
    // "Los Angeles, CA" is found as "Los Angeles".
    const needle = field === "company" ? companyCore(value) : field === "location" ? value.split(",")[0].trim() : value;
    if (needle.length < 3) continue;
    const hits = elsewhere.flatMap((t) => findAllWords(t.text, needle).map((h) => ({ surface: t.surface, where: t.where, passage: h.passage, now: field === "company" ? jobOfToday(h) : null })));
    // One place that says "today" is enough; "over" only when every place says so.
    const best = hits.find((h) => h.now === true) ?? hits.find((h) => h.now === null) ?? hits[0] ?? null;
    out.push({ field, value, found: best ? { surface: best.surface, where: best.where, passage: best.passage } : null, now: best?.now ?? null, searched });
  }
  return out;
}

/** The look-ups as lines for a prompt, or "". */
export function lookedUpLines(/** @type {LookedUp[]} */ list) {
  return list
    .map((l) => {
      if (!l.found) return `- GitHub's ${l.field} "${l.value}" was looked up in the whole text of ${l.searched.join(" and ")} and is not there.`;
      const there = `- GitHub's ${l.field} "${l.value}" is also on ${PLACE[l.found.surface]}: "${l.found.passage}".`;
      if (isSettled(l)) return `${there} The two agree on it: do not report a difference, and do not tell them to change it.`;
      return l.now === false ? `${there} There it is a job that is over.` : `${there} Code could not tell whether that is today's job: read the words around it before you call the two different.`;
    })
    .join("\n");
}

// ---------------------------------------------------------------- disagreements

/** The place a mismatch names: "site", "GitHub profile", "README of engine". */
function surfaceNamed(/** @type {string} */ where) {
  if (/readme|github|repo/i.test(where)) return /** @type {const} */ ("github");
  if (/linkedin/i.test(where)) return /** @type {const} */ ("linkedin");
  if (/resume|\bcv\b/i.test(where)) return /** @type {const} */ ("resume");
  if (/site|page|web|portfolio/i.test(where)) return /** @type {const} */ ("site");
  return null;
}

/**
 * The model's disagreements without the false ones: a value it says one place
 * has "instead" that is in the other place's text all along. Numbers are left
 * to claims.mjs (one place may well give two).
 * @template {{ what: string, values: { where: string, value: string }[] }} M
 * @param {M[]} mismatches
 * @param {PlacedText[]} texts
 * @returns {{ real: M[], settled: (M & { found: { value: string, where: string, passage: string } })[] }}
 */
export function realMismatches(mismatches, texts) {
  /** @type {M[]} */
  const real = [];
  /** @type {(M & { found: { value: string, where: string, passage: string } })[]} */
  const settled = [];
  for (const m of mismatches) {
    let found = null;
    for (const v of m.values) {
      const from = surfaceNamed(v.where);
      const core = companyCore(v.value.replace(/^["']|["']$/g, ""));
      if (!from || core.length < 3 || /\d/.test(core)) continue;
      const others = new Set(m.values.map((o) => surfaceNamed(o.where)).filter((s) => s && s !== from));
      for (const t of texts) {
        // An employer the other place lists as a job that is over is a real difference.
        const hit = others.has(/** @type {any} */ (t.surface)) ? findAllWords(t.text, core).find((h) => jobOfToday(h) !== false) : null;
        if (hit) {
          found = { value: v.value, where: t.where, passage: hit.passage };
          break;
        }
      }
      if (found) break;
    }
    if (found) settled.push({ ...m, found });
    else real.push(m);
  }
  return { real, settled };
}

// ---------------------------------------------------------------- "it is missing"

const ABSENT = /\b(?:never|nowhere|no mention of|not? (?:mentioned|named|listed|shown|there)|(?:does|do|is|are)(?: not|n't) (?:say|mention|name|list|include|show|appear)\w*|missing from|leaves? out)\b/i;
/** A sentence about one part of a page says nothing about the rest of it, and one about "the page" or several READMEs does not say which. */
const ONE_PART = /\b(?:READMEs|(?<!home ?)page|first screen|top|above|headline|hero|title|heading|button|card|menu|opening|first (?:line|paragraph|sentence)|pins?|pinned|bio|description|field|section|picture|photo|image|screenshot|here|near|next to)\b/i;
const NAMED_PLACE = /** @type {[RegExp, SurfaceId][]} */ ([
  [/\b(?:your|the) (?:whole )?(?:portfolio |personal )?(?:site|website|home ?page|page|portfolio)\b/i, "site"],
  [/\bREADMEs?\b|\bGitHub\b/i, "github"],
  [/\bLinkedIn\b/i, "linkedin"],
  [/\b(?:resume|CV)\b/i, "resume"],
]);

export const sentencesOf = (/** @type {string} */ text) => String(text ?? "").split(/(?<=[.!?]["”']?)\s+(?=["“'A-Z0-9])|\n+/).map((s) => s.trim()).filter(Boolean);

/** A text that is one of several in its place, by the name it has there. */
const ONE_OF_SEVERAL = /^(?:README of|your site's page|your other site) (.+)$/;

/**
 * The texts of a place that a sentence speaks of. One README without a line is
 * not helped by another that has it, so a sentence about one README, page or
 * site is looked up in that one, and nowhere when it does not say in which.
 * @param {string} sentence
 * @param {SurfaceId} place
 * @param {PlacedText[]} texts
 */
function textsMeant(sentence, place, texts) {
  const there = texts.filter((t) => t.surface === place);
  const named = there.filter((t) => {
    const name = ONE_OF_SEVERAL.exec(t.where)?.[1];
    return name && [name, name.replace(/[-_.]+/g, " ")].some((n) => findWords(sentence, n));
  });
  if (named.length) return named;
  if (/\bprofile README\b/i.test(sentence)) return there.filter((t) => t.where === "your GitHub profile");
  if (/\bREADME\b/i.test(sentence)) return [];
  if (/\bhome ?page\b/i.test(sentence)) return there.filter((t) => t.where === "your site");
  return there.filter((t) => !t.where.startsWith("your other site"));
}

/**
 * What a sentence says a place does not have, when the sentence names both:
 * the place, and the words in quotation marks. Looked up in that place.
 * @param {string} sentence
 * @param {PlacedText[]} texts
 */
function absenceFound(sentence, texts) {
  if (!ABSENT.test(sentence)) return null;
  const place = NAMED_PLACE.find(([re]) => re.test(sentence))?.[1];
  if (!place) return null;
  const meant = textsMeant(sentence, place, texts);
  for (const m of sentence.matchAll(/["“]([^"”]{3,80})["”]/g)) {
    for (const t of meant) {
      const hit = findWords(t.text, m[1].replace(/[.,;:!?]+$/, ""));
      if (hit) return { words: m[1], where: t.where, hidden: Boolean(t.hidden), passage: hit.passage, onePart: ONE_PART.test(sentence) };
    }
  }
  return null;
}

/**
 * What code found when it looked up what a finding says, as lines for the
 * second pass: things the finding calls missing that are there, and settled
 * fields it wants changed.
 * @param {FindingDraft} f
 * @param {{ texts: PlacedText[], fields: LookedUp[] }} known
 * @returns {string[]}
 */
export function checkStatements(f, { texts, fields }) {
  const lines = [];
  for (const s of [f.title, ...sentencesOf(f.whyItMatters), ...sentencesOf(f.fix)]) {
    const a = absenceFound(s, texts);
    if (a) lines.push(`"${a.words}" is in ${a.where}${a.hidden ? ", in the page's code but not on screen" : ""}: "${a.passage}"`);
  }
  for (const l of fields) {
    if (!l.found || !touches(f, l)) continue;
    const there = `GitHub's ${l.field} "${l.value}" is also in ${l.found.where}: "${l.found.passage}".`;
    if (isSettled(l)) lines.push(`${there} The two agree, so whatever this finding says about a different ${l.field} is wrong. Take that part out, or remove the finding when nothing else is left.`);
    else if (l.now == null) lines.push(`${there} Read that before you keep what this finding says about the ${l.field}.`);
  }
  return [...new Set(lines)];
}

// ---------------------------------------------------------------- taking false parts out

const FIELD_WORDS = { company: /\b(?:company|employer|companies|employers)\b/i, name: /$^/, location: /\blocation\b/i };
/** Words that say two things differ, or tell the person to change one. */
const DIFFERS_OR_CHANGE = /\b(?:match(?:es|ing)?|mismatch\w*|differ\w*|different|disagree\w*|instead|while|whereas|but|not|change|update|replace|set|switch|use|make|write|current|past|separate|unsure|behind|which|wonder|consistent|align\w*|agree)\b/i;

const mentions = (/** @type {string} */ s, /** @type {LookedUp} */ l) => FIELD_WORDS[l.field].test(s) || (l.field === "company" && Boolean(findWords(s, companyCore(l.value))));
/** Does this sentence say a settled field differs, or ask to change it? */
const falsely = (/** @type {string} */ s, /** @type {LookedUp} */ l) => mentions(s, l) && DIFFERS_OR_CHANGE.test(s);
const label = (/** @type {LookedUp} */ l) => new RegExp(`^\\W*${l.field}\\s*(?::|=|to\\b)`, "i");

/** Does a finding say anything about a settled field that would have the person change it? */
function touches(/** @type {FindingDraft} */ f, /** @type {LookedUp} */ l) {
  return falsely(f.title, l) || sentencesOf(f.whyItMatters).some((s) => falsely(s, l)) || sentencesOf(f.fix).some((s) => falsely(s, l)) || String(f.copyText ?? "").split("\n").some((line) => label(l).test(line));
}

/**
 * The start of a false sentence up to the part that is about the false thing
 * ("Add the bio below and set Company to X." keeps "Add the bio below."), or
 * "". `isAbout`: is this part about it? A part need not be false by itself:
 * in "GitHub names Acme while your site names Brio" the first half is true.
 */
function trueStart(/** @type {string} */ sentence, /** @type {(part: string) => boolean} */ isAbout) {
  const parts = sentence.split(/(,?\s+(?:and|while|whereas|but)\s+|;\s+)/i);
  let kept = "";
  for (let i = 0; i < parts.length; i += 2) {
    if (isAbout(parts[i])) break;
    kept += (i ? parts[i - 1] : "") + parts[i];
  }
  kept = kept.trim().replace(/[,;:]$/, "");
  return kept.split(/\s+/).length >= 4 ? kept : "";
}

/** A sentence that only carries on from the one before it: "If it is a past job, ...", "People may wonder which one is current." */
const CARRIES_ON = /^(?:If (?:it|not|so|they|that)\b|Otherwise\b|They\b|Then it\b|That way\b|Either way\b)|\bwhich (?:one |job |company |of them )?(?:is|are) (?:current|right|true|correct|real|up to date)\b/;

/** A text without its false sentences, and without the ones that only carry on from them. */
function trueSentences(/** @type {string} */ text, /** @type {(s: string) => boolean} */ isFalse, /** @type {(part: string) => boolean} */ isAbout) {
  /** @type {string[]} */
  const out = [];
  let cut = false;
  for (const s of sentencesOf(text)) {
    if (isFalse(s)) {
      const start = trueStart(s, isAbout);
      if (start) out.push(/[.!?]$/.test(start) ? start : `${start}.`);
      cut = true;
    } else if (cut && CARRIES_ON.test(s)) continue;
    else {
      cut = false;
      out.push(s);
    }
  }
  return out.join(" ");
}

/**
 * A finding with everything false about a settled field, or about something
 * "missing" that is there, taken out: sentences, pasted lines and quotes. A
 * finding whose title or fix has nothing left is dropped, with where the thing
 * was found.
 * @param {FindingDraft} f as the second pass left it
 * @param {{ texts: PlacedText[], fields: LookedUp[] }} known
 * @returns {{ finding: FindingDraft, changed: boolean } | { dropped: string }}
 */
export function withoutFalseClaims(f, { texts, fields }) {
  const settled = fields.filter((l) => isSettled(l) && touches(f, l));
  const missing = (/** @type {string} */ s) => {
    const a = absenceFound(s, texts);
    return a && !a.onePart && !a.hidden ? a : null;
  };
  const all = [f.title, ...sentencesOf(f.whyItMatters), ...sentencesOf(f.fix)];
  const there = all.map(missing).find(Boolean) ?? null;
  if (!settled.length && !there) return { finding: f, changed: false };
  const isFalse = (/** @type {string} */ s) => settled.some((l) => falsely(s, l)) || Boolean(missing(s));
  const isAbout = (/** @type {string} */ part) => settled.some((l) => mentions(part, l)) || Boolean(missing(part));
  const why = there ? `"${there.words}" is there, in ${there.where}: "${there.passage}".` : `It said two places disagree, but ${PLACE[/** @type {NonNullable<LookedUp["found"]>} */ (settled[0].found).surface]} has it too: "${settled[0].found?.passage}".`;

  const title = isFalse(f.title) ? trueStart(f.title, isAbout) : f.title;
  const fix = trueSentences(f.fix, isFalse, isAbout);
  const copyText = f.copyText == null ? null : f.copyText.split("\n").filter((line) => !settled.some((l) => label(l).test(line))).join("\n").trim() || null;
  const evidence = f.evidence.filter((e) => e.kind !== "quote" || !settled.some((l) => label(l).test(e.text) || (l.field === "company" && findWords(e.text, companyCore(l.value)))));
  if (!title || !fix || !evidence.length) return { dropped: why };
  return { finding: { ...f, title, fix, copyText, evidence, whyItMatters: trueSentences(f.whyItMatters, isFalse, isAbout) }, changed: true };
}
