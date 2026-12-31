// One list of free hosts (lib/free-hosts.mjs): the polish check and the
// measured facts give the same answer for every host on it, and nobody keeps a
// list of their own again. Every page here is made up.
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { FREE_HOSTS, FREE_NAMES, PAGE_HOSTS, isFreeHost } from "../lib/free-hosts.mjs";
import { CHECK_POINTS, checkPoints, checkShares } from "../lib/check-points.mjs";
import { measureFacts } from "../pipeline/facts.mjs";
import { registrableDomain } from "../pipeline/health.mjs";
import { siteOf } from "../pipeline/cookie-check.mjs";

// "@/lib/x" as the app writes it: the file from the top folder, a .ts file when no ending is given.
registerHooks({
  resolve(specifier, context, next) {
    if (!specifier.startsWith("@/")) return next(specifier, context);
    const url = new URL(`../${specifier.slice(2)}`, import.meta.url);
    return next(existsSync(url) ? url.href : `${url.href}.ts`, context);
  },
});
const { inspectPage } = await import("../lib/inspect.ts");

const HTML = "<html><head><title>Ana Ruiz</title></head><body><h1>Ana Ruiz</h1></body></html>";
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** What each of the two checks says about a page at `url`: true for an own domain. */
async function own(url) {
  globalThis.fetch = async (_url, init) => (init.method === "HEAD" ? new Response(null, { status: 404 }) : new Response(HTML, { status: 200, headers: { "content-type": "text/html" } }));
  const polish = await inspectPage(url);
  assert.equal(polish.ok, true, url);
  return { polish: polish.customDomain, facts: measureFacts({ html: HTML, url, finalUrl: url }).own_domain };
}

test("no address on a free host counts as an own domain, in either check", async () => {
  const urls = [...FREE_HOSTS.flatMap((h) => [`https://ana.${h}/`, `https://www.ana.${h}/me`]), ...PAGE_HOSTS.flatMap((h) => [`https://${h}/ana`, `https://www.${h}/ana`])];
  for (const url of urls) assert.deepEqual(await own(url), { polish: false, facts: false }, url);
});

test("a domain of one's own counts in both, also one that only looks like a free host, and a free name as before", async () => {
  for (const url of ["https://ana.dev/", "https://www.ana.dev/", "https://portfolio.ana.dev/", "https://myvercel.app/", "https://ana-github.io/", "https://vercel.app.ana.dev/", ...FREE_NAMES.map((n) => `https://ana.${n}/`)])
    assert.deepEqual(await own(url), { polish: true, facts: true }, url);
});

test("the points: half of them for HTTPS on a free host, all on an own domain", async () => {
  const points = async (url) => {
    const { polish } = await own(url);
    return checkPoints(checkShares({ inspect: { ok: true, https: true, customDomain: polish }, year: 2026 }), {}).items.find((i) => i.id === "domain").points;
  };
  assert.equal(await points("https://ana.dev/"), CHECK_POINTS.domain);
  assert.equal(await points("https://ana.up.railway.app/"), CHECK_POINTS.domain / 2);
});

test("host names are read whatever their case, and nothing is no free host", () => {
  assert.equal(isFreeHost("ANA.Vercel.App."), true);
  for (const h of ["", null, undefined, "app", "vercel.com"]) assert.equal(isFreeHost(h), false, String(h));
});

test("two people on one free host or free name are two sites, for the health check and the cookie check", () => {
  for (const h of [...FREE_HOSTS, ...FREE_NAMES]) {
    assert.equal(registrableDomain(`https://www.ana.${h}/x`), `ana.${h}`);
    assert.equal(siteOf(`www.ana.${h}`), `ana.${h}`);
  }
  // A page host is one site: its www. address is the same one.
  for (const h of PAGE_HOSTS) assert.equal(registrableDomain(`https://www.${h}/ana`), h);
});

test("the list is written down once", () => {
  assert.equal(new Set([...FREE_HOSTS, ...PAGE_HOSTS, ...FREE_NAMES]).size, FREE_HOSTS.length + PAGE_HOSTS.length + FREE_NAMES.length);
  // Which links are somebody's project, and which platforms are never listed, are other questions with lists of their own.
  const other = ["lib/free-hosts.mjs", "pipeline/portfolio-flags.mjs", "pipeline/discovery/check.mjs", "pipeline/discovery/normalize.mjs"];
  const files = ["lib", "pipeline", "app", "components", "worker"].flatMap((dir) => readdirSync(dir, { recursive: true }).map((f) => path.join(dir, String(f)))).filter((f) => /\.(mjs|ts|tsx)$/.test(f) && !other.includes(f));
  assert.ok(files.length > 100);
  for (const f of files) {
    const code = readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "").replaceAll("\\.", ".");
    // One line or a run of short ones with several of them is a list.
    const named = FREE_HOSTS.filter((h) => new RegExp(`["'|(]${h.replaceAll(".", "\\.")}["'|)]`).test(code));
    assert.ok(named.length < 6, `${f} has a list of free hosts of its own (${named.join(", ")}): use lib/free-hosts.mjs`);
  }
});
