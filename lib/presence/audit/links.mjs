// @ts-check
// Links: which ones a text holds, asking each one once, and what a finding
// may say about them. A finding never says "if it still works" about a link
// somebody could have clicked: code clicks it before the model writes.
//
// Everything goes through the caller's own fetcher (types.ts SiteFetcher),
// which refuses anything but a public web address on every hop. The number of
// links and the time spent on them are capped, and a link that was not tried
// is called "not tried", never "fine".
//
// An address only the model wrote is not opened: a page could talk it into
// writing one that carries what it read. tryNamedLinks asks only for
// addresses that stand in something the audit read itself.
import { findWords, linkKey } from "./reading.mjs";

/** @typedef {import("./types").SiteFetcher} SiteFetcher */
/** @typedef {import("./types").TriedLink} TriedLink */
/** @typedef {import("./types").FindingDraft} FindingDraft */

export const LINK_TIMEOUT_MS = 8_000;
export const LINK_CONCURRENCY = 6;
/** The links of a GitHub profile and its READMEs: at most this many, and none started after this long. */
export const README_LINKS = { max: 40, perReadme: 6, budgetMs: 15_000, timeoutMs: 6_000, concurrency: 8 };
/** The links findings name that nobody tried yet. */
export const NAMED_LINKS = { max: 15, budgetMs: 10_000, timeoutMs: 6_000, concurrency: 8 };

/** A response body as text, never more than `max` bytes. */
export async function readCapped(/** @type {Response} */ res, /** @type {number} */ max) {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let out = "";
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      out += decoder.decode(value, { stream: true });
      if (total >= max) break;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return out;
}

/** 2xx and 3xx load; a bot wall is "blocked" (unsure, not broken); the rest is broken. */
export function linkVerdict(/** @type {number | null} */ status) {
  if (status == null) return "broken";
  if (status < 400) return "ok";
  if (status === 401 || status === 403 || status === 405 || status === 429 || status === 999) return "blocked";
  return "broken";
}

/**
 * Asks for every address once: HEAD, then GET when HEAD is refused or fails.
 * With `budgetMs`, no address is started after that long: `items` then holds
 * only the ones that were asked.
 * @param {string[]} urls
 * @param {SiteFetcher} fetcher
 * @param {{ concurrency?: number, timeoutMs?: number, budgetMs?: number }} [options]
 */
export async function checkAllLinks(urls, fetcher, { concurrency = LINK_CONCURRENCY, timeoutMs = LINK_TIMEOUT_MS, budgetMs = Infinity } = {}) {
  /** @type {TriedLink[]} */
  const asked = [];
  const until = Date.now() + budgetMs;
  let next = 0;
  const one = async (/** @type {string} */ url) => {
    /** @type {number | null} */
    let status = null;
    for (const method of ["HEAD", "GET"]) {
      const got = await fetcher(url, { method, timeoutMs }).catch(() => null);
      if (got) {
        await got.res.body?.cancel().catch(() => {});
        status = got.res.status;
        if (linkVerdict(status) === "ok") break;
      }
    }
    return { url, status, verdict: linkVerdict(status) };
  };
  await Promise.all(
    Array.from({ length: Math.min(concurrency, urls.length) }, async () => {
      while (next < urls.length && Date.now() < until) {
        const i = next++;
        asked[i] = await one(urls[i]);
      }
    })
  );
  const items = asked.filter(Boolean);
  return {
    checked: items.length,
    ok: items.filter((i) => i.verdict === "ok").length,
    blocked: items.filter((i) => i.verdict === "blocked"),
    broken: items.filter((i) => i.verdict === "broken"),
    items,
  };
}

// ---------------------------------------------------------------- links in a text

/** Badges, buttons and trackers: pictures of a link, not a place someone goes. */
export const BADGE = /shields\.io|badge|\/workflows\/|\/actions\/|vercel\.com\/button|deploy(?:-to)?[-\w]*\.(?:svg|png)|herokucdn|netlify\.com\/img\/deploy|deploy\.workers\.cloudflare\.com|app\.codacy|codecov\.io|travis-ci|circleci|img\.youtube|buymeacoffee|ko-fi/i;
const FILE = /\.(?:png|jpe?g|gif|svg|webp|avif|ico|mp4|webm|mov|zip|tar|gz|exe|dmg|woff2?)(?:[?#]|$)/i;
/** An address written as an example: nobody expects it to open. */
const EXAMPLE = /^https?:\/\/(?:localhost|127\.|0\.0\.0\.0|10\.|192\.168\.|\[|(?:[\w-]+\.)*example\.(?:com|org|net)|[^/]*\.(?:local|test|localhost|invalid))|your[-_]?(?:user|name|domain|org|project|repo|app|site)|[<>{}[\]$]|%7B/i;

/** Is this an address a visitor would click, and expect to open? */
export function worthTrying(/** @type {string} */ url) {
  if (!/^https?:\/\/[^\s/]+\.[^\s/]+/i.test(url)) return false;
  return !BADGE.test(url) && !FILE.test(url) && !EXAMPLE.test(url);
}

/** Without the punctuation of the sentence around it. */
const trimmed = (/** @type {string} */ url) => url.replace(/&amp;/g, "&").replace(/[.,;:!?'"*_`]+$/, "").replace(/\)+$/, (m) => (url.includes("(") ? m : ""));

/** The addresses a README sends a reader to, in order, once each: no pictures, badges, examples or lines of code. */
export function linksInMarkdown(/** @type {string} */ markdown) {
  // Anyone can write a README: every pattern is bounded, so none can be made slow.
  const md = String(markdown ?? "")
    .slice(0, 200_000)
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/~~~[\s\S]*?(?:~~~|$)/g, " ")
    .replace(/`[^`\n]{0,500}`/g, " ")
    .replace(/<!--[\s\S]*?(?:-->|$)/g, " ")
    // A picture's own address goes, and a link around the picture stays.
    .replace(/!\[[^\]]{0,500}\]\([^)]{0,1000}\)/g, " ")
    .replace(/<img\b[^>]{0,2000}>/gi, " ");
  /** @type {Map<string, string>} */
  const out = new Map();
  for (const m of md.matchAll(/https?:\/\/[^\s<>"'\]|\\]+/gi)) {
    // In [text](address) the address ends at the bracket that closes it.
    const before = md[(m.index ?? 0) - 1];
    const url = trimmed(before === "(" && !m[0].split(")")[0].includes("(") ? m[0].split(")")[0] : m[0]);
    if (worthTrying(url) && !out.has(linkKey(url))) out.set(linkKey(url), url);
  }
  return [...out.values()];
}

/** One tried link in words: "loads", "does not load (404)", "could not be checked (403)". */
export function linkState(/** @type {TriedLink} */ l) {
  if (l.verdict === "ok") return "loads";
  if (l.verdict === "blocked") return `could not be checked (it answers visits like ours with ${l.status})`;
  return `does not load (${l.status == null ? "no answer" : l.status})`;
}

// ---------------------------------------------------------------- links in a finding

const ADDRESS_TLD = "com|org|net|io|dev|app|ai|co|me|tech|xyz|site|online|page|studio|design|cloud|eu|uk|de|fr|nl|es|it|in|br|ca|au|us|pe|mx|ar|cl|se|no|dk|fi|pl|pt|ch|at|be|ie|cz|ro|jp|kr|cn|sg|nz|za";
const NAMED = new RegExp(`https?:\\/\\/[^\\s<>"'\\]|]+|(?<![\\w@./-])(?:[a-z0-9-]+\\.)+(?:${ADDRESS_TLD})(?![\\w.-]*[\\w-])(?:\\/[^\\s<>"')\\]|,]*)?`, "gi");

/** The addresses a finding sends the person to: in its title, its fix and the text to paste. */
export function namedLinks(/** @type {Pick<FindingDraft, "title" | "fix" | "copyText">} */ f) {
  /** @type {Map<string, string>} */
  const out = new Map();
  for (const text of [f.title, f.fix, f.copyText ?? ""]) {
    for (const m of text.matchAll(NAMED)) {
      const raw = trimmed(m[0].split(")")[0]);
      const url = /^https?:/i.test(raw) ? raw : `https://${raw}`;
      if (worthTrying(url) && !out.has(linkKey(url))) out.set(linkKey(url), url);
    }
  }
  return [...out.values()];
}

/**
 * Tries the links findings name that no stage tried, and says which ones it
 * did not open because they stand in nothing the audit read.
 * @param {FindingDraft[]} drafts
 * @param {{ tried: Map<string, TriedLink>, texts: { text: string }[], fetcher: SiteFetcher }} known
 * @returns {Promise<TriedLink[]>}
 */
export async function tryNamedLinks(drafts, { tried, texts, fetcher }) {
  const bare = (/** @type {string} */ url) => url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/+$/, "");
  const urls = [...new Map(drafts.flatMap(namedLinks).map((u) => [linkKey(u), u])).entries()]
    .filter(([key, url]) => !tried.has(key) && texts.some((t) => findWords(t.text, bare(url))))
    .map(([, url]) => url);
  const got = await checkAllLinks(urls.slice(0, NAMED_LINKS.max), fetcher, NAMED_LINKS);
  return got.items;
}

const SAYS_DEAD = /\b(?:dead|broken|does(?: not|n't) (?:load|open|work|answer)|no longer|not load|404|down|gone|an error|remove|clear|delete|take (?:it|the link) (?:out|off))\b/i;
/** "if it still works", ", or clear it" after it: a doubt code has settled. */
const DOUBT = /,?\s+(?:if|as long as|provided|assuming)(?: that)? (?:it|that|they|this|the (?:link|site|page|demo|address|repository link))(?:'s| is| are)?(?: still)? (?:works?|loads?|opens?|live|up|online|working)(?:,? or [^.!?]*)?(?=[.!?,;]|$)/gi;

/**
 * A finding that says what is so about its links: a doubt about a link that
 * loads is taken out, and a dead one it still sends people to is called dead.
 * @param {FindingDraft} f
 * @param {Map<string, TriedLink>} tried
 * @returns {FindingDraft}
 */
export function withLinkFacts(f, tried) {
  const links = namedLinks(f).map((url) => ({ url, got: tried.get(linkKey(url)) }));
  if (!links.length) return f;
  const dead = links.filter((l) => l.got?.verdict === "broken");
  let fix = f.fix;
  // A sentence whose links all load needs no "if it still works".
  fix = fix.replace(/[^.!?\s][\s\S]*?(?:[.!?](?=\s|$)|$)/g, (sentence) => {
    const here = namedLinks({ title: "", fix: sentence, copyText: null }).map((url) => tried.get(linkKey(url)));
    return here.length && here.every((l) => l?.verdict === "ok") ? sentence.replace(DOUBT, "") : sentence;
  });
  const sentences = fix.split(/(?<=[.!?])\s+/);
  // The finding's own words: "down" or "dead" inside an address says nothing.
  const saysDead = (/** @type {string} */ s) => SAYS_DEAD.test(s.replace(NAMED, " "));
  const unsaid = dead.filter(({ url }) => {
    const bare = url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/+$/, "").toLowerCase();
    // A finding about one dead link may say so in its title or in the sentence after the address.
    if (dead.length === 1 && links.length === 1 && saysDead(`${f.title} ${f.fix}`)) return false;
    const inFix = sentences.filter((s) => s.toLowerCase().includes(bare));
    if (inFix.length) return !inFix.some(saysDead);
    return Boolean(f.copyText?.toLowerCase().includes(bare));
  });
  if (unsaid.length) fix = `${fix.trim()} ${unsaid.map(({ url, got }) => `When we tried ${url} it did not load (${got?.status ?? "no answer"}), so repair it or leave it out.`).join(" ")}`;
  return fix === f.fix ? f : { ...f, fix };
}
