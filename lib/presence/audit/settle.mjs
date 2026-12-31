// @ts-check
// What code knows about a finding once every place has been read, used twice:
// as lines the second pass reads beside the finding (codeLines), and again on
// what the second pass leaves, because a model can still miss a line
// (settleFindings):
//
//   - something it calls missing or different that was found (facts-check.mjs)
//   - whether the links it names load (links.mjs)
//   - what is known of the repositories it says to pin: no README, dead links
//   - whether it polishes a repository another finding says to unpin
//
// Pure: everything it needs is in the state, so the result can be worked out
// again without asking anybody anything.
import { checkStatements, lookUpFields, sentencesOf, withoutFalseClaims } from "./facts-check.mjs";
import { linkState, namedLinks, withLinkFacts } from "./links.mjs";
import { findWords, linkKey, linksOf, textsOf } from "./reading.mjs";

/** @typedef {import("./types").FindingDraft} FindingDraft */
/** @typedef {import("./types").AuditState} AuditState */
/** @typedef {import("./types").AuditResult["critic"]["removed"][number]} Removed */
/** @typedef {{ name: string, pinned: boolean, readme: string, deadLinks: string[] }} RepoFacts */

/** Names that are also ordinary words: "your portfolio" is not the repository called portfolio. */
const ORDINARY = /^(?:my-?)?(?:portfolio|site|website|web|home|blog|app|api|demo|tests?|notes|resume|cv|docs|projects?|tools?|bot|game|dashboard|shop|store|chat|profile)$/i;

/** Is this repository named in the text: as it is written, or with spaces for its dashes? */
export function namesRepo(/** @type {string} */ text, /** @type {string} */ name) {
  if (ORDINARY.test(name)) return new RegExp(`(?:\\bREADME of |\\b(?:un)?pin |[/\`"'“])${name}(?![\\w-])|(?<![\\w-])${name}(?:'s)? (?:repo|README)`, "i").test(text);
  const spoken = name.replace(/[-_.]+/g, " ").trim();
  return Boolean(findWords(text, name.replace(/[-_.]+$/, "")) || (spoken.includes(" ") && findWords(text, spoken)));
}

const names = (/** @type {string} */ text, /** @type {RepoFacts[]} */ repos) => repos.filter((r) => namesRepo(text, r.name)).map((r) => r.name);

/**
 * The repositories a finding says to pin, and the ones it says to unpin.
 * @param {Pick<FindingDraft, "fix" | "copyText">} f
 * @param {RepoFacts[]} repos
 */
export function pinPlan(f, repos) {
  /** @type {Set<string>} */
  const pin = new Set();
  /** @type {Set<string>} */
  const unpin = new Set();
  for (const s of sentencesOf(f.fix)) {
    // Read part by part: "Unpin A and B, then pin C in place of D."
    for (const part of s.split(/(?=\b(?:un)?pin\b|\bin place of\b|\binstead of\b|\bkeep\b|\bswap\b)|(?:,\s*)?(?=\bthen\b)/i)) {
      const found = names(part, repos);
      if (/^unpin\b/i.test(part) || (/^(?:in place of|instead of)\b/i.test(part) && /\bpin\b/i.test(s))) found.forEach((n) => unpin.add(n));
      else if (/^pin\b/i.test(part)) found.forEach((n) => pin.add(n));
    }
  }
  const order = /(?:^|\n)[^\n]{0,20}\bpin(?:s|ned)?(?: order| these| list)\b[^\n]*\n([\s\S]*?)(?:\n\s*\n|$)/i.exec(f.copyText ?? "");
  if (order) names(order[1], repos).forEach((n) => pin.add(n));
  for (const n of unpin) pin.delete(n);
  return { pin: [...pin], unpin: [...unpin] };
}

/** What has to be repaired before a repository is worth a pin, as sentences for the fix; "" when nothing is known to be wrong. */
function beforePinning(/** @type {RepoFacts} */ r) {
  if (r.readme === "none") return `${r.name} has no README yet, so write a short one first: what it is, what it looks like and how to run it.`;
  if (r.deadLinks.length) return `Before you pin ${r.name}, repair ${r.deadLinks.length === 1 ? "the link that does" : "the links that do"} not load there: ${r.deadLinks.slice(0, 3).join(", ")}.`;
  return "";
}

/** The checks that are about how one repository is presented. */
const POLISH = new Set(["github.readmes", "github.pin_metadata"]);

/** The repositories a finding is about: in its words, or as the source of a quote. */
const aboutRepos = (/** @type {FindingDraft} */ f, /** @type {RepoFacts[]} */ repos) => names([f.title, f.fix, f.copyText ?? "", ...f.evidence.map((e) => e.source)].join("\n"), repos);

/**
 * What a finding still says once some repositories are on their way out of
 * the pins: null when it was about those alone.
 * @param {FindingDraft} f
 * @param {string[]} unpinned
 * @param {RepoFacts[]} repos
 * @returns {FindingDraft | null}
 */
export function withoutUnpinned(f, unpinned, repos) {
  if (f.surface !== "github" || !f.resolves.length || !f.resolves.every((id) => POLISH.has(id))) return f;
  const about = aboutRepos(f, repos);
  const only = (/** @type {string} */ text) => {
    const here = names(text, repos);
    return here.length > 0 && here.every((n) => unpinned.includes(n));
  };
  if (!about.some((n) => unpinned.includes(n))) return f;
  if (about.every((n) => unpinned.includes(n))) return null;
  const fix = sentencesOf(f.fix).filter((s) => !only(s)).join(" ");
  // Text to paste comes in paragraphs or lines that start with the repository they are for.
  const startsWithOne = (/** @type {string} */ text) => only(text.split("\n")[0]);
  const paragraphs = (f.copyText ?? "").split(/\n\s*\n/);
  const copyText = paragraphs.filter((p) => !(p.includes("\n") && startsWithOne(p) && !p.split("\n").slice(1).some((l) => names(l.split(":")[0], repos).length))).map((p) => p.split("\n").filter((l) => !(/^[^\s:]+[^:\n]{0,20}:/.test(l) && only(l.split(":")[0]))).join("\n")).filter((p) => p.trim()).join("\n\n");
  return { ...f, fix: fix || f.fix, copyText: copyText || null };
}

/** Everything code knows that a finding may be held against. */
export function knownOf(/** @type {AuditState} */ state) {
  const texts = textsOf(state);
  const github = state.surfaces.github?.status === "read" ? state.surfaces.github.facts : null;
  const tried = linksOf(state);
  for (const l of state.critic?.links ?? []) if (!tried.has(linkKey(l.url))) tried.set(linkKey(l.url), l);
  return { texts, fields: github ? lookUpFields(github, texts) : [], tried, repos: /** @type {RepoFacts[]} */ (github?.repos ?? []) };
}

/**
 * What code found out about each finding, as lines for the second pass.
 * @param {FindingDraft[]} drafts
 * @param {ReturnType<typeof knownOf>} known
 * @returns {Map<string, string[]>}
 */
export function codeLines(drafts, known) {
  const { texts, fields, tried, repos } = known;
  const plans = new Map(drafts.map((f) => [f.id, pinPlan(f, repos)]));
  /** @type {Map<string, string[]>} */
  const out = new Map();
  for (const f of drafts) {
    const lines = checkStatements(f, { texts, fields });
    for (const url of namedLinks(f)) {
      const l = tried.get(linkKey(url));
      if (l) lines.push(`${url} ${linkState(l)}.`);
    }
    for (const name of plans.get(f.id)?.pin ?? []) {
      const r = repos.find((x) => x.name === name);
      const first = r ? beforePinning(r) : "";
      if (first) lines.push(first);
      else if (r?.readme === "not read") lines.push(`The README of ${name} could not be read, so do not promise anything about it.`);
    }
    for (const [id, plan] of plans) {
      if (id === f.id || !plan.unpin.length || withoutUnpinned(f, plan.unpin, repos) === f) continue;
      const both = aboutRepos(f, repos).filter((n) => plan.unpin.includes(n));
      lines.push(`${id} tells them to unpin ${both.join(", ")}. If you keep ${id}, take the work on ${both.length === 1 ? "that repository" : "those repositories"} out of this finding, or remove it as a duplicate when nothing else is left.`);
    }
    if (lines.length) out.set(f.id, [...new Set(lines)]);
  }
  return out;
}

/**
 * The findings the second pass kept, held against what code knows once more.
 * @param {FindingDraft[]} kept in code's order or any other
 * @param {ReturnType<typeof knownOf>} known
 * @returns {{ kept: FindingDraft[], removed: Removed[] }}
 */
export function settleFindings(kept, known) {
  const { texts, fields, tried, repos } = known;
  /** @type {Removed[]} */
  const removed = [];
  /** @type {FindingDraft[]} */
  let list = [];
  for (const f of kept) {
    const said = withoutFalseClaims(f, { texts, fields });
    if ("dropped" in said) removed.push({ title: f.title, surface: f.surface, reason: "wrong", note: said.dropped });
    else list.push(withLinkFacts(said.finding, tried));
  }
  const unpinned = list.map((f) => ({ f, unpin: pinPlan(f, repos).unpin })).filter((p) => p.unpin.length);
  list = list.flatMap((f) => {
    let now = f;
    for (const by of unpinned) {
      if (by.f === f) continue;
      const left = withoutUnpinned(now, by.unpin, repos);
      if (!left) {
        removed.push({ title: f.title, surface: f.surface, reason: "duplicate", note: `It improves a repository that "${by.f.title}" says to unpin.` });
        return [];
      }
      now = left;
    }
    return [now];
  });
  list = list.map((f) => {
    const first = pinPlan(f, repos).pin.flatMap((name) => {
      const r = repos.find((x) => x.name === name);
      const say = r ? beforePinning(r) : "";
      const saidAlready = sentencesOf(f.fix).some((s) => namesRepo(s, name) && /\b(?:no|without a|missing|write a|add a|dead|broken|not load|repair)\b/i.test(s) && (r?.readme !== "none" || /readme/i.test(s)));
      return say && !saidAlready ? [say] : [];
    });
    return first.length ? { ...f, fix: `${f.fix.trim()} ${first.join(" ")}` } : f;
  });
  // What a finding absorbed was for the second pass to read: it is no part of the result.
  for (const f of (list = list.map((f) => ({ ...f })))) delete f.absorbed;
  return { kept: list, removed };
}
