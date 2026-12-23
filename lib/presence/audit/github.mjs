// @ts-check
// The GitHub stage. Code reads the public profile through GitHub's API: the
// bio, the profile README, the pinned repositories with their descriptions,
// topics and demo links, each pin's README, and how recently anything was
// pushed. Then the model reads the READMEs and the profile for the three
// criteria that need judgment.
//
// Pins: GitHub's REST API does not list them. With a token the GraphQL API
// does; without one they are read from the public profile page, whose pinned
// list is plain HTML. An account with nothing pinned is judged on its most
// starred repositories, and the checklist says so.
//
// Unauthenticated, GitHub allows 60 API requests an hour per address; one
// audit makes about a dozen, plus three per peer.
import { numericClaims } from "./claims.mjs";
import { parseUsername } from "../../builder/github.mjs";
import { JUDGE_BRIEF, checksFromVerdicts, clip, criteriaLines, draftsFromFindings, measuredFactLines, normalizeForQuote, subjectLines, surfaceCheckIds } from "./common.mjs";
import { usableImages } from "./image.mjs";
import { redactContacts } from "./redact.mjs";
import { surfaceSchema } from "./schema.mjs";
import { makeCheck, shareCheck } from "./score.mjs";
import { readCapped } from "./site.mjs";

/** @typedef {import("./types").Check} Check */

export const GITHUB_API = "https://api.github.com";
export const MAX_PINS = 6;
const README_MAX = 6000;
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

const BADGE = /shields\.io|badge|\/workflows\/|\/actions\/|vercel\.com\/button|deploy(?:-to)?[-\w]*\.(?:svg|png)|herokucdn|netlify\.com\/img\/deploy|deploy\.workers\.cloudflare\.com|app\.codacy|codecov\.io|travis-ci|circleci|img\.youtube|buymeacoffee|ko-fi/i;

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

/**
 * Everything code reads from GitHub for one account.
 * @param {string} loginInput
 * @param {{ fetchImpl: typeof fetch, fetcher: import("./types").SiteFetcher, token?: string, now: Date }} deps
 */
export async function measureGithub(loginInput, { fetchImpl, fetcher, token, now }) {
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

  const pinned = await Promise.all(
    pins.map(async (p) => {
      const listed = p.owner.toLowerCase() === login.toLowerCase() ? own.find((r) => r.name === p.name) : null;
      const repo = /** @type {any} */ (listed ?? (await gh(`/repos/${p.owner}/${p.name}`, api).catch(() => null)));
      const readme = /** @type {string | null} */ (await gh(`/repos/${p.owner}/${p.name}/readme`, { ...api, raw: true }).catch(() => null));
      const homepage = typeof repo?.homepage === "string" && /^https?:\/\//i.test(repo.homepage.trim()) ? repo.homepage.trim() : null;
      const live = homepage ? await fetcher(homepage, { timeoutMs: API_TIMEOUT_MS }).catch(() => null) : null;
      await live?.res.body?.cancel().catch(() => {});
      return {
        fullName: `${p.owner}/${p.name}`,
        name: p.name,
        description: typeof repo?.description === "string" ? repo.description.trim() : "",
        topics: Array.isArray(repo?.topics) ? /** @type {string[]} */ (repo.topics) : [],
        homepage,
        homepageLoads: homepage ? Boolean(live && live.res.status < 400) : null,
        stars: Number(repo?.stargazers_count ?? 0),
        language: typeof repo?.language === "string" ? repo.language : "",
        archived: Boolean(repo?.archived),
        pushedAt: typeof repo?.pushed_at === "string" ? repo.pushed_at : null,
        readme: readme ?? "",
        readmeFacts: readmeFacts(readme ?? ""),
      };
    })
  );
  const lastPush = own.map((r) => r.pushed_at).filter(Boolean).sort().pop() ?? null;
  return {
    login,
    profile: {
      name: user.name ?? null,
      bio: typeof user.bio === "string" && user.bio.trim() ? user.bio.trim() : null,
      company: user.company ?? null,
      location: user.location ?? null,
      blog: typeof user.blog === "string" && user.blog.trim() ? user.blog.trim() : null,
      hireable: user.hireable ?? null,
      twitter: user.twitter_username ?? null,
      avatarUrl: user.avatar_url ?? null,
      followers: Number(user.followers ?? 0),
      publicRepos: Number(user.public_repos ?? 0),
      social: (social ?? []).map((s) => String(s?.url ?? "")).filter(Boolean),
    },
    profileReadme: profileReadme ?? null,
    pinSource,
    pinned,
    otherRepos: own.filter((r) => !pins.some((p) => p.name === r.name)).slice(0, 12).map((r) => ({ name: r.name, description: r.description ?? "", stars: r.stargazers_count ?? 0, pushedAt: r.pushed_at ?? null })),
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
  const basics = { "profile README": Boolean(g.profileReadme), photo: Boolean(p.avatarUrl), bio: Boolean(p.bio), "site link": Boolean(p.blog) };
  const set = Object.entries(basics).filter(([, ok]) => ok).map(([k]) => k);
  const unset = Object.entries(basics).filter(([, ok]) => !ok).map(([k]) => k);
  /** @type {Check[]} */
  const checks = [
    shareCheck("github", "profile_basics", set.length / 4, {
      note: `Set: ${set.join(", ") || "none"}. Not set: ${unset.join(", ") || "none"}.${p.bio ? "" : ' The API returns "bio": null.'}${g.profileReadme ? "" : ` ${g.login}/${g.login} has no README (404).`}`,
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
You get what the API returns for the profile, the pinned repositories with their READMEs, what code counted in each README, and (when there is one) the opening of their site, to compare the story.
"Show it" means a screenshot, GIF or clip of the product itself in the README. A logo, a badge, a deploy button or an unrelated image does not show it; the list of pictures code found in each README is there for you to decide.
You are judging how the work is presented, not the code itself: say so in caveats.`;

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
  try {
    g = await measureGithub(gin.login, { fetchImpl, fetcher: deps.fetcher, token: deps.githubToken, now: deps.now() });
  } catch (e) {
    const error = e instanceof GithubAuditError ? e.message : "GitHub could not be read.";
    return { id: "github", status: "failed", source: `github.com/${gin.login}`, summary: "", checks: [], findings: [], facts: {}, corpus: [], imageIds: [], caveats: [], error };
  }
  const codeChecks = githubCodeChecks(g, deps.now());
  const p = g.profile;
  deps.emit({ kind: "log", by: "code", log: `github: "bio": ${p.bio ? JSON.stringify(p.bio.slice(0, 60)) : "null"}. profile README: ${g.profileReadme ? `${g.profileReadme.length} bytes` : "404"}` });
  deps.emit({ kind: "log", by: "code", log: `${g.pinned.length} ${g.pinSource === "most starred (nothing pinned)" ? "repositories (nothing pinned)" : "pins"}. last public push ${g.lastPushDays == null ? "unknown" : ago(g.lastPushDays)}` });

  const peers = (await Promise.all((input.peers ?? []).map((peer) => peerGithub(peer, { fetchImpl, fetcher: deps.fetcher, token: deps.githubToken })))).filter((x) => x != null);
  // Contact details come out here, before a text is cut (a cut could leave half an address), so
  // what the model reads and what its quotes are looked up in are the same text (redact.mjs).
  const peerText = redactContacts(
    peers.length
      ? `Peers' GitHub profiles (${peers.length} of ${(input.peers ?? []).length} found):\n${peers.map((x) => `- ${x.name} (${x.login}): bio ${x.bio ? JSON.stringify(x.bio) : "none"}; profile README ${x.profileReadmeBytes ? `${x.profileReadmeBytes} bytes` : "none"}`).join("\n")}\nTheir repositories were not read.`
      : "Peers: no peer GitHub profiles were read for this audit. Every finding's peer.measured is false."
  );
  const profileReadme = clip(redactContacts(g.profileReadme ?? ""), README_MAX);

  const profileText = redactContacts([
    `login: ${g.login}`,
    `name: ${p.name ?? "null"}`,
    `bio: ${p.bio ?? "null"}`,
    `company: ${p.company ?? "null"}`,
    `location: ${p.location ?? "null"}`,
    `website field: ${p.blog ?? "null"}`,
    `social links: ${p.social.join(", ") || "none"}`,
    `hireable: ${p.hireable ?? "null"}`,
    `public repositories: ${p.publicRepos}`,
    `profile README (${g.login}/${g.login}): ${g.profileReadme ? "present, below" : "none (404)"}`,
  ].join("\n"));
  const pinText = redactContacts(g.pinned
    .map((r) => {
      const f = r.readmeFacts;
      return `## ${r.fullName}\ndescription: ${r.description || "none"}\ntopics: ${r.topics.join(", ") || "none"}\nwebsite: ${r.homepage ?? "none"}${r.homepageLoads === false ? " (does not load)" : ""}\nstars: ${r.stars}; language: ${r.language || "?"}; last push: ${r.pushedAt ?? "?"}${r.archived ? "; ARCHIVED" : ""}\nREADME: ${f.bytes} characters; a how-to-run heading: ${f.runHeading ? "yes" : "no"}; pictures or clips that are not badges (${f.visuals.length}): ${f.visuals.slice(0, 8).join(" , ") || "none"}`;
    })
    .join("\n\n"));
  const readmes = g.pinned.map((r) => ({ name: `README of ${r.name}`, text: clip(redactContacts(r.readme), README_MAX) }));
  const site = deps.state.surfaces.site?.status === "read" ? deps.state.surfaces.site.facts : null;
  const siteText = site ? `Text block "site opening" (${site.url}; title "${site.title}"; description "${site.description}"):\n${site.opening}` : "The person's site was not read in this audit, so same_story can only compare GitHub with itself: answer \"unsure\" unless GitHub alone settles it.";
  const others = g.otherRepos.length ? redactContacts(`Other public repositories, not pinned (most recently pushed first):\n${g.otherRepos.map((r) => `- ${r.name} (${r.stars} stars): ${r.description || "no description"}`).join("\n")}`) : "";
  const facts = redactContacts(`Measured facts (check id, result, detail):\n${measuredFactLines(codeChecks)}`);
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

  const corpus = [profileText, profileReadme, pinText, ...readmes.map((r) => r.text), others, facts, site ? String(site.opening) : "", peerText];
  const imageIds = new Set(shots.images.map((i) => i.id));
  const known = { corpus: normalizeForQuote(corpus.join("\n")), imageIds, checkIds: new Set(resolveIds) };
  const { drafts, unsupported } = draftsFromFindings("github", answer.findings, known);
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
      // Only from text the model was shown, so a quote of one can be looked up.
      numericClaims: [
        ...numericClaims(`${redactContacts(p.bio ?? "")}\n${profileReadme}`, "GitHub profile"),
        ...g.pinned.flatMap((r, i) => [...numericClaims(redactContacts(r.description ?? ""), `GitHub description of ${r.name}`), ...numericClaims(readmes[i].text, `README of ${r.name}`)]),
      ],
      unsupported,
    },
    corpus,
    imageIds: [...imageIds],
    caveats: [...(answer.caveats ?? []).map(String), ...shots.skipped],
  };
}
