// @ts-check
// The resume stage, from the file the person uploaded and the text kept from
// it. Code reads the text the way a hiring system would (lib/builder/resume.mjs,
// the same reader the builder uses), counts the PDF's pages and asks for every
// link, the ones behind a word too. The model reads the text the way a
// recruiter skims: results or duties, and whether the strongest work is easy
// to find. It is never given the PDF: a file cannot be cleaned of contact
// details the way its text is (redact.mjs), so nothing here judges the layout.
import { extractResumeText, normalizeResumeText, parseResumeDeterministic } from "../../builder/resume.mjs";
import { aiKeys } from "./criteria.mjs";
import { JUDGE_BRIEF, checksFromVerdicts, clip, criteriaLines, draftsFromFindings, measuredFactLines, normalizeForQuote, subjectLines, surfaceCheckIds } from "./common.mjs";
import { checkAllLinks } from "./links.mjs";
import { keepReading } from "./reading.mjs";
import { redactContacts } from "./redact.mjs";
import { surfaceSchema } from "./schema.mjs";
import { makeCheck } from "./score.mjs";

/** @typedef {import("./types").Check} Check */

const TEXT_MAX = 14_000;
const MAX_LINKS = 25;
/** Links are read from at most this many pages. */
const MAX_LINK_PAGES = 20;
const isPdf = (/** @type {Uint8Array} */ b) => b.length > 4 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46;

/** The web addresses written out in a text: with a scheme, or a bare well-known profile address. */
export function linksInText(/** @type {string} */ text) {
  const found = [
    ...[...String(text).matchAll(/https?:\/\/[^\s<>()"']+/gi)].map((m) => m[0]),
    ...[...String(text).matchAll(/(?<![\w/.@-])((?:www\.)?(?:github\.com|linkedin\.com\/in|gitlab\.com)\/[\w.%-]+(?:\/[\w.%-]+)?)/gi)].map((m) => `https://${m[1]}`),
  ].map((u) => u.replace(/[.,;:!?)\]]+$/, ""));
  return [...new Set(found)];
}

/** An address without what does not change where it leads, to tell two spellings of one link. */
const sameLink = (/** @type {string} */ url) => url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "").toLowerCase();

/**
 * What only the PDF itself can tell: how many pages it has, and the web
 * addresses behind its words (link annotations, which its text does not
 * show). Null when it cannot be opened.
 */
export async function readPdf(/** @type {Uint8Array} */ bytes) {
  try {
    const { getDocumentProxy } = await import("unpdf");
    const pdf = /** @type {any} */ (await getDocumentProxy(new Uint8Array(bytes), /** @type {any} */ ({ isEvalSupported: false, disableFontFace: true })));
    try {
      const pages = /** @type {number} */ (pdf.numPages);
      /** @type {string[]} */
      const links = [];
      for (let n = 1; n <= Math.min(pages, MAX_LINK_PAGES); n++) {
        // A page whose links cannot be read costs its links, not the count.
        const annotations = await pdf.getPage(n).then((/** @type {any} */ p) => p.getAnnotations()).catch(() => []);
        for (const a of annotations) if (a?.subtype === "Link" && /^https?:\/\//i.test(a.url ?? "")) links.push(String(a.url));
      }
      return { pages, links: [...new Set(links)] };
    } finally {
      await pdf.destroy?.();
    }
  } catch {
    return null;
  }
}

/**
 * The resume as text, with what the file told us. Text already read out of
 * the file is used as it is; `pages` is null when there is no PDF that opens.
 * @param {import("./types").ResumeInput} resume
 */
export async function readResume(resume) {
  const file = resume.pdf?.length ? resume.pdf : null;
  const pdf = file && isPdf(file) ? await readPdf(file) : null;
  let text = normalizeResumeText(resume.text ?? "");
  if (!text && file) text = await extractResumeText(file, { type: isPdf(file) ? "application/pdf" : "text/plain" }).catch(() => "");
  const written = linksInText(text);
  const known = new Set(written.map(sameLink));
  return { text, pages: pdf?.pages ?? null, links: [...written, ...(pdf?.links ?? []).filter((url) => !known.has(sameLink(url)))].slice(0, MAX_LINKS) };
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
  if (!r.text) checks.push(makeCheck("resume", "reads_as_text", "fail", { note: "A hiring system would get no text from this file. That is usual for a scan, where the pages are pictures." }));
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
      ? makeCheck("resume", "length", "not_checked", { note: "Pages are counted from the PDF file, and we had none we could open: only the resume's text was read." })
      : makeCheck("resume", "length", r.pages <= 2 ? "pass" : r.pages === 3 ? "partial" : "fail", { note: `${r.pages} ${r.pages === 1 ? "page" : "pages"}.` })
  );
  checks.push(
    !links || !links.checked
      ? makeCheck("resume", "links", "not_checked", { note: r.pages == null ? "No web addresses are written out in the text. A link behind a word can only be read from the PDF file, and we had none we could open, so those were not checked." : "There are no web links in it, written out or behind a word." })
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
You get its text, as a hiring system reads it. You do not see its pages: never comment on layout, fonts, columns, spacing or design, and do not guess at them from how the text is broken into lines.
Skim it for ten seconds first, as a recruiter does, and judge fit_skim from what that skim found: what comes first, what is named, and how far down the strongest work is. Then read the lines: a result names what changed and by how much; a duty names what the job was.
When a line could carry a number and has none, do not invent one: ask for it in the fix ("add how many users, or how much faster").
Quotes come from the text block "resume text".`;

/** What the result says about how the resume was read. */
const TEXT_ONLY = "We read your resume's words, not its layout: fonts, columns and spacing were not judged.";

const sourceOf = (/** @type {number | null} */ pages) => (pages ? `resume, ${pages} ${pages === 1 ? "page" : "pages"}` : "resume");

/**
 * The result for a PDF that opens and has no text in it. There is nothing to
 * ask a model about, and the one thing to fix is already known.
 * @param {Check[]} codeChecks
 * @param {number} pages
 * @param {string[]} links
 * @returns {import("./types").SurfaceDraft}
 */
function noTextResult(codeChecks, pages, links) {
  const reads = /** @type {Check} */ (codeChecks.find((c) => c.id === "resume.reads_as_text"));
  return {
    id: "resume",
    status: "read",
    source: sourceOf(pages),
    summary: "Your resume opens, but there is no text in it to read. A hiring system would see an empty page, and so did we.",
    checks: [...aiKeys("resume").map((key) => makeCheck("resume", key, "unsure", { note: "There was no text to judge this from. Upload a resume with text in it to get an answer." })), ...codeChecks],
    findings: [
      {
        id: "resume-1",
        surface: "resume",
        title: "Your resume has no text in it",
        evidence: [{ kind: "measurement", source: "resume.reads_as_text", text: reads.note, verified: true }],
        whyItMatters: "Hiring systems search resumes by their words. With none to find, yours can be passed over before a person opens it.",
        peerComparison: { measured: false, text: "No peer resumes were compared." },
        fix: "Open the document you wrote it in and save it as a PDF from there, instead of scanning or photographing a printed copy. To check it, open the PDF and try to select a line of text.",
        copyText: null,
        effort: "5min",
        thenEffort: null,
        resolves: ["resume.reads_as_text"],
      },
    ],
    facts: { links, unsupported: [] },
    corpus: [],
    imageIds: [],
    caveats: [],
  };
}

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
  if (!r.text && r.pages == null) {
    return { id: "resume", status: "failed", source: "resume", summary: "", checks: [], findings: [], facts: {}, corpus: [], imageIds: [], caveats: [], error: "Your resume file could not be opened. Upload it again from your profile, as a PDF saved from the document you wrote it in." };
  }
  const parsed = parseResumeDeterministic(r.text);
  const links = r.links.length ? await checkAllLinks(r.links, deps.fetcher) : null;
  const codeChecks = resumeCodeChecks(r, parsed, links);
  deps.emit({ kind: "log", by: "code", log: `${r.pages ?? "?"} pages, ${r.text.length.toLocaleString("en-US")} characters of text, ${r.links.length} links` });
  if (!r.text) return noTextResult(codeChecks, /** @type {number} */ (r.pages), r.links);

  // Code read the original above. The model, and the text its quotes are looked up in, get it without contact details.
  const text = clip(redactContacts(r.text), TEXT_MAX);
  const facts = redactContacts(`Measured facts (check id, result, detail):\n${measuredFactLines(codeChecks)}\n- Links in the file, also those behind a word: ${r.links.join(" , ") || "none found"}`);
  const roles = rin.targetRoles?.length ? `The roles they want: ${rin.targetRoles.join(", ")}.` : "They have not said which roles they want: judge fit against their field and goal above.";
  const resolveIds = surfaceCheckIds("resume");
  /** @type {import("./types").JudgeRequest["parts"]} */
  const parts = [
    { type: "text", text: subjectLines(input.subject) },
    { type: "text", text: `${roles}\nCriteria to judge:\n${criteriaLines("resume")}` },
    { type: "text", text: facts },
    { type: "text", text: `Text block "resume text" (as extracted, the way a hiring system reads it):\n${text}` },
    { type: "text", text: "Peers: no peer resumes exist to compare with. Every finding's peer.measured is false." },
    { type: "text", text: `Check ids a finding may resolve: ${resolveIds.join(", ")}` },
  ];
  deps.emit({ kind: "log", by: "ai", narration: "Skimming your resume for ten seconds, like a recruiter.", question: "Do the lines show results, and is the strongest work easy to find?", log: "reading the resume" });
  const answer = /** @type {any} */ (await deps.ai.judge({ stage: "resume", system: RESUME_BRIEF, parts, schema: surfaceSchema("resume", { resolveIds }) }));

  const known = { corpus: normalizeForQuote(`${text}\n${facts}`), imageIds: new Set(/** @type {string[]} */ ([])), checkIds: new Set(resolveIds) };
  const { drafts, unsupported } = draftsFromFindings("resume", answer.findings, known);
  return {
    id: "resume",
    status: "read",
    source: sourceOf(r.pages),
    summary: String(answer.summary ?? ""),
    checks: [...checksFromVerdicts("resume", answer.verdicts, known), ...codeChecks],
    findings: drafts,
    facts: {
      name: parsed.profile.name,
      headline: parsed.profile.headline,
      summary: redactContacts(parsed.profile.summary).slice(0, 600),
      links: r.links,
      experience: /** @type {{ title: string, org: string, start: string, end: string }[]} */ (parsed.experience).map((e) => ({ title: e.title, org: e.org, start: e.start, end: e.end })),
      unsupported,
    },
    corpus: [text, facts],
    reading: keepReading([{ where: "your resume", text: redactContacts(r.text) }], links?.items),
    imageIds: [],
    caveats: [...(answer.caveats ?? []).map(String), TEXT_ONLY],
  };
}
