// @ts-check
// What an audit of a profile sends to the AI, in the reader's words: the note
// beside the button that starts one (components/presence/AuditPanel.tsx).
// Pressing it is the agreement to exactly this, so every part here has to be
// what the stages send (./inputs.mjs and each stage), no more and no less.
// tests/presence-audit-inputs.test.mjs runs whole audits over every mix of
// links, files, photo and goals, and fails when the two differ.

/** The sites an audit reads: the one it scores, and ./site.mjs MAX_EXTRA_SITES beside it. */
const SITES_READ = 4;

/** Whether any text came out of an uploaded file. None does out of a scan. */
export const hasText = (/** @type {{ textChars?: number | null } | null | undefined} */ file) => Boolean(file?.textChars);

const listed = (/** @type {string[]} */ words) => (words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}` : words[0]);

/**
 * What of this profile goes to the AI, naming only what is there.
 * @param {{
 *   links: { kind: string }[],
 *   resume: { textChars?: number | null } | null,
 *   linkedin: { textChars?: number | null } | null,
 *   photo: { source: "github" | "upload" },
 *   headline: string,
 *   linkedinGoal: string | null,
 *   targetRoles: string[],
 * }} p the owner's view of it (../profile/store.mjs ownerView)
 */
export function sentToAi(p) {
  const sites = p.links.filter((l) => l.kind === "site").length;
  // The roles are only asked about beside a resume's text.
  const goals = p.linkedinGoal || (p.targetRoles.length && hasText(p.resume));
  return listed([
    ...(hasText(p.resume) ? ["the text and links of your resume"] : p.resume ? ["any links in your resume"] : []),
    ...(hasText(p.linkedin) ? ["the text of your LinkedIn"] : []),
    ...(sites ? [`screenshots and text of your ${sites > SITES_READ ? `first ${SITES_READ} sites` : sites > 1 ? "sites" : "site"}`] : []),
    ...(p.photo.source === "upload" ? ["the photo you uploaded"] : []),
    "your GitHub avatar",
    ...(sites ? ["any photo of you on your site"] : []),
    "your public GitHub profile and projects",
    `the ${listed(["name", ...(p.headline ? ["line"] : []), ...(goals ? ["job goals"] : [])])} you gave here`,
  ]);
}
