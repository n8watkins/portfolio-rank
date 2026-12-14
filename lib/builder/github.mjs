// GitHub import for the portfolio builder (docs/BUILDER.md): a public
// username in, the owner's public repositories out, for the owner to pick
// from. Nothing is added to a draft until the owner chooses repositories,
// and nothing is published because it is public on GitHub.
//
//   listRepos(username)            one request: the candidates to choose from
//   importRepos(username, names)   two requests per chosen repository
//                                  (languages and README), at most MAX_CHOSEN
//   mergeGithubProjects(draft, projects)
//                                  adds them to a draft; where the draft
//                                  already has the project with different
//                                  words or links, both versions become a
//                                  conflict for the owner to settle
//
// Public API only, no sign-in: GitHub allows 60 unauthenticated requests an
// hour per address, which covers a few imports; the server can pass a token
// later. The README summary is code's: the first real paragraph, with
// markup, badges and code removed. No model is involved.
import { cleanText, cleanUrl, validateContent } from "./schema.mjs";

export const GITHUB_API = "https://api.github.com";
export const MAX_CHOSEN = 12;
const USERNAME_RE = /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i;
const REPO_RE = /^[\w.-]{1,100}$/;

export class GithubImportError extends Error {
  /** code: "invalid-username" | "not-found" | "rate-limited" | "unavailable" */
  constructor(code, message) {
    super(message);
    this.name = "GithubImportError";
    this.code = code;
  }
}

/** A username as typed (with or without @, or a profile link) to the bare name, or null. */
export function parseUsername(input) {
  let t = String(input ?? "").trim();
  const m = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/?#\s]+)\/?$/i.exec(t);
  if (m) t = m[1];
  t = t.replace(/^@/, "");
  return USERNAME_RE.test(t) ? t : null;
}

function headersFor(token, accept = "application/vnd.github+json") {
  const h = { Accept: accept, "User-Agent": "PortfolioRank-builder", "X-GitHub-Api-Version": "2022-11-28" };
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

async function get(path, { fetchImpl = fetch, token, accept, allow404 = false } = {}) {
  let res;
  try {
    res = await fetchImpl(`${GITHUB_API}${path}`, { headers: headersFor(token, accept), signal: AbortSignal.timeout(10000) });
  } catch {
    throw new GithubImportError("unavailable", "GitHub did not answer. Try again in a minute, or add projects by hand.");
  }
  if (res.status === 404) {
    if (allow404) return null;
    throw new GithubImportError("not-found", "No public GitHub account has that username.");
  }
  if (res.status === 403 || res.status === 429) {
    const remaining = res.headers?.get?.("x-ratelimit-remaining");
    if (res.status === 429 || remaining === "0")
      throw new GithubImportError("rate-limited", "GitHub is limiting how often we can ask right now. Try again in a few minutes, or add projects by hand.");
  }
  if (!res.ok) throw new GithubImportError("unavailable", "GitHub did not answer. Try again in a minute, or add projects by hand.");
  return accept?.includes("raw") ? res.text() : res.json();
}

/**
 * The account's public repositories, best first: its own (not forks or
 * archived) by stars, then by last push. Each candidate is what the picker
 * shows; none of it is in a draft yet.
 */
export async function listRepos(input, { fetchImpl, token } = {}) {
  const username = parseUsername(input);
  if (!username) throw new GithubImportError("invalid-username", "That is not a GitHub username. It looks like octocat, without spaces.");
  const data = await get(`/users/${username}/repos?per_page=100&sort=pushed&type=owner`, { fetchImpl, token });
  if (!Array.isArray(data)) throw new GithubImportError("unavailable", "GitHub sent an answer we could not read. Try again in a minute.");
  return data
    .filter((r) => r && typeof r.name === "string" && REPO_RE.test(r.name) && !r.private)
    .map((r) => ({
      name: r.name,
      fullName: `${username}/${r.name}`,
      description: cleanText(r.description, 300),
      language: cleanText(r.language, 40),
      stars: Number.isInteger(r.stargazers_count) ? r.stargazers_count : 0,
      homepage: cleanUrl(r.homepage),
      htmlUrl: cleanUrl(r.html_url) || `https://github.com/${username}/${r.name}`,
      fork: Boolean(r.fork),
      archived: Boolean(r.archived),
      pushedAt: typeof r.pushed_at === "string" ? r.pushed_at : "",
    }))
    .sort((a, b) => Number(a.fork || a.archived) - Number(b.fork || b.archived) || b.stars - a.stars || b.pushedAt.localeCompare(a.pushedAt));
}

/**
 * The first real paragraph of a README as plain text, at most `max`
 * characters cut at a sentence or word: headings, badges, images, HTML,
 * code, tables and lists are skipped, and link markup keeps its words.
 */
export function readmeSummary(markdown, max = 280) {
  let t = String(markdown ?? "").replace(/\r\n?/g, "\n");
  t = t.replace(/```[\s\S]*?```/g, "\n").replace(/~~~[\s\S]*?~~~/g, "\n");
  t = t.replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]+>/g, " ");
  const paras = t.split(/\n\s*\n/);
  for (const raw of paras) {
    const lines = raw.split("\n").filter((l) => {
      const s = l.trim();
      return s && !/^(#|=+$|-+$|\||>|[-*+] |\d+\. |!\[|\[!\[)/.test(s);
    });
    let p = lines.join(" ");
    p = p
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]*)\]\[[^\]]*\]/g, "$1")
      .replace(/`([^`]*)`/g, "$1")
      .replace(/(\*\*|__)(.*?)\1/g, "$2")
      .replace(/(^|\W)[*_](\S[^*_]*)[*_](?=\W|$)/g, "$1$2")
      .replace(/&(nbsp|amp|lt|gt|quot);/g, (_, e) => ({ nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"' })[e])
      .replace(/\s+/g, " ")
      .trim();
    if (p.length < 30 || !/[a-z]{3}/.test(p)) continue;
    if (p.length <= max) return p;
    const cut = p.slice(0, max);
    const sentence = cut.lastIndexOf(". ");
    if (sentence > max * 0.5) return cut.slice(0, sentence + 1);
    return `${cut.slice(0, cut.lastIndexOf(" ")).replace(/[,;:]$/, "")}…`;
  }
  return "";
}

/**
 * The chosen repositories as draft projects. `names` are repository names
 * from listRepos(); unknown ones are skipped, at most MAX_CHOSEN are read.
 * A repository's description is its summary; without one, its README's.
 */
export async function importRepos(input, names, { fetchImpl, token, candidates } = {}) {
  const username = parseUsername(input);
  if (!username) throw new GithubImportError("invalid-username", "That is not a GitHub username.");
  const list = candidates ?? (await listRepos(username, { fetchImpl, token }));
  const wanted = [...new Set((names ?? []).filter((n) => typeof n === "string" && REPO_RE.test(n)))].slice(0, MAX_CHOSEN);
  const projects = [];
  for (const name of wanted) {
    const repo = list.find((r) => r.name.toLowerCase() === name.toLowerCase());
    if (!repo) continue;
    const langs = await get(`/repos/${username}/${repo.name}/languages`, { fetchImpl, token, allow404: true });
    const readme = await get(`/repos/${username}/${repo.name}/readme`, { fetchImpl, token, accept: "application/vnd.github.raw+json", allow404: true });
    const byBytes = langs && typeof langs === "object" ? Object.entries(langs).filter(([, bytes]) => Number(bytes) > 0).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([l]) => cleanText(l, 40)) : [];
    const tags = byBytes.length ? byBytes : repo.language ? [repo.language] : [];
    projects.push({
      id: `gh-${repo.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`.slice(0, 40),
      title: repo.name,
      summary: repo.description || readmeSummary(readme ?? ""),
      url: repo.homepage,
      repoUrl: repo.htmlUrl,
      tags,
      highlights: [],
      stars: repo.stars,
      visible: true,
      source: { kind: "github", ref: repo.fullName },
    });
  }
  return projects;
}

const sameName = (a, b) => a.toLowerCase().replace(/[^a-z0-9]+/g, "") === b.toLowerCase().replace(/[^a-z0-9]+/g, "");
const sameLink = (a, b) => Boolean(a && b) && a.replace(/\/$/, "").toLowerCase() === b.replace(/\/$/, "").toLowerCase();

/**
 * Adds GitHub projects to a draft. A project the draft already has (same
 * repository link or same name) is filled in where the draft is empty; where
 * both have a different summary or live link, the draft keeps its own and
 * both go into `conflicts` for the owner to choose. Returns the new draft.
 */
export function mergeGithubProjects(draft, projects) {
  const base = validateContent(draft).value;
  const out = base.projects.map((p) => ({ ...p }));
  const conflicts = [...base.conflicts];
  for (const gh of projects ?? []) {
    const hit = out.find((p) => sameLink(p.repoUrl, gh.repoUrl) || sameName(p.title, gh.title));
    if (!hit) {
      out.push({ ...gh, id: out.some((p) => p.id === gh.id) ? `${gh.id}-2` : gh.id });
      continue;
    }
    for (const key of ["summary", "url"]) {
      if (!gh[key]) continue;
      if (!hit[key]) hit[key] = gh[key];
      else if (hit[key] !== gh[key] && !(key === "url" && sameLink(hit[key], gh[key]))) {
        const path = `projects[${hit.id}].${key}`;
        if (!conflicts.some((c) => c.path === path))
          conflicts.push({ path, options: [{ source: hit.source?.kind ?? "manual", value: hit[key] }, { source: "github", value: gh[key] }], resolved: null });
      }
    }
    if (!hit.repoUrl) hit.repoUrl = gh.repoUrl;
    if (!hit.tags?.length) hit.tags = gh.tags;
    if (gh.stars !== undefined) hit.stars = gh.stars;
  }
  return validateContent({ ...base, projects: out, conflicts }).value;
}
