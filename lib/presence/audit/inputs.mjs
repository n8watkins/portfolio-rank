// @ts-check
// What an account's audit reads, taken from its presence profile
// (../profile/store.mjs) and nowhere else:
//
//   who          the profile's name and one line; the goal the owner chose
//   site         the first link that is a site of their own, and their other
//                sites as "also" (read, not scored)
//   github       the login of the account that is signed in
//   linkedin     the text kept from their upload (never fetched from LinkedIn)
//   resume       the text read out of their PDF, their target roles, and for
//                the resume stage the PDF itself, which only our code reads
//   photos       found, not labelled (./pictures.mjs): the GitHub avatar, the
//                uploaded photo while it is the one in use, and the pictures
//                the capture found on the site
//
// What of this reaches the AI is told beside the button that starts an audit
// (./sent.mjs), so a change to one is a change to the other.
//
// outlineInput is the input without pictures, files or capture: enough to plan
// the audit. stageInput adds what one stage looks at (the site's capture for
// the site stage, the PDF for the resume stage, the pictures for the photo
// stage), loaded from the store.
import { filesOf, fileText, getProfile, githubAvatar } from "../profile/store.mjs";
import { loadCapture } from "./artifacts.mjs";
import { MAX_IMAGE_BYTES } from "./image.mjs";
import { discoverPhotos } from "./pictures.mjs";
import { MAX_EXTRA_SITES } from "./site.mjs";

/** The profile's goal (profile/rules.mjs LINKEDIN_GOALS) as the engine names it. */
export const GOALS = /** @type {Record<string, import("./types").Goal>} */ ({ full_time: "job", contract: "contract", customers: "clients" });

const hostOf = (/** @type {string} */ url) => {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return url;
  }
};

/** The sites to read: the first site link is the one scored, the rest are read beside it. */
export function siteTargets(/** @type {{ links: { kind: string, url: string }[] }} */ profile) {
  const sites = profile.links.filter((l) => l.kind === "site").map((l) => l.url);
  return { site: sites[0] ?? null, also: sites.slice(1, 1 + MAX_EXTRA_SITES) };
}

/**
 * The account's audit input, without pictures or capture; null when the
 * account has no presence profile.
 * @param {any} db
 * @param {string} raterId
 * @param {{ site?: string | null, also?: string[] }} [frozen] the sites as they were when the audit started
 */
export async function outlineInput(db, raterId, frozen = undefined) {
  const profile = await getProfile(db, raterId);
  if (!profile) return null;
  const files = await filesOf(db, raterId);
  const targets = frozen ?? siteTargets(profile);
  const linkedinText = files.linkedin ? await fileText(db, raterId, "linkedin") : null;
  const resumeText = files.resume ? await fileText(db, raterId, "resume") : null;
  const linkedinUrl = profile.links.find((/** @type {{ kind: string }} */ l) => l.kind === "linkedin")?.url;
  const goal = GOALS[String(profile.linkedinGoal ?? "")];
  /** @type {import("./types").AuditInput} */
  const input = {
    subject: { name: profile.displayName || profile.login, ...(goal ? { goal } : {}), ...(profile.headline ? { oneLine: profile.headline } : {}) },
    github: { login: profile.login },
    ...(targets.site ? { site: { url: targets.site, also: (targets.also ?? []).map((url) => ({ url })) } } : {}),
    ...(linkedinText?.trim() ? { linkedin: { text: linkedinText, ...(linkedinUrl ? { profileUrl: linkedinUrl } : {}) } } : {}),
    // A resume no text came out of (a scan) was still given: the audit says so, instead of asking for one.
    ...(files.resume ? { resume: { text: resumeText ?? "", targetRoles: profile.targetRoles, ...(resumeText?.trim() ? {} : { uploaded: true }) } } : {}),
  };
  return { profile, files, input };
}

/** A response body as bytes, or null when it is larger than `max`. */
async function bodyBytes(/** @type {Response} */ res, /** @type {number} */ max) {
  const data = new Uint8Array(await res.arrayBuffer());
  return data.length <= max ? data : null;
}

/**
 * The input for one stage of an account's audit.
 * @param {{
 *   db: any,
 *   store: import("./artifacts.mjs").FileStore,
 *   fetcher: import("./types").SiteFetcher,
 *   raterId: string,
 *   capture: any,
 *   stage: import("./types").StageId,
 * }} from `capture` is the audit row's capture column
 * @returns {Promise<import("./types").AuditInput | null>}
 */
export async function stageInput({ db, store, fetcher, raterId, capture, stage }) {
  const frozen = capture?.site !== undefined ? { site: capture.site ?? null, also: Array.isArray(capture.also) ? capture.also : [] } : undefined;
  const outline = await outlineInput(db, raterId, frozen);
  if (!outline) return null;
  const { profile, files, input } = outline;
  const manifest = capture?.status === "ready" ? capture.manifest : null;
  if (stage === "site" && input.site) {
    const loaded = await loadCapture(store, manifest, { screens: true });
    input.site.capture = loaded.capture;
    for (const extra of input.site.also ?? []) extra.capture = loaded.also.get(extra.url);
  }
  if (stage === "resume" && input.resume && files.resume) {
    // For our own code only (pages, links behind words). Gone or out of reach: the text kept from it is enough.
    const pdf = await store.get(files.resume.objectKey).catch(() => null);
    if (pdf) input.resume.pdf = pdf;
  }
  if (stage === "photo") {
    const got = await fetcher(githubAvatar(raterId, 460), { timeoutMs: 10_000 }).catch(() => null);
    const avatar = got && got.res.status < 400 ? await bodyBytes(got.res, MAX_IMAGE_BYTES).catch(() => null) : null;
    // An uploaded photo they went back from using stays theirs alone.
    const upload = files.photo && profile.photoSource === "upload" ? await store.get(files.photo.objectKey) : null;
    const { portraits } = await loadCapture(store, manifest, { portraits: true });
    input.photos = await discoverPhotos({
      avatar: avatar ? { data: avatar, userId: raterId.slice(3) } : null,
      upload: upload ? { data: upload } : null,
      portraits,
      siteHost: input.site ? hostOf(input.site.url) : "",
    });
  }
  return input;
}
