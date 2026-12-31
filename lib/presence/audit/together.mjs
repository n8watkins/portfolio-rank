// @ts-check
// The pass across surfaces, run after the others: does everything a person
// has online tell one story? Code checks the links between the places (does
// the site link to the GitHub, the GitHub back to the site...). The model
// compares what each place says: the name, the one line, the employer and
// title, the photo, and lists every mismatch with both values side by side.
// It reads only what the earlier stages collected; nothing new is fetched.
import { candidateLines, conflictingClaims } from "./claims.mjs";
import { JUDGE_BRIEF, checksFromVerdicts, clip, criteriaLines, draftsFromFindings, measuredFactLines, normalizeForQuote, subjectLines, surfaceCheckIds } from "./common.mjs";
import { lookUpFields, lookedUpLines, realMismatches } from "./facts-check.mjs";
import { textsOf } from "./reading.mjs";
import { redactContacts, redactDeep } from "./redact.mjs";
import { TOGETHER_EXTRA, surfaceSchema } from "./schema.mjs";
import { makeCheck, shareCheck } from "./score.mjs";

/** @typedef {import("./types").SurfaceDraft} SurfaceDraft */
/** @typedef {import("./types").SurfaceId} SurfaceId */

/** What this pass is shown of the site's text. */
const SITE_TEXT_MAX = 12_000;

const host = (/** @type {unknown} */ url) => {
  try {
    return new URL(String(url)).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
};

/**
 * Every address a surface links out to, as one lowercase string.
 * @param {SurfaceDraft} d
 */
export function outboundLinks(d) {
  const f = /** @type {Record<string, any>} */ (d.facts);
  const parts =
    d.id === "site"
      ? [...(f.profiles?.github ?? []), ...(f.profiles?.linkedin ?? []), ...(f.profiles?.x ?? [])]
      : d.id === "github"
        ? // A profile README is on the profile page: its links are links from GitHub.
          [f.blog, ...(f.social ?? []), f.twitter ? `x.com/${f.twitter}` : "", ...(f.readmeLinks ?? [])]
        : d.id === "linkedin"
          ? [f.websites, f.text]
          : d.id === "resume"
            ? [...(f.links ?? [])]
            : [];
  return parts.filter(Boolean).join(" ").toLowerCase();
}

/**
 * "Each place links to the others": for every place read, does it link to
 * each of the others the person has? The places that can be linked to are
 * the site (its host), the GitHub profile and the LinkedIn profile.
 * @param {Partial<Record<SurfaceId, SurfaceDraft>>} surfaces
 */
export function crossLinksCheck(surfaces) {
  const read = /** @type {SurfaceDraft[]} */ ((/** @type {SurfaceId[]} */ (["site", "github", "linkedin", "resume"])).map((s) => surfaces[s]).filter((d) => d?.status === "read"));
  const out = new Map(read.map((d) => [d.id, outboundLinks(d)]));
  const all = [...out.values()].join(" ");
  /** @type {{ id: SurfaceId, name: string, needle: string }[]} */
  const targets = [];
  const site = surfaces.site?.status === "read" ? host(surfaces.site.facts.url) : "";
  if (site) targets.push({ id: "site", name: "your site", needle: site });
  const login = surfaces.github?.status === "read" ? String(surfaces.github.facts.login ?? "").toLowerCase() : "";
  if (login) targets.push({ id: "github", name: "GitHub", needle: `github.com/${login}` });
  const slug = surfaces.linkedin?.status === "read" ? surfaces.linkedin.facts.slug : null;
  if (slug || all.includes("linkedin.com/in/")) targets.push({ id: "linkedin", name: "LinkedIn", needle: slug ? `linkedin.com/in/${slug}` : "linkedin.com/in/" });

  const NAMES = { site: "Your site", github: "GitHub", linkedin: "LinkedIn", resume: "Your resume" };
  /** @type {string[]} */
  const has = [];
  /** @type {string[]} */
  const lacks = [];
  for (const d of read) {
    for (const t of targets) {
      if (t.id === d.id) continue;
      (String(out.get(d.id)).includes(t.needle) ? has : lacks).push(`${NAMES[/** @type {keyof typeof NAMES} */ (d.id)]} to ${t.name}`);
    }
  }
  const total = has.length + lacks.length;
  if (!total) return makeCheck("together", "cross_links", "not_checked", { note: "Fewer than two places that can link to each other were read." });
  return shareCheck("together", "cross_links", has.length / total, {
    note: `${has.length} of ${total} links between your places exist.${lacks.length ? ` Missing: ${lacks.join("; ")}.` : ""}${has.length ? ` Present: ${has.join("; ")}.` : ""}`,
  });
}

/** A surface's facts as text for the model, without the audit's own bookkeeping. */
function factsText(/** @type {SurfaceDraft} */ d) {
  return JSON.stringify(redactDeep(Object.fromEntries(Object.entries(d.facts).filter(([k]) => k !== "unsupported" && k !== "numericClaims"))), null, 1);
}

const TOGETHER_BRIEF = `${JUDGE_BRIEF}

This call: everything together. The earlier stages each read one place; you get what each of them collected, as text blocks named after the place.
Compare what the places say about the same things: the name as written, the one line saying what the person does, the current employer and title, the photo, where each sends people next.
mismatches: every fact that differs between two places, with each place and its exact value (for example what: "job title"; values: GitHub "Baker", site "Pastry chef"). A field that is empty in one place and filled in another is a mismatch too. List only what the blocks show; an empty list is a fine answer.
Before you call two places different, read the whole text of both: someone can have two jobs at once, and one place may name only one of them. GitHub's company, name and location were looked up by code in everything the other places say, and "Looked up" in the measured facts gives the result. Where it says the two agree, that is settled: it is no mismatch, and nothing you write may tell the person to change it.
For the photo, use what the photo block says about which pictures are the same picture and where each is shown. You do not see the pictures here, and you never judge whether two different pictures show the same person.
Number candidates: code lists numbers that differ between two places for what may be the same thing ("1,700+ portfolios" in a README, "2,000+ portfolios" on the site). Code cannot tell whether they count the same thing; you can, from the words around them. Each quote in a candidate is exact text code read from the place named, so you may quote it as evidence even though you were not shown that place's full text. For each candidate that really is one claim told two ways, add it to mismatches and write one finding that quotes every differing number, each as its own piece of evidence with the place as its source, and says which single number to use everywhere (the newest, or a rounded one that will not go stale), resolving site.not_stale when that is offered. A candidate marked "the same words, another number" is nearly always one claim told two ways: look at it first. Drop a candidate that counts different things, and say nothing about it.
Findings here are about consistency: one fix that makes two or more places agree. Do not repeat a finding that belongs to a single place.
Quotes come from the text blocks, named "site", "github", "linkedin", "resume" and "photo".`;

/** A candidate with more different numbers than this counts several things. */
const MAX_VALUES_ADDED = 4;

/**
 * A finding about numbers that disagree must show every number, or a reader
 * (and the second pass) sees only one side of it. When a finding quotes one
 * of a candidate's numbers, the others code read are added as evidence. Not
 * from a long list of counts that only share a noun: those are other things.
 * @param {import("./types").FindingDraft} draft
 * @param {ReturnType<typeof conflictingClaims>} candidates
 * @returns {import("./types").FindingDraft}
 */
export function withBothNumbers(draft, candidates) {
  const shown = draft.evidence.map((e) => normalizeForQuote(e.text));
  const has = (/** @type {string} */ quote) => shown.some((t) => t.includes(normalizeForQuote(quote)));
  /** @type {import("./types").Evidence[]} */
  const added = [];
  for (const c of candidates) {
    const valuesShown = new Set(c.values.filter((v) => has(v.quote)).map((v) => v.value));
    if (!valuesShown.size) continue;
    if (!c.sameWords && new Set(c.values.map((v) => v.value)).size > MAX_VALUES_ADDED) continue;
    for (const v of c.values) {
      if (valuesShown.has(v.value)) continue;
      valuesShown.add(v.value);
      added.push({ kind: "quote", source: v.source, text: v.quote, region: null, verified: true });
    }
  }
  return added.length ? { ...draft, evidence: [...draft.evidence, ...added] } : draft;
}

/**
 * The together stage.
 * @param {import("./types").AuditInput} input
 * @param {import("./types").AuditDeps & { emit: (step: Partial<import("./types").ProgressStep>) => void, state: import("./types").AuditState }} deps
 * @returns {Promise<SurfaceDraft>}
 */
export async function auditTogether(input, deps) {
  const surfaces = deps.state.surfaces;
  const read = /** @type {SurfaceDraft[]} */ ((/** @type {SurfaceId[]} */ (["site", "github", "linkedin", "resume", "photo"])).map((s) => surfaces[s]).filter((d) => d?.status === "read"));
  const source = read.map((d) => d.id).join(", ");
  deps.emit({ kind: "start", by: "code", narration: "Putting every place side by side.", log: `comparing ${source}` });
  if (read.length < 2) {
    return { id: "together", status: "failed", source, summary: "", checks: [], findings: [], facts: {}, corpus: [], imageIds: [], caveats: [], error: "Fewer than two places could be read, so there is nothing to compare." };
  }
  const codeChecks = [crossLinksCheck(surfaces)];
  deps.emit({ kind: "log", by: "code", log: codeChecks[0].note });

  const texts = textsOf(deps.state);
  // The whole site, as far as it fits: its first lines alone made a job named further down look like a mismatch.
  const siteText = texts.filter((t) => t.surface === "site" && !t.hidden).map((t) => (t.where === "your site" ? t.text : `[${t.where}]\n${t.text}`)).join("\n\n");
  const blocks = read.map((d) => ({ name: d.id, text: redactContacts(`What it is: ${d.source}\nIn short: ${d.summary}\n${factsText(d)}${d.id === "site" && siteText ? `\nIts text, top to bottom:\n${clip(siteText, SITE_TEXT_MAX)}` : ""}`) }));
  const github = surfaces.github?.status === "read" ? surfaces.github.facts : null;
  const lookedUp = github ? lookedUpLines(lookUpFields(github, texts)) : "";
  const candidates = conflictingClaims(read.flatMap((d) => /** @type {import("./claims.mjs").NumericClaim[]} */ (d.facts.numericClaims ?? [])));
  if (candidates.length) deps.emit({ kind: "log", by: "code", log: `${candidates.length} numbers differ between places: ${candidates.map((c) => c.thing).join(", ")}` });
  const facts = redactContacts(`Measured facts (check id, result, detail):\n${measuredFactLines(codeChecks)}${lookedUp ? `\n\nLooked up by code in the whole text of the other places:\n${lookedUp}` : ""}\n\nNumber candidates (code found these; confirm each before using it):\n${candidateLines(candidates) || "- none"}`);
  const resolveIds = [...surfaceCheckIds("together"), "github.same_story", "photo.same_image", "site.not_stale"].filter((id) => id.startsWith("together.") || read.some((d) => id.startsWith(`${d.id}.`)));
  /** @type {import("./types").JudgeRequest["parts"]} */
  const parts = [
    { type: "text", text: subjectLines(input.subject) },
    { type: "text", text: `Criteria to judge:\n${criteriaLines("together")}` },
    { type: "text", text: facts },
    ...blocks.map((b) => /** @type {const} */ ({ type: "text", text: `Text block "${b.name}":\n${b.text}` })),
    { type: "text", text: "Peers: consistency across places was not measured for peers. Every finding's peer.measured is false unless a block above carries a peer measurement." },
    { type: "text", text: `Check ids a finding may resolve: ${resolveIds.join(", ")}` },
  ];
  deps.emit({ kind: "log", by: "ai", narration: "Checking that every place tells the same story.", question: "Would someone who found two of these know they are the same person, doing the same thing?", log: `comparing what ${read.length} places say` });
  const answer = /** @type {any} */ (await deps.ai.judge({ stage: "together", system: TOGETHER_BRIEF, parts, schema: surfaceSchema("together", { resolveIds, extra: TOGETHER_EXTRA }) }));

  const known = { corpus: normalizeForQuote(`${blocks.map((b) => b.text).join("\n")}\n${facts}`), imageIds: new Set(/** @type {string[]} */ ([])), checkIds: new Set(resolveIds) };
  const { drafts: judged, unsupported } = draftsFromFindings("together", answer.findings, known);
  const drafts = judged.map((d) => withBothNumbers(d, candidates));
  /** @type {{ what: string, values: { where: string, value: string }[] }[]} */
  const said = (answer.mismatches ?? []).map((/** @type {any} */ m) => ({ what: String(m.what), values: (m.values ?? []).map((/** @type {any} */ v) => ({ where: String(v.where), value: String(v.value) })) }));
  const { real: mismatches, settled } = realMismatches(said, texts);
  for (const s of settled) deps.emit({ kind: "log", by: "code", log: `${s.what}: no mismatch, "${s.found.value}" is in ${s.found.where} too` });
  for (const m of mismatches.slice(0, 4)) deps.emit({ kind: "log", by: "ai", log: `${m.what}: ${m.values.map((/** @type {any} */ v) => `${v.where} "${v.value}"`).join(" vs ")}` });
  return {
    id: "together",
    status: "read",
    source,
    summary: String(answer.summary ?? ""),
    checks: [...checksFromVerdicts("together", answer.verdicts, known), ...codeChecks],
    findings: drafts,
    facts: { mismatches, numberCandidates: candidates, unsupported },
    corpus: [...blocks.map((b) => b.text), facts],
    imageIds: [],
    caveats: (answer.caveats ?? []).map(String),
  };
}
