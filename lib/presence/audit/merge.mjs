// @ts-check
// One thing, one finding. Every stage writes about its own place and does not
// see what the others wrote, so one photo came back as three findings (crop
// it, swap it, drop the filter) and one GitHub bio as two. Code puts them
// together before the second pass reads them:
//
//   pictures   findings of the photo stage that show the same picture
//   identity   a finding of the "together" pass that only asks for the same
//              photo everywhere, into the photo's own finding
//   bio        findings that each give a text for the GitHub bio, into the
//              GitHub stage's
//
// The one that stays keeps its id, its title and its reason. It takes over
// the evidence and the checks of the others, and the second pass is shown what
// they said (types.ts FindingDraft.absorbed) so it can work that in.
import { SURFACES } from "./criteria.mjs";
import { sentencesOf } from "./facts-check.mjs";
import { EFFORT_COST } from "./score.mjs";

/** @typedef {import("./types").FindingDraft} FindingDraft */
/** @typedef {import("./types").AuditState} AuditState */
/** @typedef {import("./types").AuditResult["critic"]["removed"][number]} Removed */

/** Every finding of the surfaces that were read, in page order. */
export function allDrafts(/** @type {Pick<AuditState, "surfaces">} */ state) {
  return SURFACES.flatMap((s) => (state.surfaces[s]?.status === "read" ? /** @type {FindingDraft[]} */ (state.surfaces[s]?.findings) : []));
}

/** Puts names into sets: the same set when they were ever joined. */
function sets() {
  /** @type {Map<string, string>} */
  const root = new Map();
  const find = (/** @type {string} */ id) => {
    let r = id;
    while (root.has(r) && root.get(r) !== r) r = /** @type {string} */ (root.get(r));
    return r;
  };
  return { find, join: (/** @type {string} */ a, /** @type {string} */ b) => void root.set(find(a), find(b)) };
}

const NEW_PHOTO = /\b(?:take|get|shoot|ask (?:someone|a friend)|photograph you|new (?:photo|picture|portrait|headshot))\b/i;
const SWAP = /\b(?:replace|swap|switch|new (?:photo|picture|portrait|headshot)|retake|instead of)\b/i;

/** Which picture each photo finding is about: the ids it shows, and for a measured size the picture of that size. */
function picturesOf(/** @type {FindingDraft} */ f, /** @type {Record<string, any>} */ facts) {
  const ids = f.evidence.filter((e) => e.kind === "screenshot").map((e) => e.source);
  if (ids.length) return ids;
  const measured = f.evidence.map((e) => /(\d{2,5})\s*x\s*(\d{2,5})/.exec(e.text)).find(Boolean);
  const same = measured ? (facts.photos ?? []).filter((/** @type {any} */ p) => p.width === Number(measured[1]) && p.height === Number(measured[2])).map((/** @type {any} */ p) => p.id) : [];
  return same.length ? same : [String(facts.primary ?? "")].filter(Boolean);
}

/** Evidence without repeats. */
function united(/** @type {FindingDraft[]} */ list) {
  /** @type {Map<string, import("./types").Evidence>} */
  const out = new Map();
  for (const e of list.flatMap((f) => f.evidence)) {
    const key = `${e.kind}|${e.source}|${e.text.toLowerCase()}`;
    if (!out.has(key)) out.set(key, e);
  }
  return [...out.values()];
}

/**
 * Several findings as one.
 * @param {FindingDraft} main
 * @param {FindingDraft[]} others
 * @param {Partial<FindingDraft>} [change] what else of `main` is different now
 * @returns {FindingDraft}
 */
function asOne(main, others, change = {}) {
  return {
    ...main,
    evidence: united([main, ...others]),
    peerComparison: main.peerComparison.measured ? main.peerComparison : (others.find((o) => o.peerComparison.measured)?.peerComparison ?? main.peerComparison),
    copyText: main.copyText ?? others.find((o) => o.copyText)?.copyText ?? null,
    resolves: [...new Set([main, ...others].flatMap((f) => f.resolves))],
    absorbed: [...(main.absorbed ?? []), ...others.flatMap((o) => [{ id: o.id, title: o.title, fix: o.fix, copyText: o.copyText }, ...(o.absorbed ?? [])])],
    ...change,
  };
}

const longest = (/** @type {FindingDraft[]} */ list) => list.flatMap((f) => (f.thenEffort ? [f.effort, f.thenEffort] : [f.effort])).sort((a, b) => EFFORT_COST[b] - EFFORT_COST[a])[0];

/**
 * The findings about one picture as one job: the one that changes which
 * picture is used leads. When that means taking a new photo, only a quick
 * crop of the old one is still worth doing first; otherwise the steps follow
 * each other.
 * @param {FindingDraft[]} group
 */
function onePicture(group) {
  const lead = (/** @type {FindingDraft} */ f) => (f.resolves.includes("photo.real_photo") ? 4 : 0) + (SWAP.test(`${f.title} ${f.fix}`) ? 2 : 0) + (f.resolves.includes("photo.same_image") ? 1 : 0);
  const main = group.reduce((best, f) => (lead(f) > lead(best) ? f : best), group[0]);
  const others = group.filter((f) => f !== main);
  const anew = main.effort !== "5min" && NEW_PHOTO.test(`${main.title} ${main.fix}`);
  const quick = anew ? others.find((f) => f.effort === "5min" && f.resolves.includes("photo.framing")) : undefined;
  if (anew) return asOne(main, others, quick ? { fix: `First, with the photo you have: ${quick.fix} Then the lasting fix: ${main.fix}`, effort: quick.effort, thenEffort: main.effort } : {});
  /** @type {string[]} */
  const steps = [];
  for (const s of [main, ...others].flatMap((f) => sentencesOf(f.fix))) if (!steps.includes(s)) steps.push(s);
  const most = longest(group);
  return asOne(main, others, { fix: steps.join(" "), thenEffort: EFFORT_COST[most] > EFFORT_COST[main.effort] ? most : main.thenEffort });
}

const PICTURE = /\b(?:photos?|pictures?|avatars?|portraits?|headshots?|image)\b/i;
const IDENTITY = new Set(["photo.same_image", "together.same_identity"]);
/** A line of text to paste that is the bio: "Bio: ...", "GitHub bio: ...", "BIO:". */
const BIO_LABEL = /(?:^|\n)\W*(?:github )?bio\s*:/i;
const BIO_WRITE = /\b(?:paste|replace|add|set|write|fill|use|change|update|put)\b/i;

/** Does this finding give the text of the GitHub bio? */
export function setsBio(/** @type {Pick<FindingDraft, "surface" | "title" | "fix" | "copyText">} */ f) {
  if (!f.copyText || (f.surface !== "github" && f.surface !== "together")) return false;
  return BIO_LABEL.test(f.copyText) || sentencesOf(f.fix).some((s) => /\bbio\b/i.test(s) && BIO_WRITE.test(s));
}

/**
 * The findings with the ones about the same thing put together.
 * @param {FindingDraft[]} drafts
 * @param {Pick<AuditState, "surfaces">} state
 * @returns {{ drafts: FindingDraft[], merged: Removed[] }} `merged`: the ones that are part of another now, and which
 */
export function mergeFindings(drafts, state) {
  let list = [...drafts];
  /** @type {Removed[]} */
  const merged = [];
  const put = (/** @type {FindingDraft} */ one, /** @type {FindingDraft[]} */ group) => {
    for (const f of group) if (f.id !== one.id) merged.push({ title: f.title, surface: f.surface, reason: "duplicate", note: `It is about the same thing as "${one.title}", so the two are one finding now.` });
    list = list.filter((f) => f.id === one.id || !group.some((g) => g.id === f.id)).map((f) => (f.id === one.id ? one : f));
  };

  const photo = state.surfaces.photo?.status === "read" ? state.surfaces.photo : null;
  if (photo) {
    const { find, join } = sets();
    const groups = /** @type {string[][]} */ (photo.facts.samePictureGroups ?? []);
    for (const g of groups) for (const id of g.slice(1)) join(g[0], id);
    // One picture everywhere, the checklist says: byte for byte copies need no model to group them.
    if (photo.checks.some((c) => c.id === "photo.same_image" && c.status === "pass")) {
      const shown = /** @type {any[]} */ (photo.facts.photos ?? []).filter((p) => p.shownOn?.length && !p.leftOut);
      for (const p of shown.slice(1)) join(shown[0].id, p.id);
    }
    const about = list.filter((f) => f.surface === "photo").map((f) => ({ f, ids: picturesOf(f, photo.facts) }));
    // A finding that shows two pictures (use this one instead of that one) ties the two together.
    for (const { ids } of about) for (const id of ids.slice(1)) join(ids[0], id);
    /** @type {Map<string, FindingDraft[]>} */
    const byPicture = new Map();
    for (const { f, ids } of about) if (ids.length) byPicture.set(find(ids[0]), [...(byPicture.get(find(ids[0])) ?? []), f]);
    for (const group of byPicture.values()) if (group.length > 1) put(onePicture(group), group);

    const own = list.filter((f) => f.surface === "photo");
    const target = own.find((f) => f.resolves.some((id) => id === "photo.same_image" || id === "photo.real_photo")) ?? own[0];
    const same = list.filter((f) => f.surface === "together" && f.resolves.length > 0 && f.resolves.every((id) => IDENTITY.has(id)) && PICTURE.test(f.title));
    if (target && same.length) put(asOne(target, same), [target, ...same]);
  }

  const bios = list.filter(setsBio);
  const main = bios.find((f) => f.surface === "github") ?? bios[0];
  if (bios.length > 1) put(asOne(main, bios.filter((f) => f !== main)), bios);
  return { drafts: list, merged };
}

/** What the second pass reviews and the result is made from: every finding, one for each thing. */
export const reviewable = (/** @type {Pick<AuditState, "surfaces">} */ state) => mergeFindings(allDrafts(state), state);
