// Claims on the profile (CLAIMS_ENABLED, lib/claims/flag.mjs;
// components/profile-next/ClaimPanel.tsx), end to end against the production
// build (scripts/test-e2e.sh). Three servers on the same build:
//   the test run's own (every switch on, CLAIMS_ENABLED included): the claim
//     API's rules (looking never opens a claim, someone else's, GitHub
//     Pages at once, the review for a new account and past the limit)
//   CLAIMS_ENABLED alone (TOOLS_ENABLED and GAMES_V2 off, production's
//     switches plus this one): the routes answer, the games stay off, and a
//     headless browser walks every state of the panel on a phone and a wide
//     screen (CLAIM_SHOTS_DIR saves a screenshot of each)
//   everything off (production today): no claim API, no re-check, and the
//     profile links to /claim as before
// The portfolio sites are a local stand-in on the grader's mock port
// (GRADER_TEST_SITE, honoured only in test runs); no request leaves the machine.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { spawn } from "node:child_process";
import { createClient } from "@libsql/client";
import { encode } from "@auth/core/jwt";
import { chromium } from "playwright";
import feed from "../data/feed.json" with { type: "json" };
import { listen } from "./helpers/listen.mjs";
import { sessionCookie, sessionToken } from "./helpers/session.mjs";
import { SESSION_VERSION } from "../lib/session-version.mjs";
import { openClaim, pagesAccount, setClaimStatus } from "../lib/games/claims.mjs";
import { addPending } from "../lib/discovery/sites.mjs";

const BASE = process.env.E2E_BASE_URL;
const DB_URL = process.env.E2E_DB_URL;
const MOCK_PORT = Number(process.env.E2E_GRADER_MOCK_PORT ?? 0);
const skip = !BASE || !DB_URL || !MOCK_PORT;
const built = fs.existsSync(path.join(process.cwd(), ".next", "BUILD_ID"));
const SHOTS = process.env.CLAIM_SHOTS_DIR;
const db = skip ? null : createClient({ url: DB_URL, timeout: 10000 });

// Listed sites no other test claims (each server renders its own: they share the build's page cache).
const WALK_PHONE = feed[1400].url;
const SOMEONE = feed[1401].url;
const REVIEW = feed[1402].url;
const OFF_SITE = feed[1403].url;
const LIMIT = feed[1405].url;
const WALK_WIDE = feed[1406].url;
const REJECTED = feed[1407].url;
const API = feed[1408].url;
// A <login>.github.io site, found by what it is rather than where it sits: the nightly sync inserts
// sites in the list's order, so a fixed index drifts onto another site (the 2026-12-16 sync put
// parkky.vercel.app where parthkaul-bit.github.io had been, and this test failed on its data PR).
const taken = new Set([WALK_PHONE, SOMEONE, REVIEW, OFF_SITE, LIMIT, WALK_WIDE, REJECTED, API]);
const PAGES = feed.slice(1404).map((p) => p.url).find((u) => !taken.has(u) && pagesAccount(u));
const PAGES_LOGIN = PAGES && pagesAccount(PAGES);
const profilePath = (url) => `/p/${encodeURIComponent(url)}`;
const hostOf = (url) => new URL(url).hostname.replace(/^www\./, "");

// The stand-in internet: what each address answers (a verification file once the owner "deploys" it).
const files = new Map();
let mock;
before(async () => {
  if (skip) return;
  mock = http.createServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1").searchParams.get("u") ?? "";
    req.resume();
    req.on("end", () => {
      if (files.has(u)) return res.writeHead(200, { "content-type": "text/plain" }).end(files.get(u));
      if (u && new URL(u).pathname.endsWith(".txt")) return res.writeHead(404, { "content-type": "text/plain" }).end("not here");
      return res.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><html><head><title>Portfolio</title></head><body><h1>Hi</h1></body></html>");
    });
  });
  await listen(mock, MOCK_PORT);
});
const servers = [];
after(() => {
  mock?.close();
  for (const child of servers) {
    try {
      process.kill(-child.pid);
    } catch {}
  }
});

const freePort = () =>
  new Promise((ok, no) => {
    const s = net.createServer();
    s.once("error", no);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });

async function startServer(env) {
  const port = await freePort();
  const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(port)], {
    env: { ...process.env, ...env, PORT: String(port), E2E_BASE_URL: `http://localhost:${port}`, SITE_URL: `http://localhost:${port}` },
    stdio: "ignore",
    detached: true,
  });
  servers.push(child);
  const base = `http://localhost:${port}`;
  for (let i = 0; i < 90; i++) {
    if (await fetch(`${base}/`).then(() => true, () => false)) return base;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error("the server did not start");
}

let ipSeq = 1;
async function call(base, method, p, body, cookie = "") {
  const res = await fetch(`${base}${p}`, {
    method,
    headers: { cookie, origin: base, "cf-connecting-ip": `203.0.113.${ipSeq++ % 250}`, ...(body ? { "content-type": "application/json" } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = res.headers.get("content-type")?.includes("json") ? await res.text() : "";
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
const claimRows = async (url) => Number((await db.execute({ sql: "SELECT COUNT(*) AS n FROM claims WHERE url = ?", args: [url] })).rows[0].n);

/** An email account's session (lib/signin), which claims don't take. */
async function emailCookie() {
  const token = { raterId: "em:Abcdefghijklmnop", login: "owner@example.com", provider: "email", sub: "em:Abcdefghijklmnop", sv: SESSION_VERSION };
  return `authjs.session-token=${await encode({ token, secret: process.env.AUTH_SECRET, salt: "authjs.session-token", maxAge: 3600 })}`;
}

/** The account's verification file, "deployed" on the stand-in site. */
const deploy = (claim) => files.set(claim.file.url, claim.file.content);

// ---------------------------------------------------------------------------
// The API, on the test run's server
// ---------------------------------------------------------------------------

test("looking never opens a claim; Claim it does, and the file proves it; another account then sees someone else's", { skip }, async () => {
  const owner = await sessionCookie({ id: 7701, login: "api-owner" });
  const other = await sessionCookie({ id: 7702, login: "api-other" });
  assert.equal((await call(BASE, "GET", `/api/owner/verify?url=${encodeURIComponent(API)}`)).status, 401, "signed in with GitHub only");
  assert.equal((await call(BASE, "GET", `/api/owner/verify?url=${encodeURIComponent(API)}`, undefined, await emailCookie())).status, 401, "an email account can't claim");
  const look = await call(BASE, "GET", `/api/owner/verify?url=${encodeURIComponent(API)}`, undefined, owner);
  // The review rule's numbers come with every answer (MIN_GITHUB_ACCOUNT_AGE_DAYS is 30 in scripts/test-e2e.sh).
  assert.deepEqual([look.status, look.body], [200, { claim: null, others: false, rules: { minAccountAgeDays: 30, maxVerified: 3 } }]);
  assert.equal(await claimRows(API), 0, "a look opens nothing");

  const start = await call(BASE, "POST", "/api/owner/verify", { url: API, method: "start" }, owner);
  assert.equal(start.status, 200);
  assert.deepEqual([start.body.claim.status, start.body.claim.verified, start.body.claim.review, start.body.others], ["pending", false, null, false]);
  assert.match(start.body.claim.meta.tag, /^<meta name="portfoliorank-verification" content="[A-Za-z0-9_-]+">$/);
  const miss = await call(BASE, "POST", "/api/owner/verify", { url: API, method: "file" }, owner);
  assert.deepEqual([miss.body.claim.status, miss.body.reason], ["pending", "not_found"]);
  deploy(start.body.claim);
  const hit = await call(BASE, "POST", "/api/owner/verify", { url: API, method: "file" }, owner);
  assert.deepEqual([hit.body.claim.status, hit.body.claim.verified, hit.body.claim.method], ["verified", true, "file"]);
  // The owner's re-check and owner tools are open to them.
  assert.deepEqual((await call(BASE, "GET", `/api/recheck?url=${encodeURIComponent(API)}`, undefined, owner)).body, { owner: true, nextAt: null });

  const theirs = await call(BASE, "GET", `/api/owner/verify?url=${encodeURIComponent(API)}`, undefined, other);
  assert.deepEqual([theirs.body.claim, theirs.body.others], [null, true], "someone else's, never whose");
  assert.equal((await call(BASE, "GET", `/api/owner/verify?url=${encodeURIComponent(API)}`, undefined, owner)).body.others, false, "not to the owner");
});

test("your own GitHub Pages site is verified at once; another account's is not", { skip }, async () => {
  assert.ok(PAGES, "the feed lists a <login>.github.io site after index 1404");
  const stranger = await call(BASE, "POST", "/api/owner/verify", { url: PAGES, method: "start" }, await sessionCookie({ id: 7711, login: "someone-else" }));
  assert.equal(stranger.body.claim.status, "pending");
  const mine = await call(BASE, "POST", "/api/owner/verify", { url: PAGES, method: "start" }, await sessionCookie({ id: 7712, login: PAGES_LOGIN }));
  assert.deepEqual([mine.body.claim.status, mine.body.claim.method], ["verified", "github_pages"]);
});

test("a GitHub account younger than MIN_GITHUB_ACCOUNT_AGE_DAYS, or past 3 sites, waits for a review even with proof", { skip }, async () => {
  const young = await sessionCookie({ id: 7721, login: "brand-new", ageDays: 5 });
  const start = await call(BASE, "POST", "/api/owner/verify", { url: REVIEW, method: "start" }, young);
  deploy(start.body.claim);
  const held = await call(BASE, "POST", "/api/owner/verify", { url: REVIEW, method: "file" }, young);
  assert.deepEqual([held.body.claim.status, held.body.claim.verified, held.body.claim.review], ["review", false, "new_account"]);
  // Proving it again changes nothing while it waits; the owner tools stay shut.
  const again = await call(BASE, "POST", "/api/owner/verify", { url: REVIEW, method: "file" }, young);
  assert.equal(again.body.claim.status, "review");
  assert.equal((await call(BASE, "POST", "/api/owner/actions", { url: REVIEW, action: "hide_grade" }, young)).body.error, "account_too_new");
  assert.equal((await call(BASE, "GET", `/api/owner/verify?url=${encodeURIComponent(REVIEW)}`, undefined, await sessionCookie({ id: 7799, login: "x" }))).body.others, false, "a held claim isn't someone else's");

  // An account that already manages 3 sites.
  const now = new Date();
  for (const k of [1, 2, 3]) {
    const c = await openClaim(db, { url: `https://limit-${k}.example`, owner: "gh:7722", login: "busy", token: `tok_busy_${k}_aaaaaaaa`, now });
    await setClaimStatus(db, { claim: c, status: "verified", method: "file", actor: "gh:7722", now });
  }
  const busy = await sessionCookie({ id: 7722, login: "busy" });
  const s2 = await call(BASE, "POST", "/api/owner/verify", { url: LIMIT, method: "start" }, busy);
  deploy(s2.body.claim);
  const over = await call(BASE, "POST", "/api/owner/verify", { url: LIMIT, method: "file" }, busy);
  assert.deepEqual([over.body.claim.status, over.body.claim.review], ["review", "limit"]);
  assert.deepEqual(over.body.rules, { minAccountAgeDays: 30, maxVerified: 3 }, "the numbers the panel says");
});

// ---------------------------------------------------------------------------
// The switches
// ---------------------------------------------------------------------------

let claimsOnly = null;
const claimsServer = async () => (claimsOnly ??= startServer({ CLAIMS_ENABLED: "true", TOOLS_ENABLED: "false", GAMES_V2: "false", RANKING_V2: "false" }));

test("CLAIMS_ENABLED alone: the claim, the re-check and /claim's code flow answer; the games stay off; the profile runs the claim in place", { skip: skip || !built }, async () => {
  const base = await claimsServer();
  const cookie = await sessionCookie({ id: 7731, login: "only-claims" });
  assert.equal((await call(base, "GET", `/api/owner/verify?url=${encodeURIComponent(WALK_PHONE)}`, undefined, cookie)).status, 200);
  assert.equal((await call(base, "GET", `/api/recheck?url=${encodeURIComponent(WALK_PHONE)}`)).status, 200);
  for (const off of ["/api/badges", "/api/stats/live"]) assert.equal((await call(base, "GET", off)).status, 404, `${off} stays behind GAMES_V2`);
  const html = await (await fetch(`${base}${profilePath(WALK_PHONE)}`)).text();
  assert.ok(html.includes('id="pn-claim"'), "the panel");
  assert.ok(html.includes("Sign in with GitHub to claim it right here."));
  assert.ok(!html.includes(`href="/claim?url=${encodeURIComponent(WALK_PHONE)}"`), "no link away to /claim");
  const claim = await (await fetch(`${base}/claim?url=${encodeURIComponent(WALK_PHONE)}`)).text();
  assert.ok(claim.includes("Prove it&#x27;s yours: put a code we give you on your site"), "/claim's code flow");
  const find = await (await fetch(`${base}/claim`)).text();
  assert.ok(find.includes("First prove it&#x27;s yours: put a short code we give you on your site."), "/claim's own introduction says the same");
});

test("CLAIMS_ENABLED with TOOLS_ENABLED off: a discovered site that is not listed can't be claimed; with the tools on it can", { skip: skip || !built }, async () => {
  const base = await claimsServer();
  const url = "https://unlisted-claim-e2e.dev";
  // Known to PortfolioRank (a pending row of the seen-set), not on the list: it has no public page while the tools are off.
  await addPending(db, { url, source: "tools" });
  const cookie = await sessionCookie({ id: 7781, login: "unlisted-claimer" });
  const look = await call(base, "GET", `/api/owner/verify?url=${encodeURIComponent(url)}`, undefined, cookie);
  assert.deepEqual([look.status, look.body?.error], [400, "unknown_portfolio"]);
  const start = await call(base, "POST", "/api/owner/verify", { url, method: "start" }, cookie);
  assert.deepEqual([start.status, start.body?.error], [400, "unknown_portfolio"]);
  assert.equal(await claimRows(url), 0, "no claim opened");
  assert.equal((await fetch(`${base}${profilePath(url)}`)).status, 404, "the same rule as its page");
  // A listed site still answers on the same server.
  assert.equal((await call(base, "GET", `/api/owner/verify?url=${encodeURIComponent(WALK_PHONE)}`, undefined, cookie)).status, 200);
  // With "Add your portfolio" on (the test run's server), the added site has a page and can be claimed.
  const on = await call(BASE, "POST", "/api/owner/verify", { url, method: "start" }, cookie);
  assert.deepEqual([on.status, on.body.claim?.status], [200, "pending"]);
});

test("everything off (production today): no claim API, no re-check, and the profile links to /claim", { skip: skip || !built }, async () => {
  const base = await startServer({ CLAIMS_ENABLED: "false", TOOLS_ENABLED: "false", GAMES_V2: "false", RANKING_V2: "false" });
  const cookie = await sessionCookie({ id: 7741, login: "all-off" });
  assert.equal((await call(base, "GET", `/api/owner/verify?url=${encodeURIComponent(OFF_SITE)}`, undefined, cookie)).status, 404);
  assert.equal((await call(base, "POST", "/api/owner/verify", { url: OFF_SITE, method: "start" }, cookie)).status, 404);
  assert.equal((await call(base, "GET", `/api/recheck?url=${encodeURIComponent(OFF_SITE)}`)).status, 404);
  const html = await (await fetch(`${base}${profilePath(OFF_SITE)}`)).text();
  assert.ok(!html.includes('id="pn-claim"'));
  assert.ok(html.includes(`href="/claim?url=${encodeURIComponent(OFF_SITE)}"`), "the link to /claim");
  assert.ok(html.includes("To claim: sign in with GitHub, then prove it on the claim page."));
  // /claim itself stays open, so an owner can always remove a site.
  assert.equal((await fetch(`${base}/claim?url=${encodeURIComponent(OFF_SITE)}`)).status, 200);
});

// ---------------------------------------------------------------------------
// The panel in a browser, with CLAIMS_ENABLED alone
// ---------------------------------------------------------------------------

async function windowOf(browser, base, width, cookie) {
  const ctx = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 900 }, deviceScaleFactor: 2, reducedMotion: "reduce" });
  await ctx.route((u) => u.origin !== new URL(base).origin, (route) => (route.request().resourceType() === "image" ? route.fulfill({ status: 200, contentType: "image/svg+xml", body: "<svg xmlns='http://www.w3.org/2000/svg' width='4' height='3'/>" }) : route.abort()));
  if (cookie) {
    const [name, value] = cookie.split(/=(.*)/s);
    await ctx.addCookies([{ name, value, url: base }]);
  }
  return ctx;
}

async function snap(page, name) {
  const panel = page.locator("#pn-claim");
  await panel.scrollIntoViewIfNeeded();
  const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.equal(sideways, 0, `no sideways scroll (${name})`);
  const out = await panel.evaluate((el) => {
    const box = el.getBoundingClientRect();
    return [...el.querySelectorAll("*")].filter((n) => {
      const b = n.getBoundingClientRect();
      return b.width > 0 && (b.right > box.right + 1 || b.left < box.left - 1) && getComputedStyle(n).overflowX !== "auto" && !n.closest("pre");
    }).length;
  });
  assert.equal(out, 0, `nothing sticks out of the panel (${name})`);
  if (SHOTS) {
    fs.mkdirSync(SHOTS, { recursive: true });
    await panel.screenshot({ path: path.join(SHOTS, `${name}.png`), animations: "disabled" });
  }
}

const state = (page, name) => page.locator(`#pn-claim[data-claim="${name}"]`).waitFor({ timeout: 20000 });

/** The whole life of a claim, as its owner meets it: signed out, Claim it, a check that misses, the proof, the tools, a removal asked for and withdrawn. */
async function walk(browser, base, width, url, id) {
  const tag = width < 600 ? "phone" : "wide";
  const out = await windowOf(browser, base, width);
  let page = await out.newPage();
  await page.goto(`${base}${profilePath(url)}`, { waitUntil: "load" });
  await state(page, "signed-out");
  assert.equal(await page.locator("#pn-claim button", { hasText: "Claim with GitHub" }).count(), 1);
  await snap(page, `signed-out-${tag}`);
  await out.close();

  const cookie = await sessionCookie({ id, login: `walker-${id}` });
  const ctx = await windowOf(browser, base, width, cookie);
  page = await ctx.newPage();
  await page.goto(`${base}${profilePath(url)}`, { waitUntil: "load" });
  await state(page, "not-claimed");
  await snap(page, `not-claimed-${tag}`);
  await page.getByRole("button", { name: "Claim it" }).click();
  await state(page, "pending");
  const codes = await page.locator("#pn-claim pre").allTextContents();
  assert.equal(codes.length, 2, "the file's code and the meta tag");
  assert.match(codes[1], /^<meta name="portfoliorank-verification" content="([A-Za-z0-9_-]+)">$/);
  await snap(page, `pending-${tag}`);
  await page.getByRole("button", { name: "Verify the file" }).click();
  await page.locator("#pn-claim [role=alert]", { hasText: "We didn't find it yet" }).waitFor();
  assert.equal(await page.locator("#pn-claim h2").textContent(), "Not found yet");
  await snap(page, `failed-${tag}`);

  // The owner deploys the file: the address the panel shows, the code it shows.
  const fileUrl = (await page.locator("#pn-claim pre").first().evaluate((el) => el.parentElement.querySelector("span").textContent)).trim();
  files.set(fileUrl, codes[0]);
  await page.getByRole("button", { name: "Verify the file" }).click();
  await state(page, "verified");
  assert.equal(await page.locator("#pn-claim h2").textContent(), "You own this portfolio");
  assert.equal(await page.getByRole("button", { name: "Check again" }).last().isVisible(), true, "the re-check");
  await snap(page, `verified-${tag}`);

  const hide = page.getByRole("switch", { name: "Hide the report" });
  assert.equal(await hide.getAttribute("aria-checked"), "false");
  await hide.click();
  await page.locator("#pn-claim [role=status]", { hasText: "Hidden." }).waitFor();
  assert.equal(await hide.getAttribute("aria-checked"), "true");
  await snap(page, `hidden-${tag}`);
  await hide.click();
  await page.locator("#pn-claim [role=status]", { hasText: "Shown again." }).waitFor();

  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await state(page, "confirm-remove");
  const go = page.getByRole("button", { name: "Remove my portfolio" });
  assert.equal(await go.isDisabled(), true, "not before the address is typed");
  await page.getByLabel(/to confirm/).fill(hostOf(url));
  await snap(page, `confirm-remove-${tag}`);
  await go.click();
  await state(page, "removal-held");
  await snap(page, `removal-held-${tag}`);
  // A reload finds the same state: it's the server's, not the page's.
  await page.reload({ waitUntil: "load" });
  await state(page, "removal-held");
  await page.getByRole("button", { name: `Keep ${hostOf(url)} listed` }).click();
  await state(page, "verified");
  await ctx.close();
}

test("the panel's states in a browser, on a phone and a wide screen, with CLAIMS_ENABLED alone", { skip: skip || !built }, async () => {
  const base = await claimsServer();
  // Someone else's: another account proved it with the file.
  const theirs = await openClaim(db, { url: SOMEONE, owner: "gh:7751", login: "first-owner", token: "tok_first_owner_aaaaaaaa", now: new Date() });
  await setClaimStatus(db, { claim: theirs, status: "verified", method: "file", actor: "gh:7751", now: new Date() });
  // Rejected: a review found no proof.
  const refused = await openClaim(db, { url: REJECTED, owner: "gh:7752", login: "refused", token: "tok_refused_aaaaaaaa", now: new Date() });
  await setClaimStatus(db, { claim: refused, status: "rejected", method: "manual", note: "no proof", actor: "admin:n8", now: new Date() });
  // Review: a new account proved it.
  const young = await sessionCookie({ id: 7753, login: "new-here", ageDays: 3 });
  const begun = await call(base, "POST", "/api/owner/verify", { url: SOMEONE, method: "start" }, young);
  deploy(begun.body.claim);
  assert.equal((await call(base, "POST", "/api/owner/verify", { url: SOMEONE, method: "file" }, young)).body.claim.review, "new_account");

  const browser = await chromium.launch({ args: ["--mute-audio"] });
  try {
    await walk(browser, base, 390, WALK_PHONE, 7761);
    await walk(browser, base, 1280, WALK_WIDE, 7762);
    for (const width of [390, 1280]) {
      const tag = width < 600 ? "phone" : "wide";
      const look = async (cookie, url, name, says = "") => {
        const ctx = await windowOf(browser, base, width, cookie);
        const page = await ctx.newPage();
        await page.goto(`${base}${profilePath(url)}`, { waitUntil: "load" });
        await state(page, name);
        // The rule's own number (MIN_GITHUB_ACCOUNT_AGE_DAYS), from the answer.
        if (says) assert.ok((await page.locator("#pn-claim").textContent()).includes(says), `${name} says "${says}"`);
        await snap(page, `${name}-${tag}`);
        await ctx.close();
      };
      await look(await emailCookie(), WALK_PHONE, "email");
      await look(await sessionCookie({ id: 7770 + width, login: `visitor-${width}` }), SOMEONE, "someone-else");
      await look(young, SOMEONE, "review", "Your GitHub account is less than 30 days old");
      await look(`authjs.session-token=${await sessionToken({ id: 7752, login: "refused" })}`, REJECTED, "rejected");
    }
  } finally {
    await browser.close();
  }
});
