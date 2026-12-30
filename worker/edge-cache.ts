// The Worker's own edge cache (Workers Cache, https://developers.cloudflare.com/workers/cache/).
//
// The default entrypoint (worker/index.ts) runs on every request and is cheap: it
// decides here whether a request may be answered from the cache, and if so passes it to
// the CachedPages entrypoint, which Cloudflare's cache sits in front of (wrangler.jsonc
// "cache" and "exports"). A hit returns the stored response without running Next.js, so
// it costs no CPU time; a miss renders once and is kept for the next visitor.
//
// Only a short list of public paths may be cached, and only for a visitor who carries
// none of PortfolioRank's own cookies: no Auth.js session, no practice voter (pr_anon),
// no owned grade reports (pr_grades, left by the retired grader), no face-off intro flag. Those visitors may see
// something of their own, so they always reach Next.js. A response is kept only if it is
// a 200 that sets no cookie. POSTs, the API, the admin and every page for
// one person are never cached. Nor is a response Next.js marks STALE (x-nextjs-cache):
// it is the old copy Next.js serves once while it renders the page again in the
// background, and OpenNext asks a CDN to keep it for 2 seconds, not a day. Nor is
// Next.js's own ISR revalidation request (x-prerender-revalidate, sent by the
// revalidation queue): it must reach Next.js, not a cached copy.
//
// Profiles and the blog are kept for a day and served stale for a week while one
// request refreshes them (docs/BOTS-AND-SEO.md: a crawler visits a long-tail page once in
// days, so a five-minute copy almost always missed and re-rendered for 300 to 400 ms of
// CPU). They are purged by tag when their data changes (CachedPages.purgeTags in
// worker/index.ts, lib/edge-purge.ts): a profile when /add or a free tool checks its site
// (once more by the hourly job when that added the site) or its owner hides, shows or
// removes it, every profile after the end-of-day run, the blog when a post is published,
// unpublished or its scheduled time arrives. Their query string is dropped from the key,
// so ?utm_source= and random parameters can't force a render.
//
// Whatever else changes a profile purges it too: a re-check, a site just added, one that
// stopped working or works again. Behind this cache the app keeps a copy of its own, and
// answers many a miss from it (./app-cache.ts), so purging a profile drops that copy first.
//
// The cache is shared across deploys (wrangler.jsonc cache.cross_version_cache) and
// keyed instead by a fingerprint of the build's static files
// (scripts/assets-fingerprint.mjs): a deploy that changes no CSS or JavaScript keeps
// every cached page, and one that does starts fresh, so a cached page never points at a
// stylesheet or script the live version no longer has.
//
// The key alone does not guarantee that: the cache stores whatever CachedPages answers
// under the key the caller chose, and while a deploy rolls out, the call can be answered
// by the previous version. That happened on the v0.13.0 deploy (2026-12-01): for about a
// minute after it reached 100%, the old version answered two calls keyed with the new
// fingerprint, and its STALE v0.12.2 render of /p/<address>/next, whose stylesheet the
// new build no longer has, was kept for a day under the new key. So each side checks:
// CachedPages keeps a response only for a key carrying its own build's fingerprint, and
// stamps every response with it (BUILD_HEADER); the default entrypoint uses a response
// only when the stamp is its own build's, and otherwise renders the page itself and
// purges that path's cached copy (pathTag), so the next visitor refills it.

import { siteKeyOf } from "../lib/grader/url.mjs";

/** Pages with ISR (`export const revalidate = 300`): the same five minutes at the edge. */
const PAGE_TTL_SECONDS = 300;

/** Pages and files that change only with a deploy or a new day's data. */
const SLOW_TTL_SECONDS = 3600;

/** The share image changes only with a deploy. */
const STATIC_TTL_SECONDS = 86_400;

/** After its time, the old copy is still served while one request refreshes it. */
const EDGE_STALE_SECONDS = 86_400;

/** Profiles and the blog: a day, purged by tag when their data changes, */
const LONG_TTL_SECONDS = 86_400;

/** and served stale for a week while one request refreshes them. */
const LONG_STALE_SECONDS = 7 * 86_400;

/** Exact paths -> seconds. */
const CACHEABLE: Record<string, number> = {
  "/": PAGE_TTL_SECONDS,
  "/top": PAGE_TTL_SECONDS,
  "/browse": PAGE_TTL_SECONDS,
  "/play": PAGE_TTL_SECONDS,
  "/polls": PAGE_TTL_SECONDS,
  "/how": SLOW_TTL_SECONDS,
  "/grading": SLOW_TTL_SECONDS,
  "/sitemap.xml": SLOW_TTL_SECONDS,
  "/robots.txt": SLOW_TTL_SECONDS,
  "/opengraph-image": STATIC_TTL_SECONDS,
  "/twitter-image": STATIC_TTL_SECONDS,
};

/** Path patterns -> seconds: the leaderboard's views, and the sitemap index's parts (/sitemap/pages.xml, /sitemap/profiles-2.xml). */
const CACHEABLE_PATTERNS: [RegExp, number][] = [
  [/^\/top\/[^/]+$/, PAGE_TTL_SECONDS],
  [/^\/sitemap\/[a-z0-9-]+\.xml$/, SLOW_TTL_SECONDS],
];

/**
 * A profile and the blog's pages (not its media, which caches itself), each with its
 * generated share images: rendering one of those takes 3.6 to 4.7 s of CPU, so it is
 * made once per change and then served from the edge.
 *
 * A profile's address is either form while profiles move to readable addresses
 * (docs/BOTS-AND-SEO.md F1): the encoded one, /p/https%3A%2F%2Fjanedoe.dev, with its
 * images under it, or the readable one, /p/janedoe.dev or /p/jane.github.io/portfolio
 * (more than one segment), with its share image at /og/p/<the same>. Both carry the
 * same tag, so a purge reaches whichever is cached.
 */
const PROFILE = /^\/p\/(.+?)(?:\/(?:opengraph|twitter)-image)?$/;
const PROFILE_IMAGE = /^\/og\/p\/(.+)$/;
/**
 * A profile's share card (app/p/[slug]/card), under the encoded address only (one segment), so it
 * carries its site's tag and its purge reaches it.
 */
const PROFILE_CARD = /^\/p\/([^/]+)\/card$/;
const BLOG = /^\/blog(?:\/rss\.xml|\/tag\/[^/]+|\/(?!media$|tag$)[^/]+(?:\/(?:opengraph|twitter)-image)?)?$/;

/** The tags every profile and every blog page carry, for the bulk purges. */
export const PROFILES_TAG = "profiles";
export const BLOG_TAG = "blog";

/** A profile page or its share image: the profile part of the path, or null. */
const profileSlug = (pathname: string) => (pathname.match(PROFILE_CARD) ??pathname.match(PROFILE) ?? pathname.match(PROFILE_IMAGE))?.[1] ?? null;

/** Profiles and the blog: long-lived, tagged, their query string left out of the key. */
const longLived = (pathname: string) => profileSlug(pathname) !== null || BLOG.test(pathname);

/** FNV-1a, so the Worker can tag a response without async crypto. */
function fnv(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/**
 * A profile's own tag, from its address: a hash of its site key (host without www,
 * path without the trailing slash, lower case; lib/grader/url.mjs siteKeyOf), the part
 * both forms of its page address share. A collision only purges one more page.
 */
export function profileTag(url: string): string {
  let key = url;
  try {
    key = siteKeyOf(url);
  } catch {}
  return `p:${fnv(key)}`;
}

/**
 * The address a profile path stands for: the encoded form decodes to it, the readable
 * one is the site key itself (its scheme doesn't change the tag). Throws on a slug that
 * doesn't decode.
 */
function addressOf(slug: string): string {
  const decoded = slug.split("/").map(decodeURIComponent).join("/");
  return /^https?:\/\//i.test(decoded) ? decoded : `https://${decoded}`;
}

/**
 * Every cached response's tag for its own path (every query of it, every fingerprint), so
 * one page's copy can be purged on its own: the one another build answered.
 */
export function pathTag(pathname: string): string {
  return `u:${fnv(pathname)}`;
}

/** The tags a response for this path carries (none for the short-lived pages). */
export function tagsFor(pathname: string): string[] {
  const slug = profileSlug(pathname);
  if (slug !== null) {
    try {
      return [PROFILES_TAG, profileTag(addressOf(slug))];
    } catch {
      return [PROFILES_TAG];
    }
  }
  return BLOG.test(pathname) ? [BLOG_TAG] : [];
}

/** PortfolioRank's own cookies: a visitor with any of them may see something of their own. */
const PERSONAL_COOKIE = /(?:^|;\s*)(?:__Secure-|__Host-)?(?:authjs\.|next-auth\.|pr_|pr-)/;

/** Seconds the edge may keep this path, or 0 when it is not on the list. */
export function ttlFor(pathname: string): number {
  if (pathname in CACHEABLE) return CACHEABLE[pathname];
  if (longLived(pathname)) return LONG_TTL_SECONDS;
  for (const [pattern, ttl] of CACHEABLE_PATTERNS) if (pattern.test(pathname)) return ttl;
  return 0;
}

/** Whether this request may be answered from the edge cache. */
export function mayUseEdgeCache(request: Request, host: string): boolean {
  if (request.method !== "GET" && request.method !== "HEAD") return false;
  const url = new URL(request.url);
  // The cache key has no host in it, so only the site's own address reads or writes it.
  if (url.hostname !== host) return false;
  if (!ttlFor(url.pathname)) return false;
  if (request.headers.has("authorization")) return false;
  // Client-side navigations ask for the page's RSC payload, not its HTML.
  if (request.headers.has("rsc") || request.headers.has("next-router-prefetch") || url.searchParams.has("_rsc")) {
    return false;
  }
  if (PERSONAL_COOKIE.test(request.headers.get("cookie") ?? "")) return false;
  // The ISR revalidation queue's request (a HEAD from OpenNext's Durable Object) must make
  // Next.js render the page again; a cached copy would answer it and nothing would refresh.
  if (request.headers.has("x-prerender-revalidate")) return false;
  return true;
}

/**
 * The request CachedPages is called with, which is also the cache key: a profile's or
 * the blog's query string dropped, and the build's static-files fingerprint added
 * (`__a`), so pages cached for other CSS or JavaScript are never served.
 */
export function edgeRequest(request: Request, assets: string): Request {
  const url = new URL(request.url);
  if (longLived(url.pathname)) url.search = "";
  url.searchParams.set("__a", assets);
  return new Request(url, request);
}

/** The request the app sees inside CachedPages: the fingerprint taken out again. */
export function appRequest(request: Request): Request {
  const url = new URL(request.url);
  if (!url.searchParams.has("__a")) return request;
  url.searchParams.delete("__a");
  return new Request(url, request);
}

/** The response header naming the build (its static-files fingerprint) that made a page CachedPages answered. */
export const BUILD_HEADER = "X-PR-Assets";

/**
 * The response marked for the edge by the build whose static-files fingerprint is
 * `assets`: kept for its path's time when it is a 200 that sets no cookie, is not a STALE
 * copy, and the request's key carries this same build's fingerprint (a key the previous
 * or the next version chose is not this build's to fill); otherwise never. Tagged for
 * purging and stamped with the build (BUILD_HEADER), stamp included in what the cache
 * keeps. Cloudflare reads Cloudflare-CDN-Cache-Control and strips it, so browsers keep
 * the Cache-Control Next.js sent.
 */
export function forEdge(request: Request, response: Response, assets: string): Response {
  const url = new URL(request.url);
  const { pathname } = url;
  const ttl = ttlFor(pathname);
  const cacheable =
    ttl > 0 &&
    response.status === 200 &&
    !response.headers.has("set-cookie") &&
    response.headers.get("x-nextjs-cache") !== "STALE" &&
    url.searchParams.get("__a") === assets;
  const marked = new Response(response.body, response);
  const stale = longLived(pathname) ? LONG_STALE_SECONDS : EDGE_STALE_SECONDS;
  marked.headers.set("Cloudflare-CDN-Cache-Control", cacheable ? `public, max-age=${ttl}, stale-while-revalidate=${stale}` : "no-store");
  marked.headers.set(BUILD_HEADER, assets);
  if (cacheable) marked.headers.set("Cache-Tag", [...tagsFor(pathname), pathTag(pathname)].join(","));
  return marked;
}

/** Whether a response CachedPages answered (from the cache or not) was made by the build whose fingerprint is `assets`. */
export function madeBy(response: Response, assets: string): boolean {
  return response.headers.get(BUILD_HEADER) === assets;
}

/** When a purge is repeated: every render that was under way when the page changed has ended by then. */
export const PURGE_AGAIN_MS = 10_000;

/**
 * Purges now, and once more in the background after PURGE_AGAIN_MS: a purge reaches only what
 * is already kept, and a page that was being rendered while it changed is kept a moment later.
 * The second is also another try for a first one that failed (Cloudflare takes only a few
 * purges a minute). Answers for the first.
 */
export async function purgeTwice(purge: () => Promise<boolean>, waitUntil: (promise: Promise<unknown>) => void): Promise<boolean> {
  const first = purge();
  waitUntil(new Promise((done) => setTimeout(done, PURGE_AGAIN_MS)).then(purge).catch(() => false));
  return first;
}

type ThroughEdge = {
  /** The CachedPages entrypoint (ctx.exports), the cache in front of its fetch. */
  cached: { fetch(request: Request): Promise<Response>; purgeTags(tags: string[]): Promise<boolean> };
  /** This build's app, uncached. */
  render: () => Promise<Response>;
  waitUntil: (promise: Promise<unknown>) => void;
  log: (line: Record<string, unknown>) => void;
};

/**
 * A cacheable request (mayUseEdgeCache) from the default entrypoint of the build whose
 * fingerprint is `assets`: CachedPages' answer when this build made it; otherwise
 * (another version answered while a deploy rolled out, or its copy was kept) this
 * build's own render, uncached, and that path's cached copy purged in the background
 * (with its profile's or the blog's other pages when it carries such a tag: one more
 * render each, only in a deploy's first minute).
 */
export async function throughEdge(request: Request, assets: string, { cached, render, waitUntil, log }: ThroughEdge): Promise<Response> {
  const response = await cached.fetch(edgeRequest(request, assets));
  if (madeBy(response, assets)) return response;
  // Not awaited: a body whose stream is shared (teed) settles its cancel only with the other reader's.
  response.body?.cancel().catch(() => {});
  const { pathname } = new URL(request.url);
  log({ event: "edge.other_build", path: pathname, build: response.headers.get(BUILD_HEADER), ours: assets });
  // The path's own tag, and its profile or blog tag: copies kept before pathTag existed carry only those.
  waitUntil(
    cached.purgeTags([...tagsFor(pathname), pathTag(pathname)]).then(
      (ok) => (ok ? undefined : log({ event: "edge.purge_failed", where: "other-build", error: "purge refused" })),
      (e) => log({ event: "edge.purge_failed", where: "other-build", error: String((e as Error)?.message ?? e).slice(0, 200) })
    )
  );
  return render();
}

/** Scanners probing for /.env, /.git/config, /.claude/settings.json, /wp-admin and *.php. */
const PROBE = /^\/(?:\.(?!well-known\/)|wp-|.*\.php$)/i;

/** The routes and files whose paths contain a dot (app/, public/). */
const DOTTED_ROUTES = new Set([
  "/sitemap.xml",
  "/robots.txt",
  "/manifest.webmanifest",
  "/icon.png",
  "/icon.svg",
  "/blog/rss.xml",
]);

/** Dotted routes with a variable part: the sitemap's parts. */
const DOTTED_PATTERNS = [
  /^\/sitemap\/(?:pages|blog|profiles-[1-9]\d{0,3})\.xml$/, // app/sitemap/[part], lib/sitemaps.mjs parsePart
];

/**
 * Routes whose own paths hold a dot: /p/<site address, as in /p/example.com>,
 * /favicon/<domain> and /shots/<key>/<file>.jpg (worker/assets.ts).
 */
const DOTTED_PREFIXES = ["/p/", "/favicon/", "/shots/"];

/**
 * A file-like path (a dot in any segment) that is not a known route. Static
 * files (public/, /_next/static) are served before the Worker runs, so one
 * that reaches it is a miss, and Next.js would spend a full render (about
 * 100 to 150 ms of CPU) on the 404 page to say so.
 */
export function isMissingFile(pathname: string): boolean {
  if (!pathname.includes(".")) return false;
  if (DOTTED_ROUTES.has(pathname)) return false;
  if (DOTTED_PREFIXES.some((prefix) => pathname.startsWith(prefix))) return false;
  return !DOTTED_PATTERNS.some((pattern) => pattern.test(pathname));
}

/**
 * A plain 404 for scanner probes and missing files, answered before Next.js, or
 * null for everything else. Small, no cookies, kept briefly by browsers and the edge.
 */
export function probeAnswer(request: Request): Response | null {
  const { pathname } = new URL(request.url);
  if (!PROBE.test(pathname) && !isMissingFile(pathname)) return null;
  return new Response("Not found", {
    status: 404,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=60, s-maxage=300",
    },
  });
}
