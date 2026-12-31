// @ts-check
// The person's own project pages: a card on the first page is often short
// because its page tells the rest (the problem, their part, the result).
// Without them the audit asked for things that were one click away. A few are
// read, on the site's own address only: the ones the first page links to, in
// its order, and then the ones its sitemap lists.
import { visibleText } from "../../../pipeline/gate.mjs";
import { LINK_TIMEOUT_MS, readCapped } from "./links.mjs";
import { linkKey } from "./reading.mjs";

/** @typedef {import("./types").SiteFetcher} SiteFetcher */
/** @typedef {{ url: string, path: string, text: string }} OwnPage */

export const MAX_OWN_PAGES = 4;
const PAGE_MAX_BYTES = 600_000;
const SITEMAP_MAX_BYTES = 400_000;
/** Under this a page says nothing: usually one that only a browser can build. */
const PAGE_MIN_TEXT = 300;

const WORK_PATH = /\/(?:work|works|projects?|case-?stud(?:y|ies)|cases?|portfolio|builds?)(?=[-_/.\d]|$)([^?#]*)/i;
const NOT_A_PAGE = /\.(?:pdf|png|jpe?g|gif|svg|webp|zip|json|xml|txt|mp4|webm)$/i;

const hostOf = (/** @type {string} */ url) => {
  try {
    return new URL(url).host.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
};

/**
 * The project pages to read, best first: single projects in the order they
 * are linked, then a page that lists them all.
 * @param {string[]} urls
 * @param {string} siteUrl the page already read
 * @param {number} [max]
 * @returns {string[]}
 */
export function projectPages(urls, siteUrl, max = MAX_OWN_PAGES) {
  const home = hostOf(siteUrl);
  const seen = new Set([linkKey(siteUrl)]);
  /** @type {string[]} */
  const single = [];
  /** @type {string[]} */
  const lists = [];
  for (const raw of urls) {
    if (!/^https?:/i.test(raw) || hostOf(raw) !== home || seen.has(linkKey(raw))) continue;
    const url = new URL(raw);
    if (!WORK_PATH.test(url.pathname) || NOT_A_PAGE.test(url.pathname)) continue;
    seen.add(linkKey(raw));
    (isList(raw) ? lists : single).push(url.href.split("#")[0]);
  }
  return [...single, ...lists].slice(0, max);
}

/** Is it a page that lists the projects ("/projects", "/work/index.html") and not one project's own? */
function isList(/** @type {string} */ url) {
  const m = WORK_PATH.exec(new URL(url).pathname);
  return Boolean(m) && !/[\p{L}\p{N}]/u.test(/** @type {RegExpExecArray} */ (m)[1].replace(/\.html?$/i, "").replace(/^s?\/(?:index|page)\b/i, ""));
}

/** The addresses a page links to, whole. */
function hrefsIn(/** @type {string} */ html, /** @type {string} */ baseUrl) {
  return [...html.matchAll(/<a\b[^>]*?\shref\s*=\s*(?:"([^"]+)"|'([^']+)')/gi)].slice(0, 400).flatMap((m) => {
    try {
      return [new URL((m[1] ?? m[2]).replace(/&amp;/g, "&").trim(), baseUrl).href];
    } catch {
      return [];
    }
  });
}

/** The addresses in a sitemap. */
export function sitemapUrls(/** @type {string} */ xml) {
  return [...String(xml ?? "").matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*(https?:\/\/[^\s<\]]{1,500})/gi)].map((m) => m[1].replace(/&amp;/g, "&")).slice(0, 2000);
}

/** The words of a page without its menu and footer, when the page marks its main part. */
export function mainText(/** @type {string} */ html) {
  const from = html.search(/<main\b/i);
  const to = html.toLowerCase().lastIndexOf("</main");
  const main = from >= 0 && to > from ? visibleText(html.slice(from, to)) : "";
  return main.length >= PAGE_MIN_TEXT ? main : visibleText(html);
}

/** A page's body, or "" when it does not load or is no web page. */
async function bodyOf(/** @type {string} */ url, /** @type {SiteFetcher} */ fetcher, /** @type {number} */ max, /** @type {RegExp} */ type) {
  const got = await fetcher(url, { timeoutMs: LINK_TIMEOUT_MS }).catch(() => null);
  if (!got) return { body: "", finalUrl: url };
  if (got.res.status >= 400 || !type.test(got.res.headers.get("content-type") ?? "text/html")) {
    await got.res.body?.cancel().catch(() => {});
    return { body: "", finalUrl: got.finalUrl };
  }
  return { body: await readCapped(got.res, max).catch(() => ""), finalUrl: got.finalUrl };
}

/**
 * Reads the person's own project pages.
 * @param {{ siteUrl: string, links: string[], homeText: string }} site `links`: every address the first page links to
 * @param {SiteFetcher} fetcher
 * @returns {Promise<{ pages: OwnPage[], unread: string[] }>} `unread`: tried, but nothing could be read from them
 */
export async function readOwnPages({ siteUrl, links, homeText }, fetcher) {
  let known = links;
  let urls = projectPages(known, siteUrl);
  if (urls.filter((u) => !isList(u)).length < MAX_OWN_PAGES) {
    const map = await bodyOf(new URL("/sitemap.xml", siteUrl).href, fetcher, SITEMAP_MAX_BYTES, /xml|text/i);
    known = [...known, ...sitemapUrls(map.body)];
    urls = projectPages(known, siteUrl);
  }
  // Still short: the page that lists the projects links to the rest of them.
  const list = urls.find(isList);
  if (list && urls.filter((u) => !isList(u)).length < MAX_OWN_PAGES) {
    const page = await bodyOf(list, fetcher, PAGE_MAX_BYTES, /html/i);
    urls = projectPages([...known, ...hrefsIn(page.body, page.finalUrl)], siteUrl);
  }
  const got = await Promise.all(urls.map(async (url) => ({ url, ...(await bodyOf(url, fetcher, PAGE_MAX_BYTES, /html/i)) })));
  /** @type {OwnPage[]} */
  const pages = [];
  /** @type {string[]} */
  const unread = [];
  // A site that a script builds can serve its first page's words at every address.
  const seen = new Set([homeText.slice(0, 2000)]);
  for (const g of got) {
    const text = g.body && hostOf(g.finalUrl) === hostOf(siteUrl) ? mainText(g.body) : "";
    if (text.length < PAGE_MIN_TEXT || seen.has(text.slice(0, 2000)) || visibleText(g.body).slice(0, 2000) === homeText.slice(0, 2000)) unread.push(g.url);
    else {
      seen.add(text.slice(0, 2000));
      pages.push({ url: g.url, path: new URL(g.url).pathname, text });
    }
  }
  return { pages, unread };
}
