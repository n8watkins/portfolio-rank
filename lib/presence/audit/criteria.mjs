// @ts-check
// The audit's criteria, one table: what each surface is judged on, who judges
// it (code or the AI model) and how much of the surface's score it carries.
// The wording follows the product outline's "Audit criteria".
//
// The weights are editorial choices, kept here and nowhere else:
//   3  decides a first impression (who you are, your best work, a real photo)
//   2  a visitor would notice it
//   1  hygiene
// docs/PRESENCE-AUDIT.md explains the score built from them (score.mjs).

/** @typedef {import("./types").SurfaceId} SurfaceId */
/** @typedef {{ key: string, by: import("./types").JudgedBy, weight: number, text: string }} Criterion */

/** @type {Record<SurfaceId, Criterion[]>} */
export const CRITERIA = {
  photo: [
    { key: "real_photo", by: "ai", weight: 3, text: "It's a real photo of a person, not an illustration, logo or avatar." },
    { key: "framing", by: "ai", weight: 2, text: "Face fills most of the frame, cropped at head and shoulders; eyes visible and in focus." },
    { key: "light", by: "ai", weight: 2, text: "Light is soft and even, with no harsh shadows, backlight or colour cast." },
    { key: "background", by: "ai", weight: 1, text: "The background is calm and doesn't compete with you." },
    { key: "expression_fit", by: "ai", weight: 1, text: "Your face is easy to see and the look fits your field." },
    { key: "size", by: "code", weight: 1, text: "Big enough to stay sharp at every size it's shown." },
    { key: "same_image", by: "code", weight: 2, text: "The same image everywhere people meet you." },
  ],
  site: [
    { key: "five_second", by: "ai", weight: 3, text: "Five-second test: from the first screen, can a stranger say who you are, what you do and what to do next?" },
    { key: "best_work_first", by: "ai", weight: 3, text: "Your best work comes first, and each project says the problem, your part, the result, and shows it." },
    { key: "voice", by: "ai", weight: 2, text: "It sounds like a person, not a template, and something shows your interests." },
    { key: "craft", by: "ai", weight: 2, text: "Visual craft compared with the top sites in your field; obvious unchanged templates are called out." },
    { key: "not_stale", by: "ai", weight: 1, text: "Nothing stale: no \"currently learning\" from years ago, no dead projects up top." },
    { key: "name_visible", by: "code", weight: 2, text: "Your full name is easy to read on the first screen." },
    { key: "primary_action", by: "code", weight: 2, text: "The first screen has one obvious next step: contact you, or see your work." },
    { key: "first_project_depth", by: "code", weight: 2, text: "On a phone, your first project is within a screen or two of the top." },
    { key: "fast", by: "code", weight: 2, text: "Loads fast." },
    { key: "phone_fit", by: "code", weight: 2, text: "Works on a phone without sideways scrolling." },
    { key: "https", by: "code", weight: 1, text: "Served over HTTPS." },
    { key: "links", by: "code", weight: 2, text: "No broken links." },
    { key: "meta", by: "code", weight: 1, text: "Title, description, share image and icon are set." },
    { key: "alt_text", by: "code", weight: 1, text: "Images have alt text." },
    { key: "contrast", by: "code", weight: 1, text: "Text has enough contrast." },
    { key: "clean_load", by: "code", weight: 1, text: "Loads without errors: no failed requests, no console errors." },
    { key: "domain_contact", by: "code", weight: 1, text: "Own domain, and a clear way to contact you." },
  ],
  github: [
    { key: "pins_strongest", by: "ai", weight: 2, text: "The pinned repos are your strongest work, judged from how they are presented." },
    { key: "readmes", by: "ai", weight: 3, text: "READMEs explain what the project is, show it, and say how to run it." },
    { key: "same_story", by: "ai", weight: 2, text: "Your profile tells the same story as your site and LinkedIn." },
    { key: "profile_basics", by: "code", weight: 2, text: "Profile README, bio and a site link that works are set." },
    { key: "pin_metadata", by: "code", weight: 2, text: "Pinned repos have descriptions, topics and working demo links." },
    { key: "activity", by: "code", weight: 1, text: "Recent activity, and nothing broken or abandoned pinned." },
  ],
  linkedin: [
    { key: "headline", by: "ai", weight: 3, text: "Headline says what you do and for whom, not only a job title." },
    { key: "about", by: "ai", weight: 3, text: "About opens with a hook in your voice and ends with what you want next." },
    { key: "banner", by: "ai", weight: 1, text: "Banner is yours, not the default, and supports the story." },
    { key: "experience", by: "ai", weight: 3, text: "Featured shows your best work; experience lines show results, not duties." },
    { key: "skills_fit", by: "ai", weight: 2, text: "Skills and wording match the roles or clients you want." },
    { key: "custom_url", by: "code", weight: 1, text: "Custom profile address." },
    { key: "matches_resume", by: "code", weight: 2, text: "Dates and titles match your resume." },
  ],
  resume: [
    { key: "results", by: "ai", weight: 3, text: "Lines show results and numbers, not duties." },
    { key: "fit_skim", by: "ai", weight: 3, text: "Fits the role you want; the strongest work is easy to find in a 10-second skim." },
    { key: "reads_as_text", by: "code", weight: 2, text: "Reads cleanly as text for hiring systems." },
    { key: "length", by: "code", weight: 1, text: "One or two pages." },
    { key: "links", by: "code", weight: 1, text: "Links work." },
  ],
  together: [
    { key: "one_story", by: "ai", weight: 3, text: "One clear \"what I do\" across every place you show up." },
    { key: "same_identity", by: "ai", weight: 3, text: "Same photo, same name, same story." },
    { key: "cross_links", by: "code", weight: 2, text: "Each place links to the others, so someone who finds one finds all." },
  ],
};

/**
 * How much fixing a check changes what someone who might hire this person
 * does next. Only the ORDER of the fixes uses it (score.mjs rankFindings),
 * never a score: the weights above say how much of a place's score a check
 * carries, and a place with few checks (the photo) would otherwise put a crop
 * ahead of a first screen that does not say what the person does.
 *   3    decides whether they read on: who you are, and your best work, on the site and in the pins
 *   2    what they act on: the next step, a dead link, the empty profile, a real photo
 *   1    they notice it (every check not named here)
 *   0.5  polish
 * @type {Record<string, number>}
 */
export const HIRING_PULL = {
  "site.five_second": 3,
  "site.best_work_first": 3,
  "github.pins_strongest": 3,
  "linkedin.headline": 3,
  "linkedin.experience": 3,
  "resume.results": 3,
  "resume.fit_skim": 3,
  "site.first_project_depth": 2,
  "site.primary_action": 2,
  "site.links": 2,
  "site.phone_fit": 2,
  "photo.real_photo": 2,
  "github.profile_basics": 2,
  "linkedin.about": 2,
  "resume.reads_as_text": 2,
  "photo.framing": 0.5,
  "photo.light": 0.5,
  "photo.background": 0.5,
  "photo.expression_fit": 0.5,
  "photo.size": 0.5,
  "site.https": 0.5,
  "site.meta": 0.5,
  "site.alt_text": 0.5,
  "site.contrast": 0.5,
  "site.clean_load": 0.5,
  "site.domain_contact": 0.5,
  "linkedin.banner": 0.5,
  "linkedin.custom_url": 0.5,
  "resume.length": 0.5,
  "together.cross_links": 0.5,
};

/** A check's pull on a hiring decision (HIRING_PULL), 1 when the table does not name it. */
export const hiringPull = (/** @type {string} */ id) => HIRING_PULL[id] ?? 1;

/** Every surface, in the order the audit runs and the page lists them. */
export const SURFACES = /** @type {SurfaceId[]} */ (["photo", "site", "github", "linkedin", "resume", "together"]);

/** "<surface>.<key>". */
export const checkId = (/** @type {SurfaceId} */ surface, /** @type {string} */ key) => `${surface}.${key}`;

/** The criterion behind a check id, or null. */
export function criterionOf(/** @type {string} */ id) {
  const [surface, key] = String(id).split(".");
  const list = CRITERIA[/** @type {SurfaceId} */ (surface)];
  return list?.find((c) => c.key === key) ?? null;
}

/** The keys a surface's model call must answer. */
export const aiKeys = (/** @type {SurfaceId} */ surface) => CRITERIA[surface].filter((c) => c.by === "ai").map((c) => c.key);
