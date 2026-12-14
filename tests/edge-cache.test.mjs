// The edge cache's rules (worker/edge-cache.ts), offline: which requests may be
// answered from Workers Cache, and which responses may be kept there.
import { test } from "node:test";
import assert from "node:assert/strict";
import { BUILD_HEADER, appRequest, edgeRequest, forEdge, madeBy, mayUseEdgeCache, pathTag, probeAnswer, profileTag, tagsFor, throughEdge, ttlFor } from "../worker/edge-cache.ts";

const HOST = "portfoliorank.dev";
const BASE = `https://${HOST}`;
/** This build's static-files fingerprint. */
const FP = "abc123";

const get = (path, headers = {}) => new Request(`${BASE}${path}`, { headers });
/** The request CachedPages gets from this build's default entrypoint. */
const edge = (path, headers = {}) => edgeRequest(get(path, headers), FP);

test("public pages, sitemap, robots.txt and the share image may be cached", () => {
  for (const path of ["/", "/top", "/top/new", "/browse", "/play", "/play?mode=guess", "/polls", "/how", "/grading", "/p/https%3A%2F%2Fexample.com", "/sitemap.xml", "/robots.txt", "/opengraph-image"]) {
    assert.equal(mayUseEdgeCache(get(path), HOST), true, path);
  }
});

test("the API, grade reports, personal pages and the admin never are", () => {
  for (const path of ["/api/polls", "/api/polls/mine", "/api/leaderboard", "/grade", "/grade/abc", "/me", "/profile", "/settings", "/votes", "/claim", "/admin/images", "/report/print", "/og/x"]) {
    assert.equal(mayUseEdgeCache(get(path), HOST), false, path);
  }
});

test("a visitor with any of PortfolioRank's cookies always reaches the app", () => {
  for (const cookie of [
    "authjs.session-token=x",
    "__Secure-authjs.session-token=x",
    "theme=dark; pr_anon=abc.sig",
    "pr_grades=xyz",
    "pr-faceoff-intro=1",
  ]) {
    assert.equal(mayUseEdgeCache(get("/", { cookie }), HOST), false, cookie);
  }
  assert.equal(mayUseEdgeCache(get("/", { cookie: "cf_clearance=1" }), HOST), true);
});

test("only GET and HEAD on the site's own host, without auth or RSC headers", () => {
  assert.equal(mayUseEdgeCache(new Request(`${BASE}/`, { method: "POST" }), HOST), false);
  assert.equal(mayUseEdgeCache(new Request(`${BASE}/`, { method: "HEAD" }), HOST), true);
  assert.equal(mayUseEdgeCache(new Request("https://staging.portfoliorank.dev/"), HOST), false);
  assert.equal(mayUseEdgeCache(get("/", { authorization: "Bearer x" }), HOST), false);
  assert.equal(mayUseEdgeCache(get("/", { rsc: "1" }), HOST), false);
  assert.equal(mayUseEdgeCache(get("/", { "next-router-prefetch": "1" }), HOST), false);
  assert.equal(mayUseEdgeCache(get("/?_rsc=abc"), HOST), false);
});

test("a 200 without cookies is kept for its path's time; anything else is not", () => {
  const ok = forEdge(edge("/"), new Response("x", { headers: { "Cache-Control": "s-maxage=300" } }), FP);
  assert.equal(ok.headers.get("Cloudflare-CDN-Cache-Control"), "public, max-age=300, stale-while-revalidate=86400");
  assert.equal(ok.headers.get("Cache-Control"), "s-maxage=300");

  assert.equal(ttlFor("/how"), 3600);
  assert.equal(ttlFor("/opengraph-image"), 86400);

  const cookie = forEdge(edge("/"), new Response("x", { headers: { "Set-Cookie": "pr_anon=1" } }), FP);
  assert.equal(cookie.headers.get("Cloudflare-CDN-Cache-Control"), "no-store");
  const missing = forEdge(edge("/p/x"), new Response("x", { status: 404 }), FP);
  assert.equal(missing.headers.get("Cloudflare-CDN-Cache-Control"), "no-store");
  const error = forEdge(edge("/"), new Response("x", { status: 500 }), FP);
  assert.equal(error.headers.get("Cloudflare-CDN-Cache-Control"), "no-store");
});

test("a STALE copy is never kept: Next.js serves it once while it renders the page again", () => {
  for (const path of ["/", "/p/https%3A%2F%2Fexample.com", "/blog/a-post"]) {
    const stale = forEdge(edge(path), new Response("old", { headers: { "x-nextjs-cache": "STALE", "Cache-Control": "s-maxage=2, stale-while-revalidate=2592000" } }), FP);
    assert.equal(stale.headers.get("Cloudflare-CDN-Cache-Control"), "no-store", path);
    assert.equal(stale.headers.get("Cache-Tag"), null, path);
    // A fresh render or a fresh copy is kept as before.
    for (const state of ["MISS", "HIT", "REVALIDATED"]) {
      const fresh = forEdge(edge(path), new Response("new", { headers: { "x-nextjs-cache": state } }), FP);
      assert.match(fresh.headers.get("Cloudflare-CDN-Cache-Control"), /^public, max-age=/, `${path} ${state}`);
    }
  }
});

test("ISR revalidation requests from the queue always reach Next.js", () => {
  const revalidate = new Request(`${BASE}/p/https%3A%2F%2Fexample.com`, { method: "HEAD", headers: { "x-prerender-revalidate": "id", "x-isr": "1" } });
  assert.equal(mayUseEdgeCache(revalidate, HOST), false);
  assert.equal(mayUseEdgeCache(new Request(`${BASE}/p/https%3A%2F%2Fexample.com`, { method: "HEAD" }), HOST), true);
});

test("a build keeps a response only under a key carrying its own fingerprint, and stamps every response", () => {
  // The previous version answering a key the new version chose: nothing is kept.
  const foreign = forEdge(edgeRequest(get("/p/x"), "new000"), new Response("x"), FP);
  assert.equal(foreign.headers.get("Cloudflare-CDN-Cache-Control"), "no-store");
  assert.equal(foreign.headers.get("Cache-Tag"), null);
  assert.equal(foreign.headers.get(BUILD_HEADER), FP);
  assert.equal(madeBy(foreign, FP), true);
  assert.equal(madeBy(foreign, "new000"), false);
  // A key without a fingerprint is no build's.
  assert.equal(forEdge(get("/"), new Response("x"), FP).headers.get("Cloudflare-CDN-Cache-Control"), "no-store");
  // Its own key: kept, stamped, and tagged with its path for a purge of that page alone.
  const own = forEdge(edge("/top?x=1"), new Response("x"), FP);
  assert.match(own.headers.get("Cloudflare-CDN-Cache-Control"), /^public/);
  assert.equal(own.headers.get(BUILD_HEADER), FP);
  assert.equal(own.headers.get("Cache-Tag"), pathTag("/top"));
  assert.match(pathTag("/top"), /^u:[0-9a-f]{8}$/);
  assert.notEqual(pathTag("/top"), pathTag("/"));
});

/**
 * Workers Cache in front of CachedPages, as it behaves with cache.cross_version_cache:
 * one store for every version, keyed by the caller's URL, filled by whichever version
 * answers a miss, purged by tag.
 */
function workersCache() {
  const store = new Map();
  const kept = [];
  let answering;
  const cached = {
    async fetch(request) {
      const hit = store.get(request.url);
      if (hit) return hit.clone();
      const response = await answering(request);
      if (/^public/.test(response.headers.get("Cloudflare-CDN-Cache-Control") ?? "")) {
        store.set(request.url, response.clone());
        kept.push(request.url);
      }
      return response;
    },
    async purgeTags(tags) {
      for (const [key, response] of store) {
        if ((response.headers.get("Cache-Tag") ?? "").split(",").some((t) => tags.includes(t))) store.delete(key);
      }
      return true;
    },
  };
  return { cached, store, kept, answeredBy: (version) => (answering = version) };
}

/** A build's app: its page links its own stylesheet; its ISR copy of the page is STALE when `stale`. */
const page = (css, { stale = false } = {}) =>
  new Response(`<link rel="stylesheet" href="/_next/static/chunks/${css}.css">`, {
    headers: { "Content-Type": "text/html", "x-nextjs-cache": stale ? "STALE" : "MISS" },
  });
/** CachedPages of a build with this fix. */
const fixedVersion = (fp, css, opts) => async (request) => forEdge(request, page(css, opts), fp);
/** CachedPages of a build before it (v0.13.0 and older): every 200 kept, no stamp, no fingerprint check. */
const unfixedVersion = (css, opts) => async (request) => {
  const response = page(css, opts);
  response.headers.set("Cloudflare-CDN-Cache-Control", "public, max-age=86400, stale-while-revalidate=604800");
  response.headers.set("Cache-Tag", tagsFor(new URL(request.url).pathname).join(","));
  return response;
};

/** The default entrypoint of the new build (fingerprint FP, stylesheet "new"). */
async function visit(cache, path, waits) {
  const logs = [];
  const response = await throughEdge(get(path), FP, {
    cached: cache.cached,
    render: async () => page("new"),
    waitUntil: (p) => waits.push(p),
    log: (line) => logs.push(line),
  });
  return { html: await response.text(), logs };
}

test("a deploy: the previous version answering the new key never serves or keeps its page (v0.13.0, 2026-12-01)", async () => {
  // The page it happened to was the redesigned profile, then at /p/<address>/next.
  const path = "/p/http%3A%2F%2Fjuliacodes.com";
  // As on 2026-12-01: the old version, before this fix, answers the new build's key with its STALE render.
  const cache = workersCache();
  cache.answeredBy(unfixedVersion("old", { stale: true }));
  const waits = [];
  const first = await visit(cache, path, waits);
  // The visitor gets the new build's page, never the old stylesheet,
  assert.match(first.html, /new\.css/);
  assert.equal(first.logs[0]?.event, "edge.other_build");
  // and the old copy the cache kept under the new key is purged.
  assert.deepEqual(cache.kept, [`${BASE}${path}?__a=${FP}`]);
  await Promise.all(waits);
  assert.equal(cache.store.size, 0);

  // Once the new version answers, its page is kept and served from the cache.
  cache.answeredBy(fixedVersion(FP, "new"));
  assert.match((await visit(cache, path, waits)).html, /new\.css/);
  assert.equal(cache.store.size, 1);
  let rendered = 0;
  cache.answeredBy(async () => (rendered++, page("never")));
  const hit = await visit(cache, path, waits);
  assert.match(hit.html, /new\.css/);
  assert.equal(rendered, 0, "served from the cache");
  assert.deepEqual(hit.logs, []);
});

test("a later deploy: an old version with this fix keeps nothing under the new key", async () => {
  const cache = workersCache();
  cache.answeredBy(fixedVersion("old000", "old"));
  const waits = [];
  for (const path of ["/", "/p/https%3A%2F%2Fexample.com", "/blog"]) {
    const { html } = await visit(cache, path, waits);
    assert.match(html, /new\.css/, path);
  }
  await Promise.all(waits);
  assert.equal(cache.store.size, 0);
});

test("scanner probes and file-like paths that are not routes get a small, briefly cached 404", async () => {
  for (const path of [
    "/.env", "/.git/config", "/.claude/settings.json", "/wp-login.php", "/x/info.php",
    "/config.json", "/.s3cfg", "/secrets.json", "/www.zip", "/terraform.tfvars", "/vercel.json",
    "/backup.sql", "/images/gone.png", "/_next/static/chunks/gone.js", "/api/config.json",
    "/blog/x.zip", "/shot.jpg", "/sitemap.xml.bak", "/sitemap/other.xml", "/sitemap/profiles-0.xml",
    "/api/grade/abc/shot/other.jpg", "/api/grade/abc/shot/hero.png", "/.well-known/.env",
    // The retired grader's screenshots (app/api/grade/[id]/shot) are gone with it.
    "/api/grade/0123456789abcdef/shot/hero.jpg", "/api/grade/0123456789abcdef/shot/mobile.jpg",
    "/.well-known/security.txt", "/favicon.ico",
  ]) {
    const response = probeAnswer(get(path));
    assert.equal(response?.status, 404, path);
    assert.equal(response?.headers.get("Content-Type"), "text/plain; charset=utf-8", path);
    assert.equal(response?.headers.get("Cache-Control"), "public, max-age=60, s-maxage=300", path);
    assert.equal(response?.headers.has("Set-Cookie"), false, path);
    assert.equal(await response?.text(), "Not found", path);
  }
});

test("every real route, dotted or not, is left to the app", () => {
  for (const path of [
    "/", "/top", "/healthz", "/nope", "/blog/some-post", "/blog/media/0123456789abcdef/hero",
    "/api/polls", "/grade/abc", "/_next/image", "/opengraph-image", "/twitter-image",
    "/report/print",
    "/sitemap.xml", "/robots.txt", "/manifest.webmanifest", "/icon.png", "/icon.svg", "/blog/rss.xml",
    "/sitemap/pages.xml", "/sitemap/blog.xml", "/sitemap/profiles-1.xml", "/sitemap/profiles-12.xml",
    "/p/example.com", "/p/https%3A%2F%2Fexample.com", "/favicon/example.com",
    "/shots/0123456789abcdef/hero.jpg",
  ]) {
    assert.equal(probeAnswer(get(path)), null, path);
  }
});

test("profiles and the blog are kept a day, stale for a week, and tagged for purging", () => {
  const url = "https://example.com";
  const profile = forEdge(edge(`/p/${encodeURIComponent(url)}`), new Response("x"), FP);
  assert.equal(profile.headers.get("Cloudflare-CDN-Cache-Control"), "public, max-age=86400, stale-while-revalidate=604800");
  assert.equal(profile.headers.get("Cache-Tag"), `profiles,${profileTag(url)},${pathTag(`/p/${encodeURIComponent(url)}`)}`);
  for (const path of ["/blog", "/blog/a-post", "/blog/tag/react", "/blog/rss.xml"]) {
    assert.equal(mayUseEdgeCache(get(path), HOST), true, path);
    assert.equal(ttlFor(path), 86400, path);
    assert.deepEqual(tagsFor(path), ["blog"], path);
  }
  // Blog images cache themselves; deeper paths and the bare /blog/media are not pages.
  for (const path of ["/blog/media", "/blog/media/abc/hero", "/blog/tag", "/blog/a/b"]) assert.equal(ttlFor(path), 0, path);
  // The short-lived pages keep their five minutes and carry only their path's tag.
  const home = forEdge(edge("/"), new Response("x"), FP);
  assert.equal(home.headers.get("Cache-Tag"), pathTag("/"));
  // A failed render is never kept, so it carries no tag at all.
  assert.equal(forEdge(edge("/p/x"), new Response("x", { status: 500 }), FP).headers.get("Cache-Tag"), null);
});

test("a profile's tag is stable and differs between sites", () => {
  assert.match(profileTag("https://example.com"), /^p:[0-9a-f]{8}$/);
  assert.equal(profileTag("https://example.com"), profileTag("https://example.com"));
  assert.notEqual(profileTag("https://example.com"), profileTag("https://example.org"));
  // An undecodable slug still gets the bulk tag.
  assert.deepEqual(tagsFor("/p/%E0%A4%A"), ["profiles"]);
});

test("the cache key: profiles and the blog drop their query; every key carries the build's static files", () => {
  const key = (path) => new URL(edgeRequest(get(path), "abc123").url);
  assert.equal(key("/p/x?utm_source=hn&a=1").search, "?__a=abc123");
  assert.equal(key("/blog/a-post?ref=x").search, "?__a=abc123");
  // Other pages keep theirs: /play?mode=guess is a different page.
  assert.equal(key("/play?mode=guess").searchParams.get("mode"), "guess");
  assert.equal(key("/play?mode=guess").searchParams.get("__a"), "abc123");
  // Inside CachedPages the app sees the address without the fingerprint.
  assert.equal(appRequest(edgeRequest(get("/play?mode=guess"), "abc123")).url, `${BASE}/play?mode=guess`);
  assert.equal(appRequest(edgeRequest(get("/p/x?utm=1"), "abc123")).url, `${BASE}/p/x`);
});

test("share images are made once per change: kept like their page, tagged with it, their ?hash ignored", () => {
  const url = "https://example.com";
  const slug = encodeURIComponent(url);
  for (const path of [`/p/${slug}/opengraph-image`, `/p/${slug}/twitter-image`]) {
    assert.equal(mayUseEdgeCache(get(`${path}?c399de7409d3d8cb`), HOST), true, path);
    assert.equal(ttlFor(path), 86400, path);
    assert.deepEqual(tagsFor(path), ["profiles", profileTag(url)], path);
    assert.equal(new URL(edgeRequest(get(`${path}?c399de7409d3d8cb`), "abc").url).search, "?__a=abc");
  }
  for (const path of ["/blog/a-post/opengraph-image", "/blog/a-post/twitter-image"]) {
    assert.equal(ttlFor(path), 86400, path);
    assert.deepEqual(tagsFor(path), ["blog"], path);
  }
  assert.equal(ttlFor("/twitter-image"), 86400);
  // A profile's share card (app/p/[slug]/card) carries its site's tag, so its purge reaches it.
  assert.equal(ttlFor(`/p/${slug}/card`), 86400);
  assert.deepEqual(tagsFor(`/p/${slug}/card`), ["profiles", profileTag(url)]);
  // Grade reports' images stay private and uncached; other deeper paths are not pages.
  for (const path of ["/grade/abc/opengraph-image", "/og/p", "/og/x", "/blog/a/b"]) assert.equal(ttlFor(path), 0, path);
});

test("a profile's encoded and readable addresses, and its share image, carry one tag: the one its purge sends", () => {
  const forms = {
    "https://janedoe.dev": ["/p/https%3A%2F%2Fjanedoe.dev", "/p/janedoe.dev", "/og/p/janedoe.dev", "/p/https%3A%2F%2Fjanedoe.dev/opengraph-image"],
    "https://www.Jane.github.io/Portfolio/": ["/p/https%3A%2F%2Fwww.Jane.github.io%2FPortfolio%2F", "/p/jane.github.io/Portfolio", "/og/p/jane.github.io/Portfolio"],
    "http://caf%C3%A9.example/caf%C3%A9": ["/p/http%3A%2F%2Fcaf%25C3%25A9.example%2Fcaf%25C3%25A9", "/p/caf%C3%A9.example/caf%C3%A9"],
  };
  for (const [url, paths] of Object.entries(forms)) {
    for (const path of paths) {
      assert.equal(ttlFor(path), 86400, path);
      assert.equal(mayUseEdgeCache(get(path), HOST), true, path);
      assert.deepEqual(tagsFor(path), ["profiles", profileTag(url)], path);
    }
  }
  // The scheme, www, the case and a trailing slash don't make a different site.
  assert.equal(profileTag("http://www.example.com/"), profileTag("https://example.com"));
  assert.notEqual(profileTag("https://example.com/a"), profileTag("https://example.com"));
  // The sitemap index's parts are kept like the index, an hour; nothing else under /sitemap is.
  for (const path of ["/sitemap/pages.xml", "/sitemap/blog.xml", "/sitemap/profiles-12.xml"]) {
    assert.equal(ttlFor(path), 3600, path);
    assert.deepEqual(tagsFor(path), [], path);
  }
  for (const path of ["/sitemap", "/sitemap/a/b.xml", "/sitemap/x.txt"]) assert.equal(ttlFor(path), 0, path);
  // A readable address keeps its query out of the key like any profile.
  assert.equal(new URL(edgeRequest(get("/p/jane.github.io/portfolio?ref=x"), "abc").url).search, "?__a=abc");
});
