// How the app names its own copies (worker/app-cache.ts): a profile has one, whatever the
// spelling of its address, under the tag its pages carry at the edge; every other page and
// every saved fetch is kept as OpenNext does it. What visitors get from that is
// tests/profile-changes.test.mjs. Offline, no server.
import { before, test } from "node:test";
import assert from "node:assert/strict";
import { planPrune } from "../scripts/prune-build-cache.mjs";
import { r2, start, visit } from "./helpers/kept-pages.mjs"; // it also lets plain Node load the app's TypeScript

let siteOf, onePerSite, dropProfiles, profileTag, tagsFor, nameOf;
before(async () => {
  await start();
  ({ siteOf, onePerSite, dropProfiles } = await import("../worker/app-cache.ts"));
  ({ profileTag, tagsFor } = await import("../worker/edge-cache.ts"));
  const { getRouteCacheKey } = await import("next/dist/server/lib/route-cache-key.js");
  const { decodePathParams } = await import("next/dist/server/lib/router-utils/decode-path-params.js");
  /** What Next.js calls the page at a path. */
  nameOf = (pathname, sourceRoute = "/p/[slug]/page") => getRouteCacheKey(decodePathParams(pathname), { kind: "APP_PAGE", sourceRoute });
});

const JANE = "https://jane.example";

test("a profile's copy has the tag its pages carry at the edge, however its address is written", () => {
  for (const url of [
    JANE, `${JANE}/`, "http://www.jane.example", "jane.example", "https://jane.example:8080/",
    `${JANE}/Work/`, `${JANE}/~jane/`, `${JANE}/%7Ejane/`, `${JANE}/a%20b`, `${JANE}/a+b`, `${JANE}/a%2Fb`, `${JANE}/a%5Cb`, `${JANE}/a%3Fb%23c`, `${JANE}/100%25`,
    `${JANE}/?page=1&q=a%3Fb#top`, `${JANE}/#/home`, `${JANE}/m\u00fcnchen`, "https://xn--mnchen-3ya.example/",
  ]) {
    const pathname = `/p/${encodeURIComponent(url)}`;
    assert.equal(siteOf(nameOf(pathname)), tagsFor(pathname)[1], url);
    assert.equal(siteOf(nameOf(pathname)), profileTag(url.includes("//") ? url : `https://${url}`), url);
  }
});

test("no other page is taken for a profile", () => {
  assert.equal(siteOf(nameOf("/top", "/top/page")), null);
  assert.equal(siteOf(nameOf("/", "/page")), null);
  assert.equal(siteOf(nameOf("/blog/p", "/blog/[slug]/page")), null);
  assert.equal(siteOf("/p/https:%2F%2Fjane.example"), null, "not a name Next.js gives a page");
  assert.equal(siteOf("5f4dcc3b5aa765d61d8327deb882cf99"), null, "a saved fetch");
});

/** A store that keeps everything and notes what it was asked. */
function noting() {
  const kept = new Map();
  const asked = [];
  const note = (what, key, type) => asked.push([what, key, type].filter(Boolean).join(" "));
  return {
    kept, asked, name: "cf-r2-incremental-cache",
    async get(key, type) { note("get", key, type); return kept.has(key) ? { value: kept.get(key), lastModified: 1 } : null; },
    async set(key, value, type) { note("set", key, type); kept.set(key, value); },
    async delete(key) { note("delete", key); kept.delete(key); },
  };
}

test("profiles go to their own store, everything else to the others'", async () => {
  const [profiles, others] = [noting(), noting()];
  const cache = onePerSite(profiles, others);
  assert.equal(cache.name, profiles.name, "the deploy looks for this name (open-next.config.ts)");
  const jane = nameOf(`/p/${encodeURIComponent(JANE)}`);
  const top = nameOf("/top", "/top/page");
  for (const [key, type] of [[jane, "cache"], [top, "cache"], [jane, "fetch"], ["a-hash", "fetch"], ["a-hash", "composable"]]) {
    await cache.set(key, { type: "app" }, type);
    await cache.get(key, type);
  }
  await cache.delete(jane);
  await cache.delete(top);
  const tag = profileTag(JANE);
  assert.deepEqual(profiles.asked, [`set ${tag} cache`, `get ${tag} cache`, `delete ${tag}`]);
  assert.deepEqual(others.asked, [`set ${top} cache`, `get ${top} cache`, `set ${jane} fetch`, `get ${jane} fetch`, "set a-hash fetch", "get a-hash fetch", "set a-hash composable", "get a-hash composable", `delete ${top}`]);
});

test("a copy answers only for the address it was made for: two spellings can show different results", async () => {
  const cache = onePerSite(noting(), noting());
  const [plain, slash] = [JANE, `${JANE}/`].map((url) => nameOf(`/p/${encodeURIComponent(url)}`));
  await cache.set(plain, { type: "app", html: "plain" }, "cache");
  assert.equal((await cache.get(plain, "cache")).value.html, "plain");
  assert.equal(await cache.get(slash, "cache"), null);
  await cache.set(slash, { type: "app", html: "slash" }, "cache");
  assert.equal((await cache.get(slash, "cache")).value.html, "slash");
  assert.equal(await cache.get(plain, "cache"), null, "the site has one copy");
});

test("dropping a profile finds what the store kept, under a name the clean-up of old builds knows", async () => {
  r2.objects.clear();
  await visit(JANE);
  assert.equal(r2.objects.size, 1);
  const objects = [...r2.objects.keys()].map((key) => ({ key, size: "1", last_modified: "2026-12-01T12:00:00.000Z" }));
  assert.deepEqual(planPrune(objects, "build-1").kept, ["build-1"]);
  const asked = [];
  const bucket = { delete: async (names) => asked.push(names) };
  assert.equal(await dropProfiles({ NEXT_INC_CACHE_R2_BUCKET: bucket }, ["profiles", profileTag(JANE), "u:12345678"]), true);
  assert.deepEqual(asked, [[...r2.objects.keys()]], "one call, that one name");
  assert.equal(await dropProfiles({ NEXT_INC_CACHE_R2_BUCKET: bucket }, ["blog"]), true);
  assert.equal(asked.length, 1, "nothing to drop, nothing asked");
  assert.equal(await dropProfiles({}, [profileTag(JANE)]), false, "no bucket: never passes for done");
});
