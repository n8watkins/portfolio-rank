// @ts-check
// The photo stage. The pictures are the ones the person gave us, each with
// where it is shown, plus their GitHub avatar when the GitHub stage read one.
// Code knows a picture's real size and whether two files are byte for byte
// the same. Everything else is the model looking at the pictures: is it a
// photograph of a person, the crop, the light, the background, what it
// signals, and what to do about it.
//
// Two things it never does. It never says who someone is: the model is told
// not to identify anyone or to remark on age, looks or anything else about
// the person rather than the picture. And "the same image everywhere" means
// the same picture, compared as pictures (the same original, even resized or
// cropped). It is never a judgment that two different pictures show the same
// person.
//
// The score is for the picture people meet most (shown in the most places).
// `potentialScore` is what the best real photograph given would score if it
// were the one used everywhere.
import { JUDGE_BRIEF, PASS_WITH_OPEN_FIX, checksFromVerdicts, criteriaLines, draftsFromFindings, normalizeForQuote, subjectLines, surfaceCheckIds } from "./common.mjs";
import { aiKeys } from "./criteria.mjs";
import { MAX_IMAGE_BYTES, checkImage, sha256Hex } from "./image.mjs";
import { redactContacts } from "./redact.mjs";
import { photoSchema } from "./schema.mjs";
import { makeCheck, surfaceScore } from "./score.mjs";

/** @typedef {import("./types").Check} Check */
/** @typedef {import("./types").PhotoInput} PhotoInput */

/** Shortest side, in pixels: sharp wherever a profile shows it (GitHub draws avatars up to 460px, LinkedIn asks for 400). */
export const SIZE = { good: 400, poor: 200 };
export const MAX_PHOTOS = 6;

/** A response body as bytes, or null when it is larger than `max`. */
async function readBytes(/** @type {Response} */ res, /** @type {number} */ max) {
  if (!res.body) return null;
  const reader = res.body.getReader();
  /** @type {Uint8Array[]} */
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) return null;
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

/** Is a GitHub avatar among the pictures already? */
const hasGithubPhoto = (/** @type {PhotoInput[]} */ photos) => photos.some((p) => p.shownOn.some((s) => /github/i.test(s)));

/**
 * The pictures to judge: the ones given, and the GitHub avatar when the
 * GitHub stage found one and none of the given pictures is said to be it.
 * @param {import("./types").AuditInput} input
 * @param {import("./types").AuditState} state
 * @param {import("./types").SiteFetcher} fetcher
 */
export async function gatherPhotos(input, state, fetcher) {
  /** @type {PhotoInput[]} */
  const photos = [...(input.photos ?? [])];
  const avatarUrl = state.surfaces.github?.facts?.avatarUrl;
  if (typeof avatarUrl === "string" && avatarUrl && !hasGithubPhoto(photos)) {
    const got = await fetcher(avatarUrl, { timeoutMs: 10_000 }).catch(() => null);
    const data = got && got.res.status < 400 ? await readBytes(got.res, MAX_IMAGE_BYTES) : null;
    if (data) photos.push({ image: { id: "avatar-github", label: "GitHub avatar, as GitHub serves it", data }, shownOn: ["GitHub avatar"] });
  }
  /** @type {(PhotoInput & { hash: string | null })[]} */
  const usable = [];
  /** @type {string[]} */
  const skipped = [];
  for (const p of photos.slice(0, MAX_PHOTOS)) {
    const c = checkImage(p.image);
    if (!c.ok) skipped.push(c.reason);
    else usable.push({ ...p, image: c.image, hash: c.image.data ? await sha256Hex(c.image.data) : null });
  }
  if (photos.length > MAX_PHOTOS) skipped.push(`Only the first ${MAX_PHOTOS} pictures were looked at.`);
  return { photos: usable, skipped };
}

/** The picture people meet most: shown in the most places, the first of those. */
export function primaryPhoto(/** @type {PhotoInput[]} */ photos) {
  return photos.reduce((best, p) => (p.shownOn.length > best.shownOn.length ? p : best), photos[0]);
}

/**
 * The size line of the checklist for one picture.
 * @param {import("./types").ImageRef} image
 * @param {{ width: number, height: number }} [file] the site's own file, when `image` is that file as the page draws it
 */
export function sizeCheck(image, file) {
  const { width, height } = file ?? image;
  if (!width || !height) return makeCheck("photo", "size", "not_checked", { note: "The picture was given by address, so its size was not measured." });
  const side = Math.min(width, height);
  const note = `${width}x${height}px.`;
  return makeCheck("photo", "size", side >= SIZE.good ? "pass" : side >= SIZE.poor ? "partial" : "fail", {
    note: side >= SIZE.good ? note : `${note} Profiles show a photo up to about ${SIZE.good}px across, so this one is stretched there.`,
  });
}

/**
 * "The same image everywhere": of the pictures that are shown somewhere, are
 * they one picture? Identical files are the same by their hash (code). Files
 * that differ are the same picture only when the model grouped them (the same
 * original, resized or cropped), and then the line says the model decided.
 * @param {(PhotoInput & { hash: string | null })[]} photos
 * @param {string[][]} groups ids the model says are the same picture
 */
export function sameImageCheck(photos, groups) {
  const shown = photos.filter((p) => p.shownOn.length);
  const places = shown.reduce((n, p) => n + p.shownOn.length, 0);
  if (places < 2) return makeCheck("photo", "same_image", "not_checked", { note: "We know of only one place this picture is shown, so there is nothing to compare." });
  // Union the pictures: by hash, then by the model's groups.
  /** @type {Map<string, string>} */
  const root = new Map(shown.map((p) => [p.image.id, p.image.id]));
  const find = (/** @type {string} */ id) => {
    let r = id;
    while (root.get(r) !== r) r = /** @type {string} */ (root.get(r));
    return r;
  };
  const join = (/** @type {string} */ a, /** @type {string} */ b) => {
    if (root.has(a) && root.has(b)) root.set(find(a), find(b));
  };
  let byModel = false;
  for (const a of shown) for (const b of shown) if (a !== b && a.hash && a.hash === b.hash) join(a.image.id, b.image.id);
  for (const g of groups ?? []) {
    for (const id of g.slice(1)) {
      if (root.has(g[0]) && root.has(id) && find(g[0]) !== find(id)) {
        join(g[0], id);
        byModel = true;
      }
    }
  }
  /** @type {Map<string, string[]>} */
  const sets = new Map();
  for (const p of shown) sets.set(find(p.image.id), [...(sets.get(find(p.image.id)) ?? []), ...p.shownOn]);
  const list = [...sets.values()].map((where) => where.join(", "));
  if (sets.size === 1) {
    return makeCheck("photo", "same_image", "pass", { note: `One picture in all ${places} places: ${list[0]}.`, ...(byModel ? { by: /** @type {const} */ ("ai") } : {}) });
  }
  const biggest = Math.max(...[...sets.values()].map((w) => w.length));
  return makeCheck("photo", "same_image", biggest / places >= 0.5 && sets.size === 2 ? "partial" : "fail", {
    value: biggest / places,
    note: `${sets.size} different pictures across ${places} places: ${list.map((l, i) => `(${i + 1}) ${l}`).join("; ")}.`,
    by: "ai",
  });
}

/**
 * One picture's checklist with the advice applied: a criterion the model
 * passed for this picture while also advising a change to it is a partial
 * worth PASS_WITH_OPEN_FIX, and says so. Verdict and advice cannot disagree.
 * @param {Check[]} checks the picture's checklist
 * @param {{ picture: string, criterion: string, text: string }[]} advice
 * @param {string} pictureId
 * @returns {Check[]}
 */
export function applyAdvice(checks, advice, pictureId) {
  const against = new Map((advice ?? []).filter((a) => a.picture === pictureId && a.criterion && a.criterion !== "none").map((a) => [`photo.${a.criterion}`, a.text]));
  return checks.map((c) =>
    c.by === "ai" && c.status === "pass" && against.has(c.id)
      ? { ...c, status: /** @type {const} */ ("partial"), value: PASS_WITH_OPEN_FIX, note: `${c.note} Not a full pass: the advice asks for a change here ("${String(against.get(c.id)).slice(0, 140)}").`.trim() }
      : c
  );
}

const PHOTO_BRIEF = `${JUDGE_BRIEF}

This call: the pictures the person uses of themselves, each with where it is shown.
Judge every picture on its own, as a picture, the way a portrait photographer or a recruiter glancing at a profile would.
A picture found on their site comes as the page draws it: with the page's own filter ("in black and white") and cut to its frame. Judge what a visitor sees: say nothing about colours the page takes out or edges it cuts off, and remember that the look can be changed on the site without a new photo. When the list says phones do not show a picture, say so where it matters, and never write as if everyone sees it.
Write one finding for each picture, with everything to do about it in the order to do it. Never one finding for the crop and another for the light or the background of the same picture.

kind: "photograph" for a camera photo of a person; "illustration" for a drawing, painting, cartoon, 3D render or a photo so heavily filtered it reads as art; "logo_or_graphic"; "not_a_person" for a photo of something else; "unsure" when you cannot tell, and say why in caveats. A watercolor or cartoon of a person is an illustration, however good it is.
real_photo passes only for a photograph of one person. An illustration, logo or group shot fails it.
Judge the other criteria for every picture that shows a person, drawn or photographed: the crop, the light, the background, what it signals.
people: how many people are in the picture.
description: one plain sentence saying what the picture is (for example "a studio headshot of a man in a suit jacket against a grey backdrop").

same_picture_groups: list the ids that are the same picture: the same original photo or artwork, even when one copy is resized, cropped or recompressed. This compares pictures only. Two different pictures are never the same picture, whoever is in them. Do not say or imply whether different pictures show the same person; you cannot know and it is not asked.

Never identify anyone, and never comment on a person's attractiveness, age, weight, ethnicity, gender or health. Clothing, grooming choices and setting are fair to mention only as what they signal for the person's field and goal, and only with something they can act on.
Do not infer or mention how anyone feels or what a face conveys: say only whether the face is easy to see (large enough, sharp, lit, not covered or turned away).

advice: up to five concrete things that would make their photo better, most useful first. Each names what to change and how ("crop tighter: about 5% of the frame is empty above your head"). When one of their pictures is already a good photograph, the advice starts from that one: where to use it, and what to fix in it.
Each piece of advice names the picture it is about and the criterion it would improve ("none" when it is only about where to use a picture). Your advice and your verdicts must agree: if you advise changing a picture's crop, light, background or what it signals, that criterion is not a pass for that picture. Code lowers a pass that has advice against it.
verdict: two or three sentences: which picture should be their photo everywhere, and why.

Findings here are about which picture is shown where, and what to change. Evidence is "screenshot" with the picture's id, or "measurement" with a check id.`;

/**
 * The photo stage.
 * @param {import("./types").AuditInput} input
 * @param {import("./types").AuditDeps & { emit: (step: Partial<import("./types").ProgressStep>) => void, now: () => Date, state: import("./types").AuditState }} deps
 * @returns {Promise<import("./types").SurfaceDraft>}
 */
export async function auditPhoto(input, deps) {
  deps.emit({ kind: "start", by: "code", narration: "Looking at the face you put on your work.", log: "collecting your pictures" });
  const { photos, skipped } = await gatherPhotos(input, deps.state, deps.fetcher);
  const source = photos.length === 1 ? "1 picture" : `${photos.length} pictures`;
  if (!photos.length) {
    return { id: "photo", status: "failed", source, summary: "", checks: [], findings: [], facts: {}, corpus: [], imageIds: [], caveats: skipped, error: skipped[0] ?? "No picture could be read." };
  }
  const primary = primaryPhoto(photos);
  const ids = photos.map((p) => p.image.id);
  const sizeChecks = new Map(photos.map((p) => [p.image.id, sizeCheck(p.image, p.fileSize)]));
  const exact = photos.filter((a) => photos.some((b) => a !== b && a.hash && a.hash === b.hash)).map((p) => p.image.id);
  for (const p of photos) deps.emit({ kind: "log", by: "code", shot: p.image.id, log: `${p.image.label}: ${p.fileSize?.width ?? p.image.width ?? "?"}x${p.fileSize?.height ?? p.image.height ?? "?"}px, shown on ${p.shownOn.join(", ") || "nothing yet"}` });

  const listing = photos
    .map((p) => `- "${p.image.id}": ${redactContacts(p.image.label)}. Shown on: ${p.shownOn.join(", ") || "nowhere yet"}.${p.uploaded ? " The person gave us this one as their real photo." : ""}${p.found ? " We found this one on their site from its layout alone: say what it is, it may not be a picture of a person." : ""}`)
    .join("\n");
  const facts = `Measured facts (check id, result, detail):\n${[...sizeChecks.entries()].map(([id, c]) => `- photo.size for "${id}" [${c.status}] ${c.note}`).join("\n")}${exact.length ? `\n- These files are byte for byte identical: ${exact.join(", ")}.` : ""}\n- The picture people meet most is "${primary.image.id}" (shown in the most places).`;
  const resolveIds = surfaceCheckIds("photo");
  /** @type {import("./types").JudgeRequest["parts"]} */
  const parts = [
    { type: "text", text: subjectLines(input.subject) },
    { type: "text", text: `The pictures:\n${listing}` },
    { type: "text", text: `Criteria to judge, for each picture:\n${criteriaLines("photo")}` },
    { type: "text", text: facts },
    ...photos.map((p) => /** @type {const} */ ({ type: "image", image: p.image })),
    { type: "text", text: `Check ids a finding may resolve: ${resolveIds.join(", ")}` },
  ];
  deps.emit({ kind: "log", by: "ai", narration: "Is this a photo of a person, and is it a good one?", question: "Is this a real photo, and would you trust the person in it with your project?", shot: primary.image.id, log: `looking at ${source}` });
  const answer = /** @type {any} */ (await deps.ai.judge({ stage: "photo", system: PHOTO_BRIEF, parts, schema: photoSchema(ids, resolveIds) }));

  const known = { corpus: normalizeForQuote(`${listing}\n${facts}`), imageIds: new Set(ids), checkIds: new Set(resolveIds) };
  const judged = new Map((answer.photos ?? []).map((/** @type {any} */ p) => [p.id, p]));
  // A picture found on the site (pictures.mjs) is kept only when the model sees one person in it.
  const onePerson = (/** @type {string} */ id) => ["photograph", "illustration"].includes(judged.get(id)?.kind) && (judged.get(id)?.people ?? 1) === 1;
  const leftOut = photos.filter((p) => p.found && !onePerson(p.image.id));
  const kept = photos.filter((p) => !leftOut.includes(p));
  const leftOutNotes = leftOut.map((p) => `A picture found on your site was left out, because it does not look like a picture of one person: ${judged.get(p.image.id)?.description || p.image.label} (${p.shownOn.join(", ")}).`);
  if (!kept.length) {
    return { id: "photo", status: "failed", source, summary: "", checks: [], findings: [], facts: {}, corpus: [listing, facts], imageIds: ids, caveats: [...leftOutNotes, ...skipped], error: "No picture of a person was found: add a photo to your profile." };
  }
  const shown = leftOut.some((p) => p.image.id === primary.image.id) ? primaryPhoto(kept) : primary;
  const same = sameImageCheck(kept, answer.same_picture_groups ?? []);
  /** The checklist one picture would have. */
  const advice = (answer.advice ?? [])
    .map((/** @type {any} */ a) => ({ picture: String(a?.picture ?? ""), criterion: String(a?.criterion ?? "none"), text: String(a?.text ?? "").trim() }))
    .filter((/** @type {{ text: string }} */ a) => a.text)
    .slice(0, 5);
  const checksFor = (/** @type {string} */ id) => applyAdvice([...checksFromVerdicts("photo", judged.get(id)?.verdicts ?? [], known, aiKeys("photo")), /** @type {Check} */ (sizeChecks.get(id)), same], advice, id);
  const checks = checksFor(shown.image.id);

  // What the best real photograph would score if it were the one everywhere.
  const real = kept.filter((p) => judged.get(p.image.id)?.kind === "photograph" && (judged.get(p.image.id)?.people ?? 1) === 1);
  const asEverywhere = (/** @type {string} */ id) => surfaceScore(checksFor(id).map((c) => (c.id === "photo.same_image" && c.value != null ? { ...c, value: 1 } : c)));
  const best = real.map((p) => ({ id: p.image.id, score: asEverywhere(p.image.id) })).sort((a, b) => (b.score ?? -1) - (a.score ?? -1))[0] ?? null;

  for (const p of photos) {
    const j = judged.get(p.image.id);
    deps.emit({ kind: "log", by: "ai", shot: p.image.id, log: `${p.image.id}: ${j ? `${String(j.kind).replace(/_/g, " ")}. ${j.description}` : "no verdict"}` });
  }
  const { drafts, unsupported } = draftsFromFindings("photo", answer.findings, known);
  return {
    id: "photo",
    status: "read",
    source,
    summary: String(answer.summary ?? ""),
    checks,
    findings: drafts,
    facts: {
      primary: shown.image.id,
      verdict: String(answer.verdict ?? ""),
      best: best?.id ?? null,
      photos: photos.map((p) => ({ id: p.image.id, label: p.image.label, shownOn: p.shownOn, width: p.fileSize?.width ?? p.image.width ?? null, height: p.fileSize?.height ?? p.image.height ?? null, kind: judged.get(p.image.id)?.kind ?? "unsure", description: judged.get(p.image.id)?.description ?? "", ...(p.found ? { found: true } : {}), ...(leftOut.includes(p) ? { leftOut: true } : {}) })),
      samePictureGroups: answer.same_picture_groups ?? [],
      unsupported,
    },
    corpus: [listing, facts],
    imageIds: ids,
    caveats: [...(answer.caveats ?? []).map(String), ...leftOutNotes, ...skipped],
    potentialScore: best?.score ?? null,
    advice: advice.map((/** @type {{ text: string }} */ a) => a.text),
  };
}
