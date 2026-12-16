// @ts-check
// The resume stage, from the file the person uploaded (a PDF or plain text).
// Code reads the text the way a hiring system would (lib/builder/resume.mjs,
// the same reader the builder uses), counts the pages and asks for every
// link. The model reads it the way a recruiter skims: results or duties, and
// whether the strongest work is easy to find. Given a PDF, the model also
// sees the pages themselves, so it can judge the layout a skim depends on.
import { ResumeInputError, extractResumeText, normalizeResumeText, parseResumeDeterministic } from "../../builder/resume.mjs";
import { JUDGE_BRIEF, checksFromVerdicts, clip, criteriaLines, draftsFromFindings, measuredFactLines, normalizeForQuote, subjectLines, surfaceCheckIds } from "./common.mjs";
import { surfaceSchema } from "./schema.mjs";
import { makeCheck } from "./score.mjs";
import { checkAllLinks } from "./site.mjs";

/** @typedef {import("./types").Check} Check */

const TEXT_MAX = 14_000;
const MAX_LINKS = 25;
const isPdf = (/** @type {Uint8Array} */ b) => b.length > 4 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46;

/** The web addresses written out in a text: with a scheme, or a bare well-known profile address. */
export function linksInText(/** @type {string} */ text) {
  const found = [
    ...[...String(text).matchAll(/https?:\/\/[^\s<>()"']+/gi)].map((m) => m[0]),
    ...[...String(text).matchAll(/(?<![\w/.@-])((?:www\.)?(?:github\.com|linkedin\.com\/in|gitlab\.com)\/[\w.%-]+(?:\/[\w.%-]+)?)/gi)].map((m) => `https://${m[1]}`),
  ].map((u) => u.replace(/[.,;:!?)\]]+$/, ""));
  return [...new Set(found)];
}

/** How many pages a PDF has, or null when it cannot be opened. */
export async function pdfPages(/** @type {Uint8Array} */ bytes) {
  try {
    const { getDocumentProxy } = await import("unpdf");
    const pdf = /** @type {any} */ (await getDocumentProxy(new Uint8Array(bytes), /** @type {any} */ ({ isEvalSupported: false, disableFontFace: true })));
    try {
      return /** @type {number} */ (pdf.numPages);
    } finally {
      await pdf.destroy?.();
    }
  } catch {
    return null;
  }
}

/**
 * The resume as text, with what reading it told us.
 * @param {import("./types").ResumeInput} resume
 */
export async function readResume(resume) {
  const pdf = resume.pdf && isPdf(resume.pdf) ? resume.pdf : null;
  let text = "";
  /** @type {string | null} */
  let unreadable = null;
  if (resume.pdf) {
    try {
      text = await extractResumeText(resume.pdf, { type: pdf ? "application/pdf" : "text/plain" });
    } catch (e) {
      unreadable = e instanceof ResumeInputError ? e.message : "The file could not be read.";
    }
  }
  if (!text && resume.text) text = normalizeResumeText(resume.text);
  return { text, pdf, pages: pdf ? await pdfPages(pdf) : null, unreadable: text ? null : (unreadable ?? "No resume text was given.") };
}

/**
 * The three code checks.
 * @param {Awaited<ReturnType<typeof readResume>>} r
 * @param {ReturnType<typeof parseResumeDeterministic>} parsed
 * @param {Awaited<ReturnType<typeof checkAllLinks>> | null} links
 * @returns {Check[]}
 */
export function resumeCodeChecks(r, parsed, links) {
  /** @type {Check[]} */
  const checks = [];
  if (!r.text) checks.push(makeCheck("resume", "reads_as_text", "fail", { note: `A hiring system would get no text from this file. ${r.unreadable ?? ""}`.trim() }));
  else {
    const odd = (r.text.match(/�|\(cid:\d+\)/g) ?? []).length;
    const found = { "your name on the first line": Boolean(parsed.profile.name), "an email address": parsed.contact.some((c) => c.kind === "email"), "an experience section": parsed.experience.length > 0, "an education or skills section": parsed.education.length > 0 || parsed.skills.length > 0 };
    const lacking = Object.entries(found).filter(([, ok]) => !ok).map(([k]) => k);
    const status = odd > 5 || lacking.length >= 3 ? "fail" : odd || lacking.length ? "partial" : "pass";
    checks.push(
      makeCheck("resume", "reads_as_text", status, {
        note: `${r.text.length.toLocaleString("en-US")} characters of text come out. ${lacking.length ? `Reading it as a hiring system does, we could not find: ${lacking.join(", ")}.` : "Your name, email, experience and education or skills are all found where a hiring system looks."}${odd ? ` ${odd} characters come out as unreadable symbols.` : ""}`,
      })
    );
  }
  checks.push(
    r.pages == null
      ? makeCheck("resume", "length", "not_checked", { note: "Pages are counted from the PDF, and this resume came as plain text." })
      : makeCheck("resume", "length", r.pages <= 2 ? "pass" : r.pages === 3 ? "partial" : "fail", { note: `${r.pages} ${r.pages === 1 ? "page" : "pages"}.` })
  );
  checks.push(
    !links || !links.checked
      ? makeCheck("resume", "links", "not_checked", { note: "No web addresses are written out in the text. A link hidden behind a word in the PDF cannot be read from its text, so those were not checked." })
      : makeCheck("resume", "links", links.broken.length ? "fail" : "pass", {
          note: links.broken.length
            ? `${links.broken.length} of ${links.checked} links broken: ${links.broken.map((b) => `${b.url} (${b.status ?? "no answer"})`).join(", ")}.`
            : `${links.checked} links checked, none broken.${links.blocked.length ? ` ${links.blocked.length} block automated checks, so those are unsure.` : ""}`,
        })
  );
  return checks;
}

const RESUME_BRIEF = `${JUDGE_BRIEF}

This call: the person's resume.
You get its text as a hiring system reads it and, when it was uploaded as a PDF, the document itself, so you can see the layout a recruiter skims.
Skim it for ten seconds first, as a recruiter does, and judge fit_skim from what that skim found. Then read the lines: a result names what changed and by how much; a duty names what the job was.
When a line could carry a number and has none, do not invent one: ask for it in the fix ("add how many users, or how much faster").
Quotes come from the text block "resume text".`;

/**
 * The resume stage.
 * @param {import("./types").AuditInput} input
 * @param {import("./types").AuditDeps & { emit: (step: Partial<import("./types").ProgressStep>) => void }} deps
 * @returns {Promise<import("./types").SurfaceDraft>}
 */
export async function auditResume(input, deps) {
  const rin = /** @type {NonNullable<typeof input.resume>} */ (input.resume);
  deps.emit({ kind: "start", by: "code", narration: "Reading your resume the way a hiring system does.", log: "extracting the resume's text" });
  const r = await readResume(rin);
  if (!r.text && !r.pdf) {
    return { id: "resume", status: "failed", source: "resume", summary: "", checks: [], findings: [], facts: {}, corpus: [], imageIds: [], caveats: [], error: r.unreadable ?? "The resume could not be read." };
  }
  const parsed = parseResumeDeterministic(r.text);
  const urls = linksInText(r.text).slice(0, MAX_LINKS);
  const links = urls.length ? await checkAllLinks(urls, deps.fetcher) : null;
  const codeChecks = resumeCodeChecks(r, parsed, links);
  deps.emit({ kind: "log", by: "code", log: `${r.pages ?? "?"} pages, ${r.text.length.toLocaleString("en-US")} characters of text, ${urls.length} links` });

  const text = clip(r.text, TEXT_MAX);
  const facts = `Measured facts (check id, result, detail):\n${measuredFactLines(codeChecks)}`;
  const roles = rin.targetRoles?.length ? `The roles they want: ${rin.targetRoles.join(", ")}.` : "They have not said which roles they want: judge fit against their field and goal above.";
  const resolveIds = surfaceCheckIds("resume");
  /** @type {import("./types").JudgeRequest["parts"]} */
  const parts = [
    { type: "text", text: subjectLines(input.subject) },
    { type: "text", text: `${roles}\nCriteria to judge:\n${criteriaLines("resume")}` },
    { type: "text", text: facts },
    ...(r.pdf ? [/** @type {const} */ ({ type: "pdf", data: r.pdf, title: "resume" })] : []),
    { type: "text", text: r.text ? `Text block "resume text" (as extracted, the way a hiring system reads it):\n${text}` : "No text could be extracted from the PDF: read the document itself, and use screenshot evidence with source \"resume\"." },
    { type: "text", text: "Peers: no peer resumes exist to compare with. Every finding's peer.measured is false." },
    { type: "text", text: `Check ids a finding may resolve: ${resolveIds.join(", ")}` },
  ];
  deps.emit({ kind: "log", by: "ai", narration: "Skimming your resume for ten seconds, like a recruiter.", question: "Do the lines show results, and is the strongest work easy to find?", log: "reading the resume" });
  const answer = /** @type {any} */ (await deps.ai.judge({ stage: "resume", system: RESUME_BRIEF, parts, schema: surfaceSchema("resume", { resolveIds }) }));

  const known = { corpus: normalizeForQuote(`${text}\n${facts}`), imageIds: new Set(r.pdf ? ["resume"] : []), checkIds: new Set(resolveIds) };
  const { drafts, unsupported } = draftsFromFindings("resume", answer.findings, known);
  return {
    id: "resume",
    status: "read",
    source: r.pages ? `resume, ${r.pages} ${r.pages === 1 ? "page" : "pages"}` : "resume",
    summary: String(answer.summary ?? ""),
    checks: [...checksFromVerdicts("resume", answer.verdicts, known), ...codeChecks],
    findings: drafts,
    facts: {
      name: parsed.profile.name,
      headline: parsed.profile.headline,
      summary: parsed.profile.summary.slice(0, 600),
      links: urls,
      experience: /** @type {{ title: string, org: string, start: string, end: string }[]} */ (parsed.experience).map((e) => ({ title: e.title, org: e.org, start: e.start, end: e.end })),
      unsupported,
    },
    corpus: [text, facts],
    imageIds: r.pdf ? ["resume"] : [],
    caveats: (answer.caveats ?? []).map(String),
  };
}
