// @ts-check
// The LinkedIn stage, only from what the person hands over: the files of
// LinkedIn's own "Get a copy of your data" export (Profile.csv,
// Positions.csv, Skills.csv, Education.csv), the text of "Save to PDF", or
// pasted text, and optionally screenshots of the profile. Nothing is fetched
// from linkedin.com and there is no LinkedIn API here: both are closed to
// this use, and scraping would break their terms.
//
// From the export only the fields the audit needs are read. The birth date,
// address and postcode that Profile.csv also holds never leave this file.
import { JUDGE_BRIEF, checksFromVerdicts, clip, criteriaLines, draftsFromFindings, measuredFactLines, normalizeForQuote, subjectLines, surfaceCheckIds } from "./common.mjs";
import { usableImages } from "./image.mjs";
import { keepReading } from "./reading.mjs";
import { redactContacts } from "./redact.mjs";
import { surfaceSchema } from "./schema.mjs";
import { makeCheck, shareCheck } from "./score.mjs";

/** @typedef {import("./types").Check} Check */
/** @typedef {{ company: string, title: string, description: string, start: string, end: string }} Position */

const TEXT_MAX = 12_000;
const MAX_SCREENSHOTS = 4;

/**
 * A CSV file as rows keyed by its header line (RFC 4180: quoted fields,
 * doubled quotes, line breaks inside quotes). Lines before the header that
 * LinkedIn adds as notes are skipped by giving `headerHas`.
 * @param {string} text
 * @param {string} [headerHas] a column name the header line must contain
 * @returns {Record<string, string>[]}
 */
export function parseCsv(text, headerHas) {
  /** @type {string[][]} */
  const rows = [];
  let row = [""];
  let quoted = false;
  const s = String(text ?? "").replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') {
        row[row.length - 1] += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else row[row.length - 1] += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") row.push("");
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && s[i + 1] === "\n") i++;
      rows.push(row);
      row = [""];
    } else row[row.length - 1] += ch;
  }
  if (row.length > 1 || row[0]) rows.push(row);
  const at = headerHas ? rows.findIndex((r) => r.some((c) => c.trim() === headerHas)) : 0;
  if (at < 0 || !rows[at]) return [];
  const header = rows[at].map((h) => h.trim());
  return rows
    .slice(at + 1)
    .filter((r) => r.some((c) => c.trim()))
    .map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i] ?? "").trim()])));
}

/**
 * What the audit reads from the export: headline, about, positions, skills
 * and schools. Nothing else.
 * @param {NonNullable<import("./types").LinkedInInput["export"]>} files
 */
export function readExport(files) {
  const profile = parseCsv(files.profile ?? "", "Headline")[0] ?? {};
  /** @type {Position[]} */
  const positions = parseCsv(files.positions ?? "", "Company Name").map((p) => ({
    company: p["Company Name"] ?? "",
    title: p.Title ?? "",
    description: p.Description ?? "",
    start: p["Started On"] ?? "",
    end: p["Finished On"] ?? "",
  }));
  return {
    name: [profile["First Name"], profile["Last Name"]].filter(Boolean).join(" "),
    headline: profile.Headline ?? "",
    about: profile.Summary ?? "",
    industry: profile.Industry ?? "",
    websites: profile.Websites ?? "",
    positions,
    skills: parseCsv(files.skills ?? "", "Name").map((r) => r.Name).filter(Boolean),
    education: parseCsv(files.education ?? "", "School Name").map((e) => ({ school: e["School Name"] ?? "", degree: e["Degree Name"] ?? "", start: e["Start Date"] ?? "", end: e["End Date"] ?? "" })),
  };
}

/** The profile's address as given, or as it is written in the text ("linkedin.com/in/..."). */
export function profileSlug(/** @type {import("./types").LinkedInInput} */ li) {
  const m = /linkedin\.com\/in\/([^/?#\s)]+)/i.exec(`${li.profileUrl ?? ""}\n${li.text ?? ""}`);
  return m ? decodeURIComponent(m[1]).toLowerCase() : null;
}

/**
 * LinkedIn's default address ends in a generated id ("jane-doe-1a2b3c4d"); a
 * custom one is what the person typed. The last part counts as generated
 * when it is 6 or more letters and digits with at least two digits.
 */
export function customUrlCheck(/** @type {string | null} */ slug) {
  if (!slug) return makeCheck("linkedin", "custom_url", "not_checked", { note: "Your profile's address was not in what you gave us." });
  const tail = slug.split("-").pop() ?? "";
  const generated = slug.includes("-") && /^[0-9a-z]{6,}$/.test(tail) && (tail.match(/\d/g) ?? []).length >= 2;
  return makeCheck("linkedin", "custom_url", generated ? "fail" : "pass", {
    note: generated ? `linkedin.com/in/${slug} still ends in the id LinkedIn generated.` : `linkedin.com/in/${slug} is a custom address.`,
  });
}

const key = (/** @type {string} */ s) => String(s ?? "").toLowerCase().replace(/\b(inc|llc|ltd|gmbh|corp|corporation|co|company|technologies|the)\b\.?/g, " ").replace(/[^a-z0-9]+/g, " ").trim();
const year = (/** @type {string} */ d) => (/^present$/i.test(d) || !d ? "now" : (/\d{4}/.exec(d)?.[0] ?? ""));

/**
 * Do the jobs on LinkedIn and on the resume agree? Only employers that
 * appear on both are compared (a resume often leaves older jobs out, and
 * that is not a mismatch): same title, same start year, same end year.
 * @param {Position[]} positions from the export
 * @param {{ title: string, org: string, start: string, end: string }[] | null} resume the resume stage's experience
 */
export function matchesResumeCheck(positions, resume) {
  if (!positions.length) return makeCheck("linkedin", "matches_resume", "not_checked", { note: "Dates and titles are compared from the export's Positions.csv, which was not given." });
  if (!resume?.length) return makeCheck("linkedin", "matches_resume", "not_checked", { note: "There is no resume in this audit to compare with, or no jobs could be read from it." });
  /** @type {string[]} */
  const differ = [];
  let pairs = 0;
  for (const p of positions) {
    const k = key(p.company);
    if (!k) continue;
    const r = resume.find((e) => key(e.org) && (key(e.org).includes(k) || k.includes(key(e.org))) && year(e.start) === year(p.start)) ?? resume.find((e) => key(e.org) && (key(e.org).includes(k) || k.includes(key(e.org))));
    if (!r) continue;
    pairs++;
    const diffs = [];
    if (key(p.title) !== key(r.title)) diffs.push(`title "${p.title}" on LinkedIn, "${r.title}" on the resume`);
    if (year(p.start) !== year(r.start)) diffs.push(`started ${p.start || "?"} on LinkedIn, ${r.start || "?"} on the resume`);
    if (year(p.end) !== year(r.end)) diffs.push(`ended ${p.end || "present"} on LinkedIn, ${r.end || "present"} on the resume`);
    if (diffs.length) differ.push(`${p.company}: ${diffs.join("; ")}`);
  }
  if (!pairs) return makeCheck("linkedin", "matches_resume", "not_checked", { note: "No employer appears on both LinkedIn and the resume under the same name, so nothing could be compared." });
  return shareCheck("linkedin", "matches_resume", (pairs - differ.length) / pairs, {
    note: differ.length ? `${differ.length} of ${pairs} jobs on both differ. ${differ.join(". ")}.` : `${pairs} jobs appear on both, with the same titles and years.`,
  });
}

const LINKEDIN_BRIEF = `${JUDGE_BRIEF}

This call: the person's LinkedIn profile, from what they exported or pasted, never from linkedin.com.
You only have what is in the text block and any screenshots. A section that is not there may simply not have been exported: answer "unsure" for it and say what to hand over, never "fail".
The banner and the Featured section can only be judged from a screenshot.
Quotes come from the text block "linkedin profile".`;

/**
 * The LinkedIn stage.
 * @param {import("./types").AuditInput} input
 * @param {import("./types").AuditDeps & { emit: (step: Partial<import("./types").ProgressStep>) => void, state: import("./types").AuditState }} deps
 * @returns {Promise<import("./types").SurfaceDraft>}
 */
export async function auditLinkedin(input, deps) {
  const li = /** @type {NonNullable<typeof input.linkedin>} */ (input.linkedin);
  deps.emit({ kind: "start", by: "code", narration: "Reading the LinkedIn profile you exported.", log: "reading the LinkedIn export" });
  const ex = readExport(li.export ?? {});
  const slug = profileSlug(li);
  const resume = deps.state.surfaces.resume?.status === "read" ? /** @type {any} */ (deps.state.surfaces.resume.facts.experience) : null;
  const codeChecks = [customUrlCheck(slug), matchesResumeCheck(ex.positions, resume)];
  const shots = usableImages((li.screenshots ?? []).slice(0, MAX_SCREENSHOTS));
  deps.emit({ kind: "log", by: "code", log: `headline ${ex.headline ? JSON.stringify(ex.headline.slice(0, 60)) : "not in the export"}. ${ex.positions.length} positions, ${ex.skills.length} skills` });

  const profile = [
    slug ? `Address: linkedin.com/in/${slug}` : "",
    ex.name ? `Name: ${ex.name}` : "",
    ex.headline ? `Headline: ${ex.headline}` : "",
    ex.industry ? `Industry: ${ex.industry}` : "",
    ex.websites ? `Websites: ${ex.websites}` : "",
    ex.about ? `About:\n${ex.about}` : "",
    ex.positions.length ? `Experience:\n${ex.positions.map((p) => `- ${p.title} at ${p.company} (${p.start || "?"} to ${p.end || "present"})${p.description ? `\n  ${p.description.replace(/\n/g, "\n  ")}` : ""}`).join("\n")}` : "",
    ex.education.length ? `Education:\n${ex.education.map((e) => `- ${e.degree ? `${e.degree}, ` : ""}${e.school} (${e.start || "?"} to ${e.end || "?"})`).join("\n")}` : "",
    ex.skills.length ? `Skills: ${ex.skills.join(", ")}` : "",
    li.text ? `Profile text as saved or pasted:\n${li.text}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  if (!profile.trim() && !shots.images.length) {
    return { id: "linkedin", status: "failed", source: "LinkedIn export", summary: "", checks: [], findings: [], facts: {}, corpus: [], imageIds: [], caveats: shots.skipped, error: "Nothing could be read from the LinkedIn files given." };
  }
  // Contact details come out before the text is cut, so the cut cannot leave half an address (redact.mjs).
  const text = clip(redactContacts(profile), TEXT_MAX);
  const facts = redactContacts(`Measured facts (check id, result, detail):\n${measuredFactLines(codeChecks)}`);
  const resolveIds = surfaceCheckIds("linkedin");
  /** @type {import("./types").JudgeRequest["parts"]} */
  const parts = [
    { type: "text", text: subjectLines(input.subject) },
    { type: "text", text: `Criteria to judge:\n${criteriaLines("linkedin")}` },
    { type: "text", text: facts },
    { type: "text", text: `Text block "linkedin profile":\n${text || "(no text was given, only screenshots)"}` },
    ...shots.images.map((image) => /** @type {const} */ ({ type: "image", image })),
    { type: "text", text: shots.images.length ? "" : "No screenshots were given, so the banner and Featured cannot be seen." },
    { type: "text", text: "Peers: no peer LinkedIn profiles exist to compare with. Every finding's peer.measured is false." },
    { type: "text", text: `Check ids a finding may resolve: ${resolveIds.join(", ")}` },
  ];
  deps.emit({ kind: "log", by: "ai", narration: "Reading your headline and About the way a recruiter searching LinkedIn would.", question: "Does the headline say what you do and for whom?", log: "reading the LinkedIn profile", ...(shots.images[0] ? { shot: shots.images[0].id } : {}) });
  const answer = /** @type {any} */ (await deps.ai.judge({ stage: "linkedin", system: LINKEDIN_BRIEF, parts: parts.filter((p) => p.type !== "text" || p.text), schema: surfaceSchema("linkedin", { resolveIds }) }));

  const imageIds = new Set(shots.images.map((i) => i.id));
  const known = { corpus: normalizeForQuote(`${text}\n${facts}`), imageIds, checkIds: new Set(resolveIds) };
  const { drafts, unsupported } = draftsFromFindings("linkedin", answer.findings, known);
  return {
    id: "linkedin",
    status: "read",
    source: slug ? `linkedin.com/in/${slug}` : "LinkedIn export",
    summary: String(answer.summary ?? ""),
    checks: [...checksFromVerdicts("linkedin", answer.verdicts, known), ...codeChecks],
    findings: drafts,
    facts: { slug, name: ex.name, headline: ex.headline, about: redactContacts(ex.about).slice(0, 600), websites: ex.websites, positions: ex.positions.map((p) => ({ title: p.title, company: p.company, start: p.start, end: p.end })), text: redactContacts(li.text ?? "").slice(0, 1500), unsupported },
    corpus: [text, facts],
    reading: keepReading([{ where: "your LinkedIn", text: redactContacts(profile) }]),
    imageIds: [...imageIds],
    caveats: [...(answer.caveats ?? []).map(String), ...shots.skipped],
  };
}
