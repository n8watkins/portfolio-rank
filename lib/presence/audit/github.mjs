// @ts-check
// The GitHub stage. Code reads the public profile through GitHub's API: the
// bio, the profile README, the pinned repositories with their descriptions,
// topics and demo links, each pin's README, the repositories a finding could
// recommend instead of one (candidateRepos), which of all their links load,
// and how recently anything was pushed. Then the model reads the READMEs, the
// profile and the person's site for the three criteria that need judgment.
//
// Pins: GitHub's REST API does not list them. With a token the GraphQL API
// does; without one they are read from the public profile page, whose pinned
// list is plain HTML. An account with nothing pinned is judged on its most
// starred repositories, and the checklist says so.
//
// Unauthenticated, GitHub allows 60 API requests an hour per address; one
// audit makes 16 to 20, plus three per peer.
import { visibleText } from "../../../pipeline/gate.mjs";
import { numericClaims } from "./claims.mjs";
import { parseUsername } from "../../builder/github.mjs";
import { JUDGE_BRIEF, checksFromVerdicts, clip, criteriaLines, draftsFromFindings, measuredFactLines, normalizeForQuote, subjectLines, surfaceCheckIds } from "./common.mjs";
import { lookUpFields, lookedUpLines } from "./facts-check.mjs";
import { usableImages } from "./image.mjs";
import { BADGE, README_LINKS, checkAllLinks, linkState, linkVerdict, linksInMarkdown, readCapped, worthTrying } from "./links.mjs";
import { findWords, keepReading, linkKey, linksOf, textsOf } from "./reading.mjs";
import { redactContacts } from "./redact.mjs";
import { surfaceSchema } from "./schema.mjs";
import { makeCheck, shareCheck } from "./score.mjs";

/** @typedef {import("./types").Check} Check */
/** @typedef {import("./types").TriedLink} TriedLink */

export const GITHUB_API = "https://api.github.com";
export const MAX_PINS = 6;
/** Repositories that are not pinned but read all the same, since a finding may say to pin one. */
export const MAX_CANDIDATES = 6;
/** Repositories a finding names that nobody had read: read after the answer. */
export const MAX_NAMED_REPOS = 4;
const README_MAX = 6000;
const CANDIDATE_README_MAX = 2000;
/** What this stage is shown of the person's site, to compare the two. */
const SITE_TEXT_MAX = 12_000;
/** Under this a page that was read without a browser says nothing. */
const SITE_MIN_TEXT = 200;
const API_TIMEOUT_MS = 12_000;
/** Pushed within this many days is "recent"; within STALE_DAYS, "some". */
export const RECENT_DAYS = 30;
export const STALE_DAYS = 180;

export class GithubAuditError extends Error {
  /** @param {"invalid-login" | "not-found" | "rate-limited" | "unavailable"} code @param {string} message */
  constructor(code, message) {
    super(message);
    this.name = "GithubAuditError";
    this.code = code;
  }
}

/**
 * One GitHub API read. 404 gives null; a rate limit or an outage throws.
 * @param {string} path
 * @param {{ fetchImpl: typeof fetch, token?: string, raw?: boolean }} opts
 */
async function gh(path, { fetchImpl, token, raw = false }) {
  /** @type {Record<string, string>} */
  const headers = { Accept: raw ? "application/vnd.github.raw+json" : "application/vnd.github+json", "User-Agent": "PortfolioRank-presence-audit", "X-GitHub-Api-Version": "2022-11-28" };
  if (token) headers.Authorization = `Bearer ${token}`;
  let res;
  try {
    res = await fetchImpl(`${GITHUB_API}${path}`, { headers, signal: AbortSignal.timeout(API_TIMEOUT_MS) });
  } catch {
    throw new GithubAuditError("unavailable", "GitHub did not answer.");
  }
  if (res.status === 404) return null;
  if (res.status === 429 || (res.status === 403 && res.headers.get("x-ratelimit-remaining") === "0")) {
    throw new GithubAuditError("rate-limited", "GitHub is limiting how often we can ask right now.");
  }
  if (!res.ok) throw new GithubAuditError("unavailable", `GitHub answered with an error (HTTP ${res.status}).`);
  return raw ? res.text() : res.json();
}

/** The repository names in a profile page's pinned list, in order: [{ owner, name }]. */
export function pinnedFromProfileHtml(/** @type {string} */ html, /** @type {string} */ login) {
  /** @type {{ owner: string, name: string }[]} */
  const pins = [];
  const list = /js-pinned-items-reorder-container[\s\S]*?<\/ol>/i.exec(html)?.[0] ?? "";
  for (const m of list.matchAll(/<a[^>]+href="\/([A-Za-z0-9-]+)\/([\w.-]+)"[^>]*>\s*(?:<span[^>]*class="owner[^"]*"[^>]*>[^<]*<\/span>\s*\/?\s*)?<span[^>]*class="repo"/gi)) {
    if (!pins.some((p) => p.owner === m[1] && p.name === m[2])) pins.push({ owner: m[1], name: m[2] });
  }
  return pins.slice(0, MAX_PINS).map((p) => ({ owner: p.owner || login, name: p.name }));
}

/**
 * What code can count in a README: the pictures and clips that are not
 * badges or buttons, and whether a heading says how to run it. Whether a
 * picture shows the product is the model's call.
 */
export function readmeFacts(/** @type {string} */ markdown) {
  const md = String(markdown ?? "");
  const urls = [
    ...[...md.matchAll(/!\[[^\]]*\]\(\s*<?([^)\s>]+)/g)].map((m) => m[1]),
    ...[...md.matchAll(/<(?:img|video|source)\b[^>]*\ssrc\s*=\s*["']?([^"'\s>]+)/gi)].map((m) => m[1]),
    ...[...md.matchAll(/https?:\/\/[^\s)"'<>]+\.(?:gif|mp4|webm|mov)\b/gi)].map((m) => m[0]),
    ...[...md.matchAll(/https:\/\/(?:github\.com\/user-attachments\/assets|user-images\.githubusercontent\.com)\/[^\s)"'<>]+/gi)].map((m) => m[0]),
  ];
  const visuals = [...new Set(urls)].filter((u) => !BADGE.test(u));
  return {
    bytes: md.length,
    visuals,
    badges: [...new Set(urls)].length - visuals.length,
    runHeading: /^#{1,4}\s.*\b(install|installation|getting started|quick ?start|run|running|usage|setup|set up|development|develop|build)\b/im.test(md),
  };
}

/** "today", "1 day ago", "12 days ago". */
const ago = (/** @type {number} */ days) => (days <= 0 ? "today" : days === 1 ? "1 day ago" : `${days} days ago`);

const daysBetween = (/** @type {string | null | undefined} */ iso, /** @type {Date} */ now) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? Math.floor((now.getTime() - t) / 86_400_000) : null;
};

/** The pins through GraphQL (needs a token), or null when it cannot answer. */
async function pinsByGraphql(/** @type {string} */ login, /** @type {{ fetchImpl: typeof fetch, token: string }} */ { fetchImpl, token }) {
  const query = `query($login:String!){user(login:$login){contributionsCollection{contributionCalendar{totalContributions}}pinnedItems(first:${MAX_PINS},types:REPOSITORY){nodes{...on Repository{name owner{login}}}}}}`;
  try {
    const res = await fetchImpl(`${GITHUB_API}/graphql`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "User-Agent": "PortfolioRank-presence-audit" },
      body: JSON.stringify({ query, variables: { login } }),
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const user = /** @type {any} */ (await res.json())?.data?.user;
    if (!user) return null;
    return {
      pins: (user.pinnedItems?.nodes ?? []).filter((/** @type {any} */ n) => n?.name).map((/** @type {any} */ n) => ({ owner: n.owner?.login ?? login, name: n.name })),
      contributions: /** @type {number | null} */ (user.contributionsCollection?.contributionCalendar?.totalContributions ?? null),
    };
  } catch {
    return null;
  }
}

/** A repository that is the person's own site, by its name: the newest version of a portfolio is often not pinned. */
const PORTFOLIO_NAME = /portfolio|personal[-_.]?(?:web)?site|^(?:my[-_.]?)?(?:web)?site(?:[-_.]?v?\d+)?$|\.github\.io$|homepage/i;

/**
 * The repositories, beside the pins, that a finding could tell the person to
 * pin: the ones their own words name, their portfolio, then the ones that are
 * described, live, starred or worked on lately. Best first.
 * @param {any[]} own the account's public repositories as the API lists them, forks left out
 * @param {{ login: string, pins: { name: string }[], mentions: string, now: Date }} known `mentions`: the text of the site and the profile README
 */
export function candidateRepos(own, { login, pins, mentions, now }) {
  const pinned = new Set(pins.map((p) => p.name.toLowerCase()));
  // The portfolio worked on last is the one worth showing: older versions of it are not.
  const newestSite = own.filter((r) => PORTFOLIO_NAME.test(String(r.name))).sort((a, b) => String(b.pushed_at ?? "").localeCompare(String(a.pushed_at ?? "")))[0];
  /** The name in the words of a sentence, also when the site calls it by a longer or shorter name ("Harbour Tide Table" for coastal-tide-table). */
  const spokenOf = (/** @type {string} */ name) => {
    const words = name.split(/[-_.\s]+/).filter(Boolean);
    const all = words.length > 1 ? [words.join(" ")] : [];
    return words.length > 2 ? [...all, words.slice(1).join(" "), words.slice(0, -1).join(" ")] : all;
  };
  return own
    .filter((r) => !r.archived && !pinned.has(String(r.name).toLowerCase()) && String(r.name).toLowerCase() !== login.toLowerCase())
    .map((r) => {
      const name = String(r.name);
      const named = Boolean(findWords(mentions, `${login}/${name}`) || (name.length >= 4 && [name, ...spokenOf(name)].some((s) => findWords(mentions, s))));
      const days = daysBetween(r.pushed_at, now);
      const score = (named ? 4 : 0) + (r === newestSite ? 3 : 0) + [r.homepage, r.description, r.stargazers_count, days != null && days <= STALE_DAYS].filter(Boolean).length;
      return { repo: r, named, score };
    })
    .sort((a, b) => b.score - a.score || String(b.repo.pushed_at ?? "").localeCompare(String(a.repo.pushed_at ?? "")))
    .slice(0, MAX_CANDIDATES)
    .map(({ repo, named }) => ({ name: String(repo.name), named }));
}

/**
 * One repository with its README and whether its website loads.
 * @param {{ owner: string, name: string }} p
 * @param {any} listed what the account's list said of it, or null to ask
 * @param {{ api: { fetchImpl: typeof fetch, token?: string }, fetcher: import("./types").SiteFetcher }} deps
 */
async function readRepo(p, listed, { api, fetcher }) {
  const repo = /** @type {any} */ (listed ?? (await gh(`/repos/${p.owner}/${p.name}`, api).catch(() => null)));
  // undefined: GitHub did not answer, which is not the same as having no README.
  const readme = /** @type {string | null | undefined} */ (await gh(`/repos/${p.owner}/${p.name}/readme`, { ...api, raw: true }).catch(() => undefined));
  const homepage = typeof repo?.homepage === "string" && /^https?:\/\//i.test(repo.homepage.trim()) ? repo.homepage.trim() : null;
  const live = homepage ? await fetcher(homepage, { timeoutMs: API_TIMEOUT_MS }).catch(() => null) : null;
  await live?.res.body?.cancel().catch(() => {});
  /** @type {TriedLink | null} */
  const site = homepage ? { url: homepage, status: live?.res.status ?? null, verdict: linkVerdict(live?.res.status ?? null) } : null;
  return {
    fullName: `${p.owner}/${p.name}`,
    name: p.name,
    description: typeof repo?.description === "string" ? repo.description.trim() : "",
    topics: Array.isArray(repo?.topics) ? /** @type {string[]} */ (repo.topics) : [],
    homepage,
    // A site that turns our visit away is not called broken: null.
    homepageLoads: !site || site.verdict === "blocked" ? null : site.verdict === "ok",
    site,
    stars: Number(repo?.stargazers_count ?? 0),
    language: typeof repo?.language === "string" ? repo.language : "",
    archived: Boolean(repo?.archived),
    pushedAt: typeof repo?.pushed_at === "string" ? repo.pushed_at : null,
    readme: readme ?? "",
    readmeKnown: readme !== undefined,
    readmeFacts: readmeFacts(readme ?? ""),
    links: linksInMarkdown(readme ?? ""),
  };
}

/** @typedef {Awaited<ReturnType<typeof readRepo>>} RepoRead */

const asUrl = (/** @type {string} */ s) => (/^https?:\/\//i.test(s) ? s : `https://${s}`);

/**
 * The links to try, the profile's first and then one from each README in
 * turn, so that one long README does not use up the whole allowance.
 * @param {{ profile: string[], repos: RepoRead[] }} from
 * @param {Map<string, TriedLink>} known already tried, here or by another stage
 */
export function linksToTry({ profile, repos }, known) {
  /** @type {Map<string, string>} */
  const out = new Map();
  const add = (/** @type {string} */ url) => {
    if (worthTrying(url) && !known.has(linkKey(url)) && !out.has(linkKey(url)) && out.size < README_LINKS.max) out.set(linkKey(url), url);
  };
  profile.forEach(add);
  for (let i = 0; i < README_LINKS.perReadme; i++) for (const r of repos) if (r.links[i]) add(r.links[i]);
  return [...out.values()];
}

/**
 * Everything code reads from GitHub for one account.
 * @param {string} loginInput
 * @param {{ fetchImpl: typeof fetch, fetcher: import("./types").SiteFetcher, token?: string, now: Date, mentions?: string, tried?: Map<string, TriedLink> }} deps
 *   `mentions`: what the person's site says, to know which repositories they show elsewhere; `tried`: links other stages tried
 */
export async function measureGithub(loginInput, { fetchImpl, fetcher, token, now, mentions = "", tried = new Map() }) {
  const login = parseUsername(loginInput);
  if (!login) throw new GithubAuditError("invalid-login", "That is not a GitHub username.");
  const api = { fetchImpl, token };
  const user = /** @type {any} */ (await gh(`/users/${login}`, api));
  if (!user) throw new GithubAuditError("not-found", "No public GitHub account has that username.");
  const [profileReadme, social, repos] = await Promise.all([
    /** @type {Promise<string | null>} */ (gh(`/repos/${login}/${login}/readme`, { ...api, raw: true })),
    /** @type {Promise<any[] | null>} */ (gh(`/users/${login}/social_accounts`, api)).catch(() => null),
    /** @type {Promise<any[] | null>} */ (gh(`/users/${login}/repos?per_page=100&sort=pushed&type=owner`, api)),
  ]);

  /** @type {{ owner: string, name: string }[]} */
  let pins = [];
  /** @type {"graphql" | "profile page" | "most starred (nothing pinned)"} */
  let pinSource = "profile page";
  /** @type {number | null} */
  let contributions = null;
  const viaGraphql = token ? await pinsByGraphql(login, { fetchImpl, token }) : null;
  if (viaGraphql) {
    pins = viaGraphql.pins;
    contributions = viaGraphql.contributions;
    pinSource = "graphql";
  } else {
    const page = await fetcher(`https://github.com/${login}`, { timeoutMs: API_TIMEOUT_MS }).catch(() => null);
    if (page && page.res.status < 400) pins = pinnedFromProfileHtml(await readCapped(page.res, 1_500_000), login);
    else await page?.res.body?.cancel().catch(() => {});
  }
  const own = (repos ?? []).filter((r) => r && !r.fork && !r.private);
  if (!pins.length) {
    pinSource = "most starred (nothing pinned)";
    pins = [...own].sort((a, b) => (b.stargazers_count ?? 0) - (a.stargazers_count ?? 0)).slice(0, MAX_PINS).map((r) => ({ owner: login, name: r.name }));
  }

  const listedAs = (/** @type {{ owner: string, name: string }} */ p) => (p.owner.toLowerCase() === login.toLowerCase() ? own.find((r) => r.name === p.name) ?? null : null);
  const wanted = candidateRepos(own, { login, pins, mentions: `${mentions}\n${profileReadme ?? ""}`, now });
  const [pinned, candidates] = await Promise.all([
    Promise.all(pins.map((p) => readRepo(p, listedAs(p), { api, fetcher }))),
    Promise.all(wanted.map(async (c) => ({ ...(await readRepo({ owner: login, name: c.name }, listedAs({ owner: login, name: c.name }), { api, fetcher })), named: c.named }))),
  ]);
  const lastPush = own.map((r) => r.pushed_at).filter(Boolean).sort().pop() ?? null;
  const blog = typeof user.blog === "string" && user.blog.trim() ? user.blog.trim() : null;
  const socialUrls = (social ?? []).map((s) => String(s?.url ?? "")).filter(Boolean);
  const readmeLinks = linksInMarkdown(profileReadme ?? "");
  // Every address a finding could send someone to, tried once.
  const links = new Map(tried);
  for (const r of [...pinned, ...candidates]) if (r.site && !links.has(linkKey(r.site.url))) links.set(linkKey(r.site.url), r.site);
  const asked = await checkAllLinks(linksToTry({ profile: [...(blog ? [asUrl(blog)] : []), ...socialUrls, ...readmeLinks], repos: [...pinned, ...candidates] }, links), fetcher, README_LINKS);
  for (const l of asked.items) links.set(linkKey(l.url), l);
  return {
    login,
    profile: {
      name: user.name ?? null,
      bio: typeof user.bio === "string" && user.bio.trim() ? user.bio.trim() : null,
      company: user.company ?? null,
      location: user.location ?? null,
      blog,
      hireable: user.hireable ?? null,
      twitter: user.twitter_username ?? null,
      avatarUrl: user.avatar_url ?? null,
      followers: Number(user.followers ?? 0),
      publicRepos: Number(user.public_repos ?? 0),
      social: socialUrls,
    },
    /** What the website field answered, or null when it is empty or was not tried. */
    blogLink: blog ? links.get(linkKey(asUrl(blog))) ?? null : null,
    profileReadme: profileReadme ?? null,
    readmeLinks,
    pinSource,
    pinned,
    candidates,
    otherRepos: own
      .filter((r) => !pins.some((p) => p.name === r.name) && !candidates.some((c) => c.name === r.name) && String(r.name).toLowerCase() !== login.toLowerCase())
      .slice(0, 20)
      .map((r) => ({ name: r.name, description: r.description ?? "", stars: r.stargazers_count ?? 0, pushedAt: r.pushed_at ?? null })),
    /** Every link tried, by linkKey: the ones asked here, and the ones handed in. */
    links,
    triedHere: [...asked.items, ...[...pinned, ...candidates].flatMap((r) => (r.site ? [r.site] : []))],
    contributions,
    lastPushDays: daysBetween(lastPush, now),
  };
}

/**
 * The three code checks.
 * @param {Awaited<ReturnType<typeof measureGithub>>} g
 * @param {Date} now
 * @returns {Check[]}
 */
export function githubCodeChecks(g, now) {
  const p = g.profile;
  // Not the picture: GitHub draws one for everybody, so it is always "set" and says nothing (the photo is judged on its own).
  const deadBlog = g.blogLink?.verdict === "broken";
  const basics = { "profile README": Boolean(g.profileReadme), bio: Boolean(p.bio), "site link": Boolean(p.blog) && !deadBlog };
  const set = Object.entries(basics).filter(([, ok]) => ok).map(([k]) => k);
  const unset = Object.entries(basics).filter(([k, ok]) => !ok && !(k === "site link" && deadBlog)).map(([k]) => k);
  /** @type {Check[]} */
  const checks = [
    shareCheck("github", "profile_basics", set.length / Object.keys(basics).length, {
      note: `Set: ${set.join(", ") || "none"}. Not set: ${unset.join(", ") || "none"}.${deadBlog && g.blogLink ? ` The site link, ${p.blog}, ${linkState(g.blogLink)}.` : ""}${p.bio ? "" : ' The API returns "bio": null.'}${g.profileReadme ? "" : ` ${g.login}/${g.login} has no README (404).`}`,
    }),
  ];
  const n = g.pinned.length;
  if (!n) checks.push(makeCheck("github", "pin_metadata", "fail", { note: "No public repositories to look at." }));
  else {
    const described = g.pinned.filter((r) => r.description).length;
    const topical = g.pinned.filter((r) => r.topics.length).length;
    const linked = g.pinned.filter((r) => r.homepage).length;
    const dead = g.pinned.filter((r) => r.homepageLoads === false).map((r) => r.name);
    const working = linked - dead.length;
    const names = (/** @type {(r: typeof g.pinned[number]) => boolean} */ f) => g.pinned.filter(f).map((r) => r.name).join(", ");
    checks.push(
      shareCheck("github", "pin_metadata", (described + topical + working) / (3 * n), {
        note: `${g.pinSource === "most starred (nothing pinned)" ? "Nothing is pinned, so these are your most starred repositories. " : ""}Descriptions ${described} of ${n}. Topics ${topical} of ${n}${topical < n ? ` (none on ${names((r) => !r.topics.length)})` : ""}. Website link ${linked} of ${n}${linked < n ? ` (none on ${names((r) => !r.homepage)})` : ""}${dead.length ? `; not loading: ${dead.join(", ")}` : linked ? "; all of them load" : ""}.`,
      })
    );
  }
  const archived = g.pinned.filter((r) => r.archived).map((r) => r.name);
  const oldest = Math.max(...g.pinned.map((r) => daysBetween(r.pushedAt, now) ?? 0), 0);
  const last = g.lastPushDays;
  const activityNote = `${g.contributions != null ? `${g.contributions.toLocaleString("en-US")} contributions in the last year. ` : ""}Last public push ${last == null ? "unknown" : ago(last)}. ${archived.length ? `Archived but pinned: ${archived.join(", ")}.` : n ? `The pin untouched longest was pushed ${ago(oldest)}.` : ""}`;
  checks.push(
    last == null
      ? makeCheck("github", "activity", "not_checked", { note: "No public repositories with a push date." })
      : makeCheck("github", "activity", last <= RECENT_DAYS && !archived.length ? "pass" : last <= STALE_DAYS ? "partial" : "fail", { note: activityNote })
  );
  return checks;
}

/**
 * A peer's GitHub in one line: bio and whether they have a profile README.
 * Their login is given, or looked for on their site.
 * @param {import("./types").PeerInput} peer
 * @param {{ fetchImpl: typeof fetch, fetcher: import("./types").SiteFetcher, token?: string }} deps
 */
export async function peerGithub(peer, { fetchImpl, fetcher, token }) {
  try {
    let login = peer.githubLogin ? parseUsername(peer.githubLogin) : null;
    if (!login) {
      const page = await fetcher(peer.url, { timeoutMs: API_TIMEOUT_MS });
      if (!page || page.res.status >= 400) return null;
      const html = await readCapped(page.res, 800_000);
      const found = [...html.matchAll(/github\.com\/([A-Za-z0-9-]+)(?=["'/?#\s])/gi)].map((m) => m[1]).filter((l) => !/^(sponsors|orgs|features|about|topics|login|signup|apps|marketplace)$/i.test(l));
      /** @type {Record<string, number>} */
      const tally = {};
      for (const l of found) tally[l] = (tally[l] ?? 0) + 1;
      login = Object.entries(tally).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    }
    if (!login) return null;
    const user = /** @type {any} */ (await gh(`/users/${login}`, { fetchImpl, token }));
    if (!user) return null;
    const readme = /** @type {string | null} */ (await gh(`/repos/${login}/${login}/readme`, { fetchImpl, token, raw: true }).catch(() => null));
    return { name: peer.name, login, bio: typeof user.bio === "string" && user.bio.trim() ? user.bio.trim() : null, profileReadmeBytes: readme ? readme.length : 0 };
  } catch {
    return null;
  }
}

const GITHUB_BRIEF = `${JUDGE_BRIEF}

This call: the person's GitHub profile.
You get what the API returns for the profile, the pinned repositories with their READMEs, what code counted in each README, other repositories of theirs with the start of their READMEs, and (when there is one) the text of their site, to compare the story.
"Show it" means a screenshot, GIF or clip of the product itself in the README. A logo, a badge, a deploy button or an unrelated image does not show it; the list of pictures code found in each README is there for you to decide.
Comparing with the site: GitHub's company, name and location were looked up in the whole text of the other places, and "Looked up" in the measured facts says what was found. Where it says the two agree, that is settled. Before you write that the site does not say something, look for it in the whole "site text" block.
Links: code opened the links of the profile, of the pinned repositories and of the others it read, and each block says what happened. State it as it is ("the demo link does not load: 404"). Never write "if it still works" or call a dead link old.
Pins: decide first which repositories belong there, then write. Recommend pinning only a repository whose README you were shown, and when that README is missing, thin or has dead links, say in the same fix what to repair first. One marked "README not read" can only be named as worth a look. Never write a finding that polishes a repository another finding tells them to unpin.
Look through the other repositories for work the site shows and GitHub hides, and for a newer version of their portfolio than the one that is pinned or linked: name it when it is there.
You are judging how the work is presented, not the code itself: say so in caveats.`;

/**
 * What the person's site says, for the comparison: from the site's own stage
 * when it has run, otherwise the page itself, read without a browser (an
 * account's audit reads GitHub while the browser is still at the site).
 * @param {import("./types").AuditInput} input
 * @param {import("./types").AuditState} state
 * @param {import("./types").SiteFetcher} fetcher
 * @returns {Promise<{ url: string, text: string, shown: boolean } | null>} `shown`: only what was on screen; null when there is no site
 */
export async function siteWords(input, state, fetcher) {
  const read = state.surfaces.site?.status === "read" ? state.surfaces.site : null;
  if (read) {
    const texts = (read.reading?.texts ?? []).filter((t) => !t.hidden);
    return { url: String(read.facts.url ?? input.site?.url ?? ""), text: texts.map((t) => (t.where === "your site" ? t.text : `[${t.where}]\n${t.text}`)).join("\n\n"), shown: true };
  }
  if (!input.site?.url) return null;
  const got = await fetcher(input.site.url, { timeoutMs: API_TIMEOUT_MS }).catch(() => null);
  if (!got || got.res.status >= 400) {
    await got?.res.body?.cancel().catch(() => {});
    return { url: input.site.url, text: "", shown: false };
  }
  const html = await readCapped(got.res, 1_500_000).catch(() => "");
  return { url: got.finalUrl, text: redactContacts(visibleText(html)), shown: false };
}

/** What code tells the model about one repository. */
function repoText(/** @type {RepoRead} */ r, /** @type {Map<string, TriedLink>} */ links) {
  const f = r.readmeFacts;
  const tried = r.links.flatMap((url) => links.get(linkKey(url)) ?? []);
  const dead = tried.filter((l) => l.verdict === "broken");
  const readme = !r.readmeKnown
    ? "README: could not be read this time, so say nothing about it"
    : !r.readme.trim()
      ? "README: none, this repository has no README"
      : `README: ${f.bytes} characters; a how-to-run heading: ${f.runHeading ? "yes" : "no"}; pictures or clips that are not badges (${f.visuals.length}): ${f.visuals.slice(0, 8).join(" , ") || "none"}\nlinks in the README: ${r.links.length ? `${tried.length} of ${r.links.length} tried; ${dead.length ? `not loading: ${dead.map((l) => `${l.url} (${l.status ?? "no answer"})`).join(", ")}` : "none of them dead"}` : "none"}`;
  return `## ${r.fullName}\ndescription: ${r.description || "none"}\ntopics: ${r.topics.join(", ") || "none"}\nwebsite: ${r.homepage ?? "none"}${r.site ? ` (${linkState(r.site)})` : ""}\nstars: ${r.stars}; language: ${r.language || "?"}; last push: ${r.pushedAt ?? "?"}${r.archived ? "; ARCHIVED" : ""}\n${readme}`;
}

/** What later passes need to know of a repository, in few words. */
function repoFacts(/** @type {RepoRead} */ r, /** @type {boolean} */ pinned, /** @type {Map<string, TriedLink>} */ links) {
  return {
    name: r.name,
    pinned,
    readme: !r.readmeKnown ? "not read" : r.readme.trim() ? `${r.readme.length} characters` : "none",
    deadLinks: [...r.links, ...(r.homepage ? [r.homepage] : [])].filter((url) => links.get(linkKey(url))?.verdict === "broken").slice(0, 6),
  };
}

/**
 * The GitHub stage: measure, then judge.
 * @param {import("./types").AuditInput} input
 * @param {import("./types").AuditDeps & { emit: (step: Partial<import("./types").ProgressStep>) => void, now: () => Date, state: import("./types").AuditState }} deps
 * @returns {Promise<import("./types").SurfaceDraft>}
 */
export async function auditGithub(input, deps) {
  const gin = /** @type {NonNullable<typeof input.github>} */ (input.github);
  const fetchImpl = deps.fetchImpl ?? fetch;
  deps.emit({ kind: "start", by: "code", narration: "Opening your GitHub the way a stranger on a phone would.", log: `reading github.com/${gin.login}` });
  /** @type {Awaited<ReturnType<typeof measureGithub>>} */
  let g;
  const site = await siteWords(input, deps.state, deps.fetcher);
  try {
    g = await measureGithub(gin.login, { fetchImpl, fetcher: deps.fetcher, token: deps.githubToken, now: deps.now(), mentions: site?.text ?? "", tried: linksOf(deps.state) });
  } catch (e) {
    const error = e instanceof GithubAuditError ? e.message : "GitHub could not be read.";
    return { id: "github", status: "failed", source: `github.com/${gin.login}`, summary: "", checks: [], findings: [], facts: {}, corpus: [], imageIds: [], caveats: [], error };
  }
  const codeChecks = githubCodeChecks(g, deps.now());
  const p = g.profile;
  deps.emit({ kind: "log", by: "code", log: `github: "bio": ${p.bio ? JSON.stringify(p.bio.slice(0, 60)) : "null"}. profile README: ${g.profileReadme ? `${g.profileReadme.length} bytes` : "404"}` });
  deps.emit({ kind: "log", by: "code", log: `${g.pinned.length} ${g.pinSource === "most starred (nothing pinned)" ? "repositories (nothing pinned)" : "pins"}. last public push ${g.lastPushDays == null ? "unknown" : ago(g.lastPushDays)}` });
  if (g.candidates.length) deps.emit({ kind: "log", by: "code", log: `also reading ${g.candidates.length} repositories that are not pinned: ${g.candidates.map((r) => r.name).join(", ")}` });
  const deadHere = g.triedHere.filter((l) => l.verdict === "broken").length;
  if (g.triedHere.length) deps.emit({ kind: "log", by: "code", log: `${g.triedHere.length} links of the profile and its READMEs tried. ${deadHere ? `${deadHere} do not load` : "none dead"}` });

  const peers = (await Promise.all((input.peers ?? []).map((peer) => peerGithub(peer, { fetchImpl, fetcher: deps.fetcher, token: deps.githubToken })))).filter((x) => x != null);
  // Contact details come out here, before a text is cut (a cut could leave half an address), so
  // what the model reads and what its quotes are looked up in are the same text (redact.mjs).
  const peerText = redactContacts(
    peers.length
      ? `Peers' GitHub profiles (${peers.length} of ${(input.peers ?? []).length} found):\n${peers.map((x) => `- ${x.name} (${x.login}): bio ${x.bio ? JSON.stringify(x.bio) : "none"}; profile README ${x.profileReadmeBytes ? `${x.profileReadmeBytes} bytes` : "none"}`).join("\n")}\nTheir repositories were not read.`
      : "Peers: no peer GitHub profiles were read for this audit. Every finding's peer.measured is false."
  );
  const profileReadmeWhole = redactContacts(g.profileReadme ?? "");
  const profileReadme = clip(profileReadmeWhole, README_MAX);
  const stateOf = (/** @type {string} */ url) => {
    const l = g.links.get(linkKey(asUrl(url)));
    return l ? ` (${linkState(l)})` : "";
  };

  const profileText = redactContacts([
    `login: ${g.login}`,
    `name: ${p.name ?? "null"}`,
    `bio: ${p.bio ?? "null"}`,
    `company: ${p.company ?? "null"}`,
    `location: ${p.location ?? "null"}`,
    `website field: ${p.blog ? `${p.blog}${stateOf(p.blog)}` : "null"}`,
    `social links: ${p.social.map((s) => `${s}${stateOf(s)}`).join(", ") || "none"}`,
    `hireable: ${p.hireable ?? "null"}`,
    `public repositories: ${p.publicRepos}`,
    `profile README (${g.login}/${g.login}): ${g.profileReadme ? "present, below" : "none (404)"}`,
    ...(g.readmeLinks.length ? [`links in the profile README: ${g.readmeLinks.slice(0, 20).map((s) => `${s}${stateOf(s)}`).join(", ")}`] : []),
  ].join("\n"));
  const pinText = redactContacts(g.pinned.map((r) => repoText(r, g.links)).join("\n\n"));
  const candidateText = redactContacts(g.candidates.map((r) => `${repoText(r, g.links)}${r.named ? "\nTheir site or profile README names this one." : ""}`).join("\n\n"));
  // Whole, without contact details; the prompt gets the start of each.
  const whole = new Map([...g.pinned, ...g.candidates].map((r) => [r.name, redactContacts(r.readme)]));
  const readmes = g.pinned.map((r) => ({ name: `README of ${r.name}`, text: clip(whole.get(r.name) ?? "", README_MAX) }));
  const candidateReadmes = g.candidates.filter((r) => r.readme.trim()).map((r) => ({ repo: r, name: `README of ${r.name}`, text: clip(whole.get(r.name) ?? "", CANDIDATE_README_MAX) }));
  const siteRead = Boolean(site && site.text.trim().length >= SITE_MIN_TEXT);
  const siteText = !site
    ? "The person's site was not read in this audit, so same_story can only compare GitHub with itself: answer \"unsure\" unless GitHub alone settles it."
    : siteRead
      ? `Text block "site text" (${site.url}${site.shown ? "" : "; read without a browser, so some of it may not be on screen"}):\n${clip(site.text, SITE_TEXT_MAX)}`
      : `The person's site (${site.url}) could not be read without a browser at this point. Say nothing about what it does or does not say: a later pass compares the two.`;
  const others = g.otherRepos.length ? redactContacts(`Other public repositories, not pinned, README not read (most recently pushed first):\n${g.otherRepos.map((r) => `- ${r.name} (${r.stars} stars): ${r.description || "no description"}`).join("\n")}`) : "";
  // GitHub's own fields, looked up in everything the other places say.
  const elsewhere = [...textsOf(deps.state), ...(siteRead && site && !site.shown ? [{ surface: /** @type {const} */ ("site"), where: "your site", text: site.text }] : [])];
  const lookedUp = lookedUpLines(lookUpFields(p, elsewhere));
  const facts = redactContacts(`Measured facts (check id, result, detail):\n${measuredFactLines(codeChecks)}${lookedUp ? `\n\nLooked up by code in the whole text of the other places:\n${lookedUp}` : ""}`);
  const shots = usableImages(gin.screenshots ?? []);
  const resolveIds = surfaceCheckIds("github");
  /** @type {import("./types").JudgeRequest["parts"]} */
  const parts = [
    { type: "text", text: subjectLines(input.subject) },
    { type: "text", text: `Criteria to judge:\n${criteriaLines("github")}` },
    { type: "text", text: facts },
    { type: "text", text: `Text block "github profile" (from the API):\n${profileText}` },
    ...(g.profileReadme ? [/** @type {const} */ ({ type: "text", text: `Text block "profile README":\n${profileReadme}` })] : []),
    { type: "text", text: `Text block "pinned repositories" (${g.pinSource}):\n${pinText}` },
    ...readmes.map((r) => /** @type {const} */ ({ type: "text", text: `Text block "${r.name}":\n${r.text || "(no README)"}` })),
    ...(candidateText ? [/** @type {const} */ ({ type: "text", text: `Text block "other repositories, read" (not pinned; code read these because a finding could recommend one):\n${candidateText}` })] : []),
    ...candidateReadmes.map((r) => /** @type {const} */ ({ type: "text", text: `Text block "${r.name}" (not pinned):\n${r.text}` })),
    ...(others ? [/** @type {const} */ ({ type: "text", text: others })] : []),
    ...shots.images.map((image) => /** @type {const} */ ({ type: "image", image })),
    { type: "text", text: siteText },
    { type: "text", text: peerText },
    { type: "text", text: `Check ids a finding may resolve: ${resolveIds.join(", ")}` },
  ];
  deps.emit({
    kind: "log",
    by: "ai",
    narration: `Reading ${g.pinned.length} READMEs, looking for the product.`,
    question: "Does each README show the thing it describes?",
    log: `reading ${g.pinned.length} READMEs (${g.pinned.reduce((n, r) => n + r.readmeFacts.bytes, 0).toLocaleString("en-US")} characters)`,
    ...(shots.images[0] ? { shot: shots.images[0].id } : {}),
  });
  const answer = /** @type {any} */ (await deps.ai.judge({ stage: "github", system: GITHUB_BRIEF, parts, schema: surfaceSchema("github", { resolveIds }) }));

  const corpus = [profileText, profileReadme, pinText, ...readmes.map((r) => r.text), candidateText, ...candidateReadmes.map((r) => r.text), others, facts, siteRead ? siteText : "", peerText];
  const imageIds = new Set(shots.images.map((i) => i.id));
  const known = { corpus: normalizeForQuote(corpus.join("\n")), imageIds, checkIds: new Set(resolveIds) };
  const { drafts, unsupported } = draftsFromFindings("github", answer.findings, known);

  // A finding may name one of the repositories nobody had read: read it now, so that nothing is recommended unseen.
  const saidOf = drafts.map((f) => `${f.title}\n${f.fix}\n${f.copyText ?? ""}`).join("\n");
  const namedToo = g.otherRepos.filter((r) => r.name.length >= 4 && findWords(saidOf, r.name)).slice(0, MAX_NAMED_REPOS);
  const readLate = await Promise.all(namedToo.map((r) => readRepo({ owner: g.login, name: r.name }, null, { api: { fetchImpl, token: deps.githubToken }, fetcher: deps.fetcher })));
  if (readLate.length) {
    const late = await checkAllLinks(linksToTry({ profile: [], repos: readLate }, g.links), deps.fetcher, README_LINKS);
    for (const l of [...readLate.flatMap((r) => (r.site ? [r.site] : [])), ...late.items]) {
      g.links.set(linkKey(l.url), l);
      g.triedHere.push(l);
    }
    deps.emit({ kind: "log", by: "code", log: `reading ${readLate.map((r) => r.name).join(", ")} before recommending it` });
  }

  return {
    id: "github",
    status: "read",
    source: `github.com/${g.login}`,
    summary: String(answer.summary ?? ""),
    checks: [...checksFromVerdicts("github", answer.verdicts, known), ...codeChecks],
    findings: drafts,
    facts: {
      login: g.login,
      ...p,
      hasProfileReadme: Boolean(g.profileReadme),
      pinned: g.pinned.map((r) => ({ name: r.name, description: r.description, homepage: r.homepage })),
      ...(g.readmeLinks.length ? { readmeLinks: g.readmeLinks.slice(0, 20) } : {}),
      /** For the passes after this one: what a finding that names a repository has to know of it. */
      repos: [...g.pinned.map((r) => repoFacts(r, g.pinSource !== "most starred (nothing pinned)", g.links)), ...[...g.candidates, ...readLate].map((r) => repoFacts(r, false, g.links))],
      // Only from text the model was shown, so a quote of one can be looked up.
      numericClaims: [
        ...numericClaims(`${redactContacts(p.bio ?? "")}\n${profileReadme}`, "GitHub profile"),
        ...g.pinned.flatMap((r, i) => [...numericClaims(redactContacts(r.description ?? ""), `GitHub description of ${r.name}`), ...numericClaims(readmes[i].text, `README of ${r.name}`)]),
        ...candidateReadmes.filter((r) => r.repo.named).flatMap((r) => numericClaims(r.text, r.name)),
      ],
      unsupported,
    },
    corpus,
    reading: keepReading(
      [
        { where: "your GitHub profile", text: `${profileText}\n${profileReadmeWhole}` },
        ...[...g.pinned, ...g.candidates].map((r) => ({ where: `README of ${r.name}`, text: `${redactContacts(r.description)}\n${whole.get(r.name) ?? ""}` })),
        ...readLate.map((r) => ({ where: `README of ${r.name}`, text: redactContacts(`${r.description}\n${r.readme}`) })),
        ...(others ? [{ where: "your list of repositories", text: others }] : []),
      ],
      g.triedHere
    ),
    imageIds: [...imageIds],
    caveats: [...(answer.caveats ?? []).map(String), ...shots.skipped],
  };
}
