// The Worker and the app as they run on Cloudflare, with stand-ins for everything that
// keeps a page, for tests of what a visitor gets after a change (tests/profile-changes.test.mjs).
//
// Real: worker/index.ts (both entrypoints and the hourly job), open-next.config.ts,
// the API routes, what a profile shows (lib/profile-next/public.ts), the names Next.js
// gives its pages, and OpenNext's cache handler with the stores the config picks.
// Stand-ins:
//   - the edge: Workers Cache in front of CachedPages, purged by tag;
//   - the app's own copies: the R2 bucket, and the Cache API of each data center;
//   - Next.js itself: a page is answered from its copy for five minutes, then once more
//     while it is made again in the background; a page is one line of text;
//   - the visitor's account, and every other website.
// The database is a throwaway file, and time only moves when a test says so.
import { mock } from "node:test";
import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";

const SITE = "https://portfoliorank.dev";
/** The listed sites: the app gets these in place of data/feed.json. */
export const LISTED = ["ann", "ben", "cho", "dee", "eli", "fay", "gus", "hal", "ida", "jon", "kim"].map((name) => ({ name, url: `https://${name}.example` }));
/** The account that is the site's admin (post `as`). */
export const ADMIN = "gh:9";
export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;

const STUBS = {
  "cloudflare:workers": `
    export class WorkerEntrypoint { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }
    export class WorkflowEntrypoint extends WorkerEntrypoint {}
    export class DurableObject extends WorkerEntrypoint {}`,
  "cloudflare:workflows": "export class NonRetryableError extends Error {}",
  "@sentry/cloudflare": `
    export const withSentry = (_options, handler) => handler;
    export const instrumentWorkflowWithSentry = (_options, workflow) => workflow;
    export const captureException = (e, { tags } = {}) => globalThis.keptPages.failed(tags?.task, e);
    export const setTag = () => {};
    export const withScope = (f) => f({ setTag() {}, setExtra() {} });`,
  "../.open-next/worker.js": "export default { fetch: (...args) => globalThis.keptPages.app(...args) }; export class DOQueueHandler {}",
  "../.open-next/assets-fingerprint.json": 'export default { fingerprint: "build-1" };',
  "@/auth": "export const auth = async () => globalThis.keptPages.session();",
  "next/cache": "export const revalidatePath = (...args) => globalThis.keptPages.revalidatePath(...args);",
  "next/headers": "export const cookies = async () => ({ get() {}, set() {} }); export const headers = async () => new Headers();",
};
// Lets plain Node import the app the way Next does: "@/..." from the repository root,
// extensionless TypeScript, JSON as a default export, and the stubs above.
register(
  "data:text/javascript," +
    encodeURIComponent(`
const root = ${JSON.stringify(new URL("../../", import.meta.url).href)};
const stubs = ${JSON.stringify(STUBS)};
const EXT = ["", ".ts", ".tsx", ".mjs", ".js"];
export async function resolve(specifier, context, next) {
  if (specifier in stubs) return { url: "stub:" + specifier, shortCircuit: true };
  if (specifier === "next/server") return next("next/server.js", context);
  const from = context.parentURL ?? "";
  // OpenNext's own files leave the extension out, too.
  const ours = from.includes("/node_modules/@opennextjs/") || (from.startsWith(root) && !from.includes("/node_modules/"));
  const local = specifier.startsWith("@/") ? root + specifier.slice(2) : ours && /^\\.\\.?\\//.test(specifier) ? new URL(specifier, from).href : null;
  if (!local) return next(specifier, context);
  let last;
  for (const ext of EXT) {
    try {
      return await next(local + ext, context);
    } catch (e) {
      last = e;
    }
  }
  throw last;
}
export async function load(url, context, next) {
  if (url.startsWith("stub:")) return { format: "module", source: stubs[url.slice(5)], shortCircuit: true };
  if (url.endsWith("/data/feed.json")) return { format: "module", source: "export default " + ${JSON.stringify(JSON.stringify(LISTED))}, shortCircuit: true };
  if (!url.endsWith(".json") || url.includes("/node_modules/")) return next(url, context);
  const r = await next(url, { ...context, format: "json", importAttributes: { type: "json" } });
  return { format: "module", source: "export default " + String(r.source), shortCircuit: true };
}`)
);

Object.assign(process.env, {
  LOCAL_DB_FILE: path.join(fs.mkdtempSync(path.join(os.tmpdir(), "kept-pages-")), "db.sqlite"),
  ADMIN_GITHUB_ID: ADMIN.replace("gh:", ""),
  AUTH_SECRET: "a secret for the tests",
  OPEN_NEXT_BUILD_ID: "build-1",
  SITE_URL: SITE,
  TOOLS_ENABLED: "true",
  CLAIMS_ENABLED: "true",
});
for (const name of ["TURSO_DATABASE_URL", "SITE_ENV", "TURNSTILE_SECRET_KEY", "PSI_API_KEY"]) delete process.env[name];

// ---------------------------------------------------------------------------
// Who asks, and from where

const context = new AsyncLocalStorage();
Object.defineProperty(globalThis, Symbol.for("__cloudflare-context__"), { get: () => context.getStore()?.cloudflare });
/** What a request leaves for after its answer (ctx.waitUntil) just goes on; settled() gives it the time. */
const waitUntil = (promise) => void Promise.resolve(promise).catch(() => {});

// ---------------------------------------------------------------------------
// What keeps a page

/** What a test has happen in the middle of a purge: before each of its steps. */
export const purging = { step: async () => {} };

/** The app's bucket (NEXT_INC_CACHE_R2_BUCKET): name -> { body, uploaded }. `refuse`: the next deletes that fail. */
export const r2 = { objects: new Map(), refuse: 0 };
const bucket = {
  async get(name) {
    const o = r2.objects.get(name);
    return o ? { json: async () => JSON.parse(o.body), uploaded: new Date(o.uploaded) } : null;
  },
  async put(name, body) {
    r2.objects.set(name, { body, uploaded: Date.now() });
  },
  async delete(names) {
    await purging.step();
    if (r2.refuse > 0 && r2.refuse--) throw new Error("R2 is unavailable");
    for (const name of [names].flat()) r2.objects.delete(name);
  },
};

/** The Cache API, one per data center: "<place> <address>" -> { response, until }. */
const regional = new Map();
const nameHere = (request) => `${context.getStore().place} ${String(request?.url ?? request)}`;
const maxAge = (header) => Number(header?.match(/(?:s-maxage|max-age)=(\d+)/)?.[1] ?? 0) * SECOND;
globalThis.caches = {
  open: async () => ({
    async match(request) {
      const hit = regional.get(nameHere(request));
      return hit && Date.now() < hit.until ? hit.response.clone() : undefined;
    },
    async put(request, response) {
      regional.set(nameHere(request), { response, until: Date.now() + maxAge(response.headers.get("cache-control")) });
    },
    delete: async (request) => regional.delete(nameHere(request)),
  }),
};

/**
 * Workers Cache, in front of CachedPages: address -> { response, until }. `refuse`: the next purges it turns away.
 * Left out: the real one's stale-while-revalidate, once a page's day is up.
 */
export const edge = { pages: new Map(), refuse: 0 };
const purge = async ({ tags }) => {
  await purging.step();
  if (edge.refuse > 0 && edge.refuse--) return { success: false };
  for (const [address, { response }] of edge.pages) {
    if ((response.headers.get("cache-tag") ?? "").split(",").some((tag) => tags.includes(tag))) edge.pages.delete(address);
  }
  return { success: true };
};
const entrypoint = () => new worker.CachedPages({ cache: { purge }, waitUntil, exports }, env);
const exports = {
  CachedPages: {
    async fetch(request) {
      const hit = edge.pages.get(request.url);
      if (hit && Date.now() < hit.until) return hit.response.clone();
      const response = await entrypoint().fetch(request);
      const until = Date.now() + maxAge(response.headers.get("cloudflare-cdn-cache-control"));
      if (until > Date.now()) edge.pages.set(request.url, { response: response.clone(), until });
      return response;
    },
    purgeTags: (tags) => entrypoint().purgeTags(tags),
  },
};
const env = { SITE_URL: SITE, AUTH_SECRET: process.env.AUTH_SECRET, NEXT_INC_CACHE_R2_BUCKET: bucket };

// ---------------------------------------------------------------------------
// The app

const ROUTES = ["/api/owner/actions", "/api/admin/removals", "/api/recheck", "/api/add", "/api/internal/revalidate-profiles"];
/** What the app logged, and the hourly tasks that failed. */
export const logs = [];
/** How many times a profile page was made. */
export const made = { pages: 0 };
let worker, next, cacheHandler, claims, database;
/** Set by a test to hold a page's data back: every read has been made, the page is not. */
let hold = null;

/** What the page of a profile says: nothing found, or what its owner lets it show. */
async function render(key, pathname) {
  const p = await next.loadPublicProfile(decodeURIComponent(pathname.slice("/p/".length)));
  made.pages++;
  if (hold) await hold;
  const text = !p ? "not found" : p.hideGrade ? "report hidden" : `report: ${p.saved.quick?.title ?? "no title yet"}`;
  const value = { kind: "APP_PAGE", html: text, status: p ? 200 : 404, headers: {} };
  await cacheHandler.set(key, value, { cacheControl: { revalidate: 300, expire: 31_536_000 } });
  return value;
}

/** A page with ISR, as Next.js answers it: from its copy when there is one, however old, made again when that is over five minutes old. */
async function page(pathname, revalidate) {
  const key = next.getRouteCacheKey(next.decodePathParams(pathname), { kind: "APP_PAGE", sourceRoute: "/p/[slug]/page" });
  const copy = revalidate ? null : await cacheHandler.get(key, { kind: "APP_PAGE" });
  const old = copy && Date.now() - copy.lastModified >= 5 * MINUTE;
  if (old) waitUntil(render(key, pathname));
  const { html, status } = copy?.value ?? (await render(key, pathname));
  return new Response(html, { status, headers: { "x-nextjs-cache": !copy ? "MISS" : old ? "STALE" : "HIT" } });
}

globalThis.keptPages = {
  /** The app's fetch handler (.open-next/worker.js), with the context it is given. */
  app: (request, env, ctx) =>
    context.run({ ...context.getStore(), request, cloudflare: { env, ctx, cf: {} } }, () =>
      globalThis.__openNextAls.run({ pendingPromiseRunner: { add: waitUntil }, writtenTags: new Set() }, async () => {
        const { pathname } = new URL(request.url);
        if (ROUTES.includes(pathname)) return (await import(`../../app${pathname}/route.ts`))[request.method](request);
        return page(pathname, request.headers.has("x-prerender-revalidate"));
      })
    ),
  /** The account whose id the request's session cookie holds. */
  session: () => {
    const id = context.getStore().request.headers.get("cookie")?.match(/authjs\.session-token=([^;]+)/)?.[1];
    return id ? { raterId: id, login: id.replace("gh:", "user-"), accountCreatedAt: "2020-01-01T00:00:00Z" } : null;
  },
  /** Next.js marks the path's tag; what that does is up to the tag cache the config sets up. */
  revalidatePath: (address, type) => waitUntil(cacheHandler.revalidateTag(`_N_T_${address}${type ? `/${type}` : ""}`)),
  failed: (task, e) => logs.push({ event: "task.failed", task, error: String(e?.message ?? e) }),
};

/** Loads it all; call it once, before the tests. */
export async function start() {
  mock.timers.enable({ apis: ["Date", "setTimeout"], now: new Date("2026-12-01T12:00:00Z") });
  mock.method(console, "log", (line) => logs.push(String(line).startsWith("{") ? JSON.parse(line) : line));
  globalThis.fetch = async (input) => {
    const { hostname } = new URL(String(input?.url ?? input));
    const title = sites.get(hostname);
    if (!title) return new Response("", { status: 503 });
    const words = "Projects, and a few words about each of them. ".repeat(30);
    return new Response(`<!doctype html><html lang="en"><head><title>${title}</title></head><body><main><h1>${title}</h1><p>${words}</p></main></body></html>`, { headers: { "content-type": "text/html; charset=utf-8" } });
  };
  const { default: config } = await import("../../open-next.config.ts");
  const { incrementalCache, tagCache, cdnInvalidation } = config.default.override;
  /** What the config sets up, or OpenNext's own stand-in that does nothing where it sets up none. */
  const setUp = async (override, kind) => (typeof override === "function" ? override() : (await import(`@opennextjs/aws/overrides/${kind}/dummy.js`)).default);
  globalThis.openNextConfig = {};
  globalThis.nextVersion = JSON.parse(fs.readFileSync(new URL("../../node_modules/next/package.json", import.meta.url), "utf8")).version;
  globalThis.__openNextAls = new AsyncLocalStorage();
  globalThis.incrementalCache = await incrementalCache();
  globalThis.tagCache = await setUp(tagCache, "tagCache");
  globalThis.cdnInvalidationHandler = await setUp(cdnInvalidation, "cdnInvalidation");
  cacheHandler = new (await import("@opennextjs/aws/adapters/cache.js")).default();
  next = {
    ...(await import("next/dist/server/lib/route-cache-key.js")),
    ...(await import("next/dist/server/lib/router-utils/decode-path-params.js")),
    ...(await import("../../lib/profile-next/public.ts")),
  };
  worker = await import("../../worker/index.ts");
  claims = await import("../../lib/games/claims.mjs");
  database = await import("../../lib/db.ts");
  await database.ensureSchema();
}

/** The app's database, for what a test sets up or changes behind the app's back. */
export const db = () => database.db();

/** Moves the clock, and lets what was waiting for it finish. */
export async function pass(ms) {
  mock.timers.tick(ms);
  await settled();
}
/** Lets the work requests left behind run, except what waits for a later time: nothing here takes longer than a few turns. */
export async function settled() {
  for (let i = 0; i < 20; i++) await new Promise(setImmediate);
}

// ---------------------------------------------------------------------------
// The people

/** Every other website: host -> its title. */
export const sites = new Map();

const ask = (request, place) => context.run({ place }, () => worker.default.fetch(request, env, { waitUntil, exports }));

/** What a visitor gets at a profile: the page's text. `cookie`: one of the site's own, so the page comes from the app. */
export async function visit(url, { from = "Paris", cookie } = {}) {
  const response = await ask(new Request(`${SITE}/p/${encodeURIComponent(url)}`, { headers: cookie ? { cookie } : {} }), from);
  const text = await response.text();
  await settled();
  return text;
}

/** Someone's request to the API, signed in as `as`: the answer's body, which must be a 200. */
export async function post(pathname, body, { as, from = "Paris" } = {}) {
  const headers = { origin: SITE, "content-type": "application/json", "cf-connecting-ip": "203.0.113.7", ...(as ? { cookie: `authjs.session-token=${as}` } : {}) };
  const response = await ask(new Request(`${SITE}${pathname}`, { method: "POST", headers, body: JSON.stringify(body) }), from);
  const answer = await response.json();
  if (response.status !== 200) throw new Error(`${pathname}: ${response.status} ${JSON.stringify(answer)}`);
  await settled();
  return answer;
}

/** The hourly job (wrangler.jsonc triggers.crons), wherever Cloudflare runs it. */
export async function hourlyJob() {
  const { HOURLY_CRON } = await import("../../worker/night.ts");
  await context.run({ place: "Dallas" }, () => worker.default.scheduled({ cron: HOURLY_CRON, scheduledTime: Date.now() }, env, { waitUntil, exports }));
  await settled();
}

/** Makes `owner` the verified owner of a site. */
export async function own(url, owner) {
  const claim = await claims.openClaim(db(), { url, owner, login: owner, token: "a-token-for-the-tests" });
  await claims.setClaimStatus(db(), { claim, status: "verified", method: "file", actor: owner });
}

/** Holds back every page being made from now on, after it has read its data; the function returned lets them go. */
export function holdPages() {
  let release;
  hold = new Promise((done) => (release = done));
  return () => {
    hold = null;
    release();
  };
}
