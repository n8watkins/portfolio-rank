// An account's presence audit, end to end against the production build
// (scripts/test-e2e.sh), with the presence profile switched on in a second
// server started here (as tests/presence-profile-e2e.test.mjs does).
//
// No model is called and no request leaves the machine: the server plays a
// recorded audit back (PRESENCE_AUDIT_FIXTURE, tests/fixtures/presence-audit-run:
// a real audit's state and capture, with every name, address and picture
// replaced). Everything around the model runs for real: the routes, the job
// and its rows, the capture store, the result, the page.
//
// PRESENCE_SHOTS_DIR saves a screenshot of each state.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createClient } from "@libsql/client";
import { chromium } from "playwright";
import { sessionCookie, sessionToken } from "./helpers/session.mjs";
import { makeJpeg } from "./helpers/presence-files.mjs";
import { folderStore } from "../lib/presence/audit/artifacts.mjs";
import { installCapture } from "../lib/presence/audit/fixture.mjs";
import { addressHash } from "../lib/email/gate.mjs";
import { AUDITS_PER_DAY, newAuditId } from "../lib/presence/audit/jobs.mjs";
import { putFile } from "./helpers/presence-upload.mjs";

const OFF = process.env.E2E_BASE_URL;
const DB_URL = process.env.E2E_DB_URL;
const skip = !OFF || !DB_URL;
const SHOTS = process.env.PRESENCE_SHOTS_DIR;
const db = skip ? null : createClient({ url: DB_URL, timeout: 10000 });
const FILES_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "presence-audit-files-"));
const FIXTURE = path.resolve("tests/fixtures/presence-audit-run");
const RECORDED = JSON.parse(fs.readFileSync(path.join(FIXTURE, "state.json"), "utf8"));
/** Long enough between steps for a page to be seen narrating, short enough for a test. */
const STEP_MS = 300;

let ON;
let server;
const freePort = () =>
  new Promise((ok, no) => {
    const s = net.createServer();
    s.once("error", no);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });

before(async () => {
  if (skip) return;
  const port = await freePort();
  ON = `http://localhost:${port}`;
  server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(port)], {
    env: { ...process.env, PRESENCE_PROFILE_ENABLED: "true", PRESENCE_OPEN: "true", PRESENCE_TEST_FILES_DIR: FILES_DIR, PRESENCE_AUDIT_FIXTURE: FIXTURE, PRESENCE_AUDIT_FIXTURE_STEP_MS: String(STEP_MS), PORT: String(port), E2E_BASE_URL: ON, SITE_URL: ON },
    stdio: "ignore",
    detached: true,
  });
  for (let i = 0; i < 90; i++) {
    if (await fetch(`${ON}/`).then(() => true, () => false)) {
      // The first read of an account's audits creates the tables, so the tests may look at them directly.
      await api("GET", "/api/presence/audit", undefined, await sessionCookie({ id: 8840, login: "audit-setup" }));
      return;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error("the server with the presence profile on did not start");
});
// The site's limit of audits a day is all accounts' together: each test here gets a fresh day.
beforeEach(async () => {
  if (!skip) await db.execute("DELETE FROM presence_audit_spend");
});
after(() => {
  try {
    if (server) process.kill(-server.pid);
  } catch {}
  fs.rmSync(FILES_DIR, { recursive: true, force: true });
});

async function api(method, p, body, cookie = "", { base = ON, origin = base } = {}) {
  const res = await fetch(`${base}${p}`, {
    method,
    headers: { cookie, ...(origin ? { origin } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = res.headers.get("content-type")?.includes("json") ? await res.text() : "";
  return { status: res.status, body: raw ? JSON.parse(raw) : null, headers: res.headers, res };
}
const SITES = [
  { kind: "site", url: "https://ada.example" },
  { kind: "site", url: "https://lab.example" },
];
/** A signed-in account with a profile worth auditing. */
async function account(id, login) {
  const cookie = await sessionCookie({ id, login });
  const saved = await api("PATCH", "/api/presence/profile", { displayName: "Ada Lovelace", links: SITES, linkedinGoal: "full_time", targetRoles: ["Full-stack developer"] }, cookie);
  assert.equal(saved.status, 200);
  return cookie;
}
/** Polls the status until no audit is running, and returns the last status. */
async function settled(cookie, { timeoutMs = 120_000 } = {}) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const { body } = await api("GET", "/api/presence/audit", undefined, cookie);
    if (!body.running) return body;
    if (Date.now() > until) throw new Error("the audit did not finish");
    await new Promise((r) => setTimeout(r, 150));
  }
}
const auditRows = async (raterId) => (await db.execute({ sql: "SELECT id, status, score, surfaces, lease, state FROM presence_audits WHERE rater_id = ? ORDER BY created_at", args: [raterId] })).rows;

// ---------------------------------------------------------------------------
// The routes
// ---------------------------------------------------------------------------

test("switch off: the audit's routes do not exist", { skip }, async () => {
  const cookie = await sessionCookie({ id: 8841, login: "audit-off" });
  assert.equal((await api("GET", "/api/presence/audit", undefined, cookie, { base: OFF })).status, 404);
  assert.equal((await api("POST", "/api/presence/audit", undefined, cookie, { base: OFF })).status, 404);
  assert.equal((await api("GET", "/api/presence/audit/shots/aaaaaaaaaaaaaaaaaaaaaa/site-desktop-top", undefined, cookie, { base: OFF })).status, 404);
  assert.equal(Number((await db.execute("SELECT COUNT(*) AS n FROM presence_audits WHERE rater_id = 'gh:8841'")).rows[0].n), 0);
});

test("who may start an audit: a signed-in GitHub account, from this site, with something to audit", { skip }, async () => {
  assert.equal((await api("GET", "/api/presence/audit")).status, 401);
  assert.equal((await api("POST", "/api/presence/audit")).status, 401);
  const cookie = await account(8842, "audit-rules");
  const cross = await api("POST", "/api/presence/audit", undefined, cookie, { origin: "https://evil.example" });
  assert.deepEqual([cross.status, cross.body.error], [403, "bad_origin"]);
  const before = await api("GET", "/api/presence/audit", undefined, cookie);
  assert.equal(before.status, 200);
  assert.match(before.headers.get("cache-control") ?? "", /no-store|private/);
  assert.deepEqual(before.body, { running: null, result: null, changes: null, failed: null, history: [], limit: { used: 0, cap: AUDITS_PER_DAY } });
  assert.deepEqual(await auditRows("gh:8842"), [], "nothing above started one");
});

test("an audit runs outside the request: one at a time, narrated as it goes, stored with its scores, and capped per day", { skip, timeout: 240000 }, async () => {
  const cookie = await account(8843, "audit-runner");
  const stranger = await account(8844, "audit-stranger");

  const started = await api("POST", "/api/presence/audit", undefined, cookie);
  assert.equal(started.status, 202, "the request returns at once; the audit goes on behind it");
  const id = started.body.id;
  assert.match(id, /^[A-Za-z0-9_-]{22}$/);

  // One at a time: a second start is told which audit is running, and is not counted.
  const second = await api("POST", "/api/presence/audit", undefined, cookie);
  assert.deepEqual([second.status, second.body.error, second.body.id], [409, "running", id]);
  assert.match(second.body.message, /already running/);

  // While it runs, a poll gets the steps since the last one it saw, and what each surface has come to so far.
  const first = await api("GET", "/api/presence/audit", undefined, cookie);
  assert.equal(first.body.running?.id, id);
  assert.equal(first.body.result, null);
  assert.equal(first.body.limit.used, 1);
  const seen = [...first.body.running.steps];
  let narrated = false;
  for (let i = 0; i < 400 && !narrated; i++) {
    const next = await api("GET", `/api/presence/audit?after=${seen.at(-1)?.seq ?? -1}`, undefined, cookie);
    if (!next.body.running) break;
    assert.ok(next.body.running.steps.every((s) => s.seq > (seen.at(-1)?.seq ?? -1)), "only steps the page has not seen");
    seen.push(...next.body.running.steps);
    narrated = seen.length >= 8;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.ok(narrated, `the running audit narrated itself (${seen.length} steps seen)`);
  assert.deepEqual(seen.map((s) => s.seq), seen.map((_, i) => seen[0].seq + i), "in order, none twice, none missing");
  assert.ok(seen.some((s) => s.narration), "with a line a person can read");

  const done = await settled(cookie);
  assert.equal(done.failed, null);
  assert.equal(done.result.id, id);
  assert.equal(done.changes, null, "a first audit has nothing to compare with");
  assert.equal(done.history.length, 1);
  assert.equal(done.history[0].score, done.result.overall.score);
  assert.ok(Number.isInteger(done.result.overall.score) && done.result.overall.score > 0 && done.result.overall.score <= 100);
  const read = Object.values(done.result.surfaces).filter((s) => s.status === "read").map((s) => s.id).sort();
  assert.deepEqual(read, Object.values(RECORDED.surfaces).filter((s) => s.status === "read").map((s) => s.id).sort(), "every surface the recorded audit read");
  assert.ok(done.result.fixes.length >= 1 && done.result.fixes.length <= 5, "the top fixes");
  for (const fix of done.result.fixes) {
    assert.ok(fix.title && fix.fix && fix.effort, "a fix says what to do and how long it takes");
    assert.ok(fix.evidence.length >= 1, "and shows its evidence");
    assert.equal(typeof fix.overallGain, "number");
  }
  // The owner's view carries no bill and no raw log.
  assert.ok(!("usage" in done.result) && !("steps" in done.result));
  assert.ok(!JSON.stringify(done.result).includes('"usd"'));

  // The row: done, its scores copied out, its working state and lease gone.
  const [row] = await auditRows("gh:8843");
  assert.deepEqual([row.id, row.status, Number(row.score), row.lease, row.state], [id, "done", done.result.overall.score, null, null]);
  assert.deepEqual(JSON.parse(row.surfaces), Object.fromEntries(Object.values(done.result.surfaces).filter((s) => s.status === "read").map((s) => [s.id, s.score])), "each surface that was read, with its score");
  assert.equal(Number((await db.execute({ sql: "SELECT COUNT(*) AS n FROM presence_audit_steps WHERE audit_id = ?", args: [id] })).rows[0].n), 0, "the live steps are cleared once the result holds them");

  // The capture's pictures: to the owner only, and the same 404 for everyone and everything else.
  assert.ok(done.result.hasShots && done.result.shots.includes("site-desktop-top"));
  const mine = await api("GET", `/api/presence/audit/shots/${id}/site-desktop-top`, undefined, cookie);
  assert.equal(mine.status, 200);
  assert.match(mine.headers.get("content-type"), /^image\//);
  assert.match(mine.headers.get("cache-control"), /^private/);
  assert.equal(mine.headers.get("x-robots-tag"), "noindex");
  for (const [who, p] of [
    [stranger, `/api/presence/audit/shots/${id}/site-desktop-top`],
    ["", `/api/presence/audit/shots/${id}/site-desktop-top`],
    [cookie, `/api/presence/audit/shots/${id}/no-such-picture`],
    [cookie, `/api/presence/audit/shots/${id}/..%2F..%2Fstate`],
    [cookie, "/api/presence/audit/shots/aaaaaaaaaaaaaaaaaaaaaa/site-desktop-top"],
  ]) {
    assert.equal((await api("GET", p, undefined, who)).status, 404, p);
  }
  assert.deepEqual((await api("GET", "/api/presence/audit", undefined, stranger)).body.history, [], "someone else's status shows nothing of this audit");
  // Everything the capture kept is under this audit's own folder of the private store.
  const stored = fs.readdirSync(FILES_DIR).filter((name) => name.includes(id));
  assert.ok(stored.length >= 3, `the capture's files are in the store (${stored.length})`);

  // The second audit of the day says what changed (here: nothing), and the third is the last.
  assert.equal((await api("POST", "/api/presence/audit", undefined, cookie)).status, 202);
  const again = await settled(cookie);
  assert.notEqual(again.result.id, id);
  assert.deepEqual(again.changes.score, { before: done.result.overall.score, now: done.result.overall.score });
  assert.deepEqual(again.changes.verified, [], "no fix is called done while its checks still fail");
  assert.equal(again.history.length, 2);
  assert.equal((await api("POST", "/api/presence/audit", undefined, cookie)).status, 202);
  await settled(cookie);
  const over = await api("POST", "/api/presence/audit", undefined, cookie);
  assert.deepEqual([over.status, over.body.error], [429, "daily_limit"]);
  assert.match(over.body.message, /tomorrow/);
  const status = await api("GET", "/api/presence/audit", undefined, cookie);
  assert.deepEqual(status.body.limit, { used: AUDITS_PER_DAY, cap: AUDITS_PER_DAY });
  assert.equal((await auditRows("gh:8843")).length, AUDITS_PER_DAY, "the refused start left no row");
  // Only the newest two audits keep their screenshots.
  assert.equal((await api("GET", `/api/presence/audit/shots/${id}/site-desktop-top`, undefined, cookie)).status, 404, "the oldest audit's pictures were removed");
  assert.equal(fs.readdirSync(FILES_DIR).filter((name) => name.includes(id)).length, 0);
});

test("an account that has added nothing still has its GitHub to audit, and only that is audited", { skip }, async () => {
  const cookie = await sessionCookie({ id: 8845, login: "audit-bare" });
  const started = await api("POST", "/api/presence/audit", undefined, cookie);
  assert.equal(started.status, 202, "a bare account still has its GitHub profile to audit");
  const done = await settled(cookie);
  assert.equal(done.failed, null);
  assert.equal(done.result.surfaces.github.status, "read");
  assert.deepEqual([done.result.surfaces.site.status, done.result.surfaces.site.score], ["missing", null], "no site was given, so none was audited");
  assert.equal(done.result.hasShots, false, "and no browser was asked for");
});

// ---------------------------------------------------------------------------
// The email when it's ready
// ---------------------------------------------------------------------------

const addressOf = async (id) => (await db.execute({ sql: "SELECT notify_email FROM presence_audits WHERE id = ?", args: [id] })).rows[0]?.notify_email ?? null;
/** Every email to one address, once `n` are there (the last one is sent just after the audit's row says done). */
async function mailTo(to, n) {
  for (let i = 0; ; i++) {
    const { rows } = await db.execute({ sql: "SELECT kind, subject, text FROM email_outbox WHERE to_addr = ? ORDER BY id", args: [to] });
    if (rows.length >= n || i > 40) return rows;
    await new Promise((r) => setTimeout(r, 100));
  }
}

test("an address given with an audit gets one email when it ends, is its owner's alone, and is erased", { skip, timeout: 240000 }, async () => {
  const cookie = await account(8850, "audit-mail");
  const stranger = await account(8851, "audit-mail-stranger");
  const start = (body, who = cookie) => api("POST", "/api/presence/audit", body, who);
  const change = (method, body, who = cookie, options) => api(method, "/api/presence/audit/email", body, who, options);

  // Checked before anything starts.
  for (const email of ["nope", "a@b", "a b@example.com", "a@example.com,b@example.com", "a@example.com\nBcc: b@example.com", 7, { a: 1 }]) {
    const out = await start({ email });
    assert.deepEqual([out.status, out.body.error], [400, "bad_email"], JSON.stringify(email));
  }
  assert.deepEqual(await auditRows("gh:8850"), [], "nothing started");

  const started = await start({ email: "  ada-mail@example.com " });
  assert.equal(started.status, 202);
  const audit = started.body.id;
  assert.equal(await addressOf(audit), "ada-mail@example.com");
  assert.equal((await api("GET", "/api/presence/audit", undefined, cookie)).body.running.email, "ada-mail@example.com", "its owner sees which address it is");

  // Nobody else can read, set or clear it, and it takes a real address from this site.
  assert.ok(!JSON.stringify((await api("GET", "/api/presence/audit", undefined, stranger)).body).includes("ada-mail"));
  assert.equal((await change("PUT", { audit, email: "thief@example.com" }, stranger)).status, 409);
  assert.equal((await change("DELETE", { audit }, stranger)).status, 409);
  assert.equal((await change("PUT", { audit, email: "x@example.com" }, "")).status, 401);
  assert.equal((await change("PUT", { audit, email: "x@example.com" }, cookie, { origin: "https://evil.example" })).status, 403);
  assert.equal((await change("PUT", { audit, email: "nope" })).body.error, "bad_email");
  assert.equal(await addressOf(audit), "ada-mail@example.com", "none of that changed it");

  // Its owner can take it back and give another.
  assert.deepEqual((await change("DELETE", { audit })).body, { email: null });
  assert.equal(await addressOf(audit), null);
  assert.deepEqual((await change("PUT", { audit, email: "ada-second@example.com" })).body, { email: "ada-second@example.com" });

  const done = await settled(cookie);
  const mail = await mailTo("ada-second@example.com", 1);
  assert.equal(mail.length, 1);
  assert.deepEqual([mail[0].kind, mail[0].subject], ["audit-ready", "Your PortfolioRank audit is ready"]);
  assert.ok(mail[0].text.includes(`${ON}/me`));
  assert.ok(!mail[0].text.includes(done.result.headline) && !/score/i.test(mail[0].text), "it says nothing of the result");
  assert.equal(await addressOf(audit), null, "erased");
  assert.equal((await mailTo("ada-mail@example.com", 0)).length, 0, "the address taken back got nothing");
  assert.equal((await change("PUT", { audit, email: "late@example.com" })).body.error, "not_running");
  await settled(cookie);
  assert.equal((await mailTo("ada-second@example.com", 1)).length, 1, "looking again sends nothing");

  // An address that had its emails for the day is refused before anything starts, without saying why.
  const sent = (await db.execute({ sql: "SELECT at, day, kind, to_hash FROM email_sends WHERE to_hash = ?", args: [addressHash("ada-second@example.com")] })).rows;
  assert.equal(sent.length, 1);
  for (let i = 0; i < 2; i++) await db.execute({ sql: "INSERT INTO email_sends (at, day, kind, to_hash, status) VALUES (?, ?, ?, ?, 'sent')", args: [sent[0].at, sent[0].day, sent[0].kind, sent[0].to_hash] });
  const refused = await start({ email: "ada-second@example.com" }, stranger);
  assert.deepEqual([refused.status, refused.body.error], [503, "email_unavailable"]);
  assert.deepEqual(await auditRows("gh:8851"), []);

  // And the switch being off, there is no such route.
  assert.equal((await change("PUT", { audit, email: "x@example.com" }, cookie, { base: OFF })).status, 404);
});

// ---------------------------------------------------------------------------
// The public page
// ---------------------------------------------------------------------------

test("the public page shows the score and the per-surface scores only when the owner ticked each", { skip, timeout: 120000 }, async () => {
  const cookie = await account(8846, "Audit-Public");
  assert.equal((await api("POST", "/api/presence/audit", undefined, cookie)).status, 202);
  const done = await settled(cookie);
  const score = done.result.overall.score;
  const page = async () => {
    const res = await fetch(`${ON}/u/audit-public`);
    return { status: res.status, html: await res.text() };
  };
  const SCORE = /data-testid="public-score"/;
  const SURFACES = /data-testid="public-surfaces"/;

  // Private: no page at all.
  assert.equal((await page()).status, 404);
  // Public with neither ticked: a page, and nothing of the audit on it.
  await api("PATCH", "/api/presence/profile", { visibility: "public" }, cookie);
  let seen = await page();
  assert.equal(seen.status, 200);
  assert.doesNotMatch(seen.html, /public-presence-score|public-score|public-surfaces|Presence score/);
  // The score only.
  await api("PATCH", "/api/presence/profile", { publicScore: true }, cookie);
  seen = await page();
  assert.match(seen.html, SCORE);
  assert.doesNotMatch(seen.html, SURFACES);
  assert.match(seen.html, new RegExp(`data-testid="public-score"[^>]*>(?:<!-- -->)?${score}<`));
  // The surfaces only.
  await api("PATCH", "/api/presence/profile", { publicScore: false, publicSurfaces: true }, cookie);
  seen = await page();
  assert.doesNotMatch(seen.html, SCORE);
  assert.match(seen.html, SURFACES);
  // Both: and still never a finding, a reason, a fix or a picture of the audit.
  await api("PATCH", "/api/presence/profile", { publicScore: true, publicSurfaces: true }, cookie);
  seen = await page();
  assert.match(seen.html, SCORE);
  assert.match(seen.html, SURFACES);
  for (const fix of [...done.result.fixes, ...done.result.alsoWorthDoing]) assert.ok(!seen.html.includes(fix.title.replace(/&/g, "&amp;").replace(/'/g, "&#x27;").replace(/"/g, "&quot;")), `no fix on the public page: ${fix.title}`);
  assert.doesNotMatch(seen.html, /audit\/shots|audit-fixes|audit-verdict/);
  assert.ok(!seen.html.includes(done.result.headline.slice(0, 40).replace(/&/g, "&amp;").replace(/'/g, "&#x27;")), "nor the verdict");
  // Private again: gone.
  await api("PATCH", "/api/presence/profile", { visibility: "private" }, cookie);
  assert.equal((await page()).status, 404);
});

// ---------------------------------------------------------------------------
// The page, in a browser
// ---------------------------------------------------------------------------

const AVATAR = Buffer.from(makeJpeg(460, 460));
const VIEWS = { phone: { width: 390, height: 844 }, wide: { width: 1280, height: 900 } };

async function open(browser, { id, login, view }) {
  const context = await browser.newContext({ viewport: VIEWS[view], colorScheme: "light", deviceScaleFactor: view === "phone" ? 2 : 1, hasTouch: view === "phone", isMobile: view === "phone" });
  await context.route("https://avatars.githubusercontent.com/**", (route) => route.fulfill({ status: 200, contentType: "image/jpeg", body: AVATAR }));
  await context.addCookies([{ name: "authjs.session-token", value: await sessionToken({ id, login }), url: ON }]);
  const page = await context.newPage();
  return { context, page };
}
/**
 * Waits for the page's pictures. The evidence pictures load lazily, so one below the screen would never
 * load by itself: each is asked for now, and the wait is capped so a picture that never answers cannot hang a test.
 */
const pictures = (page) =>
  page.evaluate(() => {
    const waiting = [...document.querySelectorAll(".presence-theme img")].map((img) => {
      img.loading = "eager";
      return img.complete ? null : new Promise((done) => (img.addEventListener("load", done, { once: true }), img.addEventListener("error", done, { once: true })));
    });
    return Promise.race([Promise.all(waiting), new Promise((done) => setTimeout(done, 8000))]).then(() => undefined);
  });
async function shot(page, name) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await pictures(page);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
}
const sideways = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const nameless = (page) =>
  page.evaluate(() => {
    const named = (el) => {
      if (el.getAttribute("aria-label")?.trim()) return true;
      const by = el.getAttribute("aria-labelledby");
      if (by && by.split(/\s+/).some((id) => document.getElementById(id)?.textContent?.trim())) return true;
      if (el.labels?.length && [...el.labels].some((l) => l.textContent?.trim())) return true;
      if (el.closest("label")?.textContent?.trim()) return true;
      return Boolean(el.textContent?.trim()) || Boolean(el.getAttribute("title")?.trim());
    };
    return [...document.querySelectorAll("main a[href], main button, main input, main select, main textarea, main summary, main [role=checkbox], dialog button, dialog input, dialog a[href]")].filter((el) => !named(el)).map((el) => el.outerHTML.slice(0, 120));
  });

test("in a browser: press Audit, watch it work, read the result, tick fixes and audit again", { skip, timeout: 280000 }, async () => {
  const browser = await chromium.launch({ headless: true, args: ["--mute-audio"] });
  try {
    for (const [view, id, login] of [["phone", 8847, "Audit-Phone"], ["wide", 8848, "Audit-Wide"]]) {
      await account(id, login);
      const cookie = await sessionCookie({ id, login });
      const { context, page } = await open(browser, { id, login, view });
      const errors = [];
      page.on("pageerror", (e) => errors.push(String(e)));
      const outside = [];
      page.on("request", (r) => {
        const host = new URL(r.url()).host;
        if (!host.startsWith("localhost") && host !== "avatars.githubusercontent.com") outside.push(r.url());
      });

      // Not audited yet: the button is in the first screen.
      await page.goto(`${ON}/me`, { waitUntil: "networkidle" });
      await page.locator('[data-presence-state="not-audited"]').waitFor();
      const start = page.getByTestId("audit-start");
      const box = await start.boundingBox();
      assert.ok(box && box.y + box.height < VIEWS[view].height, `${view}: the Audit button is in the first screen (${Math.round(box.y)}px down)`);
      assert.equal(await sideways(page), 0);

      // Running: the page narrates what the audit is doing as it does it.
      await start.click();
      const live = page.getByTestId("audit-live");
      await live.waitFor();
      const narration = page.getByTestId("audit-narration");
      const lines = new Set();
      const logs = new Set();
      let sawPicture = false;
      for (let i = 0; i < 600 && (await live.count()); i++) {
        const line = await narration.textContent({ timeout: 1000 }).catch(() => null);
        if (line) lines.add(line.trim());
        for (const item of await page.getByTestId("audit-log").locator("li").allTextContents().catch(() => [])) logs.add(item);
        sawPicture ||= (await page.locator(".pp-view img").count().catch(() => 0)) > 0;
        if (i === 12) {
          assert.equal(await sideways(page), 0, `${view}, running: no sideways scroll`);
          assert.deepEqual(await nameless(page), []);
          const top = await live.evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
          assert.ok(top < VIEWS[view].height, `${view}: the running audit starts in the first screen (${Math.round(top)}px down)`);
          await shot(page, `audit-running-${view}`);
        }
        await page.waitForTimeout(100);
      }
      assert.ok(lines.size >= 3, `${view}: the narration moved on as the audit did (${[...lines].join(" | ")})`);
      assert.ok(logs.size >= 5, `${view}: the log filled in (${logs.size} lines)`);
      assert.ok(sawPicture, `${view}: the picture being looked at was shown`);

      // Audited: the score is in the first screen, with every surface, the fixes and the rest.
      const scoreBlock = page.getByTestId("audit-score");
      await scoreBlock.waitFor({ timeout: 60000 });
      const status = (await api("GET", "/api/presence/audit", undefined, cookie)).body;
      const result = status.result;
      assert.equal(await page.getByTestId("presence-score").textContent(), String(result.overall.score));
      const scoreBox = await page.getByTestId("presence-score").boundingBox();
      assert.ok(scoreBox && scoreBox.y + scoreBox.height < VIEWS[view].height, `${view}: the overall score is in the first screen (${Math.round(scoreBox.y)}px down)`);
      assert.ok((await page.getByTestId("audit-verdict").textContent()).includes(result.headline.slice(0, 30)));
      const ledger = page.getByTestId("audit-ledger");
      for (const s of Object.values(result.surfaces)) {
        const row = ledger.locator(`[data-surface="${s.id}"]`);
        assert.equal(await row.count(), 1, `${s.id} has its line`);
        if (s.status === "read") assert.ok((await row.textContent()).includes(String(s.score)), `${s.id} shows its score ${s.score}`);
      }
      assert.equal(await ledger.locator('[data-surface="linkedin"]').getAttribute("data-status"), "missing", "a surface that was not given says so and has no score");
      assert.equal(await page.getByTestId("audit-changes").count(), 0, "a first audit shows no change");

      const fixes = page.getByTestId("audit-fixes");
      const items = fixes.locator("[data-fix]");
      assert.equal(await items.count(), result.fixes.length);
      for (const [i, fix] of result.fixes.entries()) {
        const item = items.nth(i);
        assert.equal(await item.getAttribute("data-fix"), fix.id, "in the audit's order");
        const text = await item.textContent();
        assert.ok(text.includes(fix.title), fix.title);
        if (fix.overallGain > 0) assert.ok(text.includes(`+${fix.overallGain}`), `${fix.id} shows its gain`);
        assert.equal(await item.locator(".pp-effort").first().getAttribute("data-e"), fix.effort);
      }
      const rest = page.getByTestId("audit-rest");
      for (const s of Object.values(result.surfaces).filter((x) => x.status === "read")) assert.equal(await rest.locator(`[data-checks="${s.id}"]`).count(), 1, `every check of ${s.id} can be opened`);
      const fold = rest.locator("[data-checks]").first();
      await fold.locator("summary").click();
      assert.ok((await fold.locator("li").count()) >= 3, "an opened surface lists its checks");
      if (result.caveats.length) assert.ok((await page.getByTestId("audit-caveats").textContent()).includes(result.caveats[0].slice(0, 30)));
      // Every picture the page shows of the audit comes through the owner-only route, and loads.
      await pictures(page);
      const shown = await page.evaluate(() => [...document.querySelectorAll('.presence-theme img[src*="/api/presence/audit/shots/"]')].map((img) => ({ src: img.getAttribute("src"), ok: img.complete && img.naturalWidth > 0 })));
      assert.ok(shown.length > 0, "the fixes show the pictures they were seen in");
      assert.deepEqual(shown.filter((s) => !s.ok), []);
      assert.equal(await sideways(page), 0, `${view}, audited: no sideways scroll`);
      assert.deepEqual(await nameless(page), []);
      const bg = await page.evaluate(() => getComputedStyle(document.querySelector(".presence-page")).getPropertyValue("--color-bg").trim());
      assert.equal(bg, "#070709", "dark only, on a device that asks for light");
      await shot(page, `audit-done-${view}`);

      // Ticking a fix is this browser's own note: it survives a reload and tells the server nothing.
      const posts = [];
      page.on("request", (r) => r.method() !== "GET" && posts.push(`${r.method()} ${new URL(r.url()).pathname}`));
      assert.equal(await page.getByTestId("audit-done-count").textContent(), "0");
      const tick = items.first().locator(".pp-tick");
      await tick.click();
      assert.equal(await tick.getAttribute("aria-checked"), "true");
      assert.equal(await page.getByTestId("audit-done-count").textContent(), "1");
      await page.reload({ waitUntil: "networkidle" });
      assert.equal(await page.getByTestId("audit-done-count").textContent(), "1", "kept across a reload");
      assert.equal(await page.getByTestId("audit-fixes").locator("[data-fix]").first().locator(".pp-tick").getAttribute("aria-checked"), "true");
      assert.deepEqual(posts.filter((p) => p.startsWith("POST /api/presence") || p.startsWith("PATCH /api/presence")), [], "nothing was sent");
      const after = (await api("GET", "/api/presence/audit", undefined, cookie)).body;
      assert.deepEqual(after.result, result, "the stored result is as it was");

      // Re-audit: it runs again, and the new result says what changed and starts with nothing ticked.
      await page.getByTestId("audit-restart").click();
      await page.getByTestId("audit-live").waitFor();
      await page.getByTestId("audit-score").waitFor({ timeout: 90000 });
      const changes = page.getByTestId("audit-changes");
      await changes.waitFor();
      const changed = (await changes.textContent()).replace(/\s+/g, " ");
      assert.ok(changed.includes(String(result.overall.score)) && changed.includes("since"), `the score before and now, and since when (${changed})`);
      assert.equal(await page.getByTestId("audit-done-count").textContent(), "0", "the ticks belonged to the audit before");
      assert.match(await page.getByTestId("audit-history").textContent(), new RegExp(String(result.overall.score)));
      await shot(page, `audit-again-${view}`);

      assert.deepEqual(errors, [], "no script error on the page");
      assert.deepEqual(outside, [], "the page asked nothing outside this site");
      await context.close();
    }
  } finally {
    await browser.close();
  }
});

/** An audit someone else is running: this server finds it held and only reads it. */
async function heldAudit(raterId, { minutes, quietMinutes = 0, email = null }) {
  const id = newAuditId();
  const at = (ms) => new Date(Date.now() - ms).toISOString();
  const steps = RECORDED.steps.filter((s) => s.stage !== "critic" || s.kind === "start").map((s, seq) => ({ ...s, seq }));
  const manifest = await installCapture(FIXTURE, folderStore(FILES_DIR), { env: "test", auditId: id });
  await db.execute({
    sql: `INSERT INTO presence_audits (id, rater_id, status, plan, stage, capture, created_at, started_at, heartbeat_at, lease, lease_until, notify_email)
          VALUES (?, ?, 'running', ?, 'critic', ?, ?, ?, ?, 'elsewhere', ?, ?)`,
    args: [id, raterId, JSON.stringify(["github", "site", "photo", "together", "critic"]), JSON.stringify({ status: "ready", manifest }), at(minutes * 60_000), at(minutes * 60_000), at(quietMinutes * 60_000), at(-3600_000), email],
  });
  await db.batch(steps.map((s) => ({ sql: "INSERT INTO presence_audit_steps (audit_id, seq, step) VALUES (?, ?, ?)", args: [id, s.seq, JSON.stringify(s)] })));
  return id;
}

/** One state for the owner to look at: a tall window from the top of the page, so the fixed bars sit at its edges. */
async function state(page, name, view) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await pictures(page);
  await page.setViewportSize({ width: VIEWS[view].width, height: view === "phone" ? 1720 : 1240 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(SHOTS, `${name}-${view}.png`) });
  await page.setViewportSize(VIEWS[view]);
}

test("in a browser: what is sent, how long it takes, a slow one, a failed one, and the email", { skip, timeout: 280000 }, async () => {
  const browser = await chromium.launch({ headless: true, args: ["--mute-audio"] });
  try {
    for (const [view, id, login] of [["phone", 8852, "Audit-Wait-Phone"], ["wide", 8853, "Audit-Wait-Wide"]]) {
      const rater = `gh:${id}`;
      await account(id, login);
      const { context, page } = await open(browser, { id, login, view });
      const errors = [];
      page.on("pageerror", (e) => errors.push(String(e)));
      const words = async (testid) => ((await page.getByTestId(testid).textContent()) ?? "").replace(/\s+/g, " ");
      const fits = async (when) => {
        assert.equal(await sideways(page), 0, `${view}, ${when}: no sideways scroll`);
        assert.deepEqual(await nameless(page), [], `${view}, ${when}`);
      };

      // Before: who writes it and what is sent, only what this person has given.
      await page.goto(`${ON}/me`, { waitUntil: "networkidle" });
      let note = await words("audit-consent");
      assert.match(note, /Claude, an AI made by Anthropic, writes the audit/);
      assert.match(note, /screenshots and text of your sites/);
      assert.match(note, /Email addresses and phone numbers in the text are hidden first/);
      assert.doesNotMatch(note, /resume|LinkedIn/, "nothing they have not given");
      for (const [slot, format, name, text] of [["resume", "pdf", "ada-resume.pdf", "Ada Lovelace. Staff engineer."], ["linkedin", "linkedin-pdf", "ada-linkedin.pdf", "Ada Lovelace. Engineer."]]) {
        await putFile(db, { id: `${slot}-${id}`, raterId: rater, slot, format, objectKey: `private/presence/test/${`${slot}${id}`.padEnd(43, "x")}`, name, bytes: 48_000, text });
      }
      await page.reload({ waitUntil: "networkidle" });
      note = await words("audit-consent");
      assert.match(note, /the text and links of your resume, the text of your LinkedIn/);
      assert.equal(await page.getByTestId("audit-consent").locator("a").getAttribute("href"), "/privacy#profile");
      assert.match(await page.locator("form", { has: page.getByTestId("audit-start") }).textContent(), /Usually \d+ to \d+ minutes/);
      const box = await page.getByTestId("audit-start").boundingBox();
      assert.ok(box && box.y + box.height < VIEWS[view].height, `${view}: the button is still in the first screen`);
      await fits("before");
      await state(page, "1-before", view);

      // A wrong address starts nothing and says why.
      await page.getByTestId("audit-email").fill("ada@");
      await page.getByTestId("audit-start").click();
      await page.getByRole("alert").filter({ hasText: "email address" }).waitFor();
      assert.deepEqual(await auditRows(rater), []);

      // One that runs longer than usual.
      const slow = await heldAudit(rater, { minutes: 27 });
      await page.reload({ waitUntil: "networkidle" });
      assert.match(await words("audit-time"), /27 min so far, usually \d+ to \d+ min · now checking its own findings · 4 of 4 read/);
      assert.match(await words("audit-long"), /taking longer than usual/);
      await fits("long");
      await state(page, "3-running-long", view);

      // The address can still be given, and taken back.
      const to = `wait-${view}@example.com`;
      const form = page.getByTestId("audit-email-form");
      await form.getByRole("button").click();
      await form.getByRole("alert").waitFor();
      await form.getByTestId("audit-email").fill(to);
      await form.getByRole("button").click();
      const kept = page.getByTestId("audit-email-kept");
      await kept.waitFor();
      assert.ok((await words("audit-email-kept")).includes(to));
      assert.equal(await addressOf(slow), to);
      await fits("address kept");
      await state(page, "3-running-long-email-kept", view);
      await kept.getByRole("button").click();
      await form.waitFor();
      assert.equal(await addressOf(slow), null);
      await form.getByTestId("audit-email").fill(to);
      await form.getByRole("button").click();
      await kept.waitFor();

      // Its runner went quiet: the page says so.
      await db.execute({ sql: "UPDATE presence_audits SET heartbeat_at = ? WHERE id = ?", args: [new Date(Date.now() - 7 * 60_000).toISOString(), slow] });
      await page.getByTestId("audit-quiet").waitFor();
      assert.match(await words("audit-quiet"), /Nothing has moved for 7 minutes/);
      assert.equal(await page.getByTestId("audit-long").count(), 0, "one message at a time");
      await state(page, "4-running-quiet", view);

      // And past the limit the page itself ends it: said on screen, one honest email, the address gone.
      await db.execute({ sql: "UPDATE presence_audits SET heartbeat_at = ? WHERE id = ?", args: [new Date(Date.now() - 26 * 60_000).toISOString(), slow] });
      await page.getByTestId("audit-failed").waitFor();
      assert.match(await words("audit-failed"), /did not finish/);
      await fits("failed");
      await state(page, "5-failed", view);
      assert.deepEqual((await mailTo(to, 1)).map((m) => m.subject), ["Your PortfolioRank audit didn't finish"]);
      assert.equal(await addressOf(slow), null);

      // Started again with an address: running, then ready, with one email.
      await page.getByTestId("audit-email").fill(to);
      await page.getByTestId("audit-start").click();
      await page.getByTestId("audit-live").waitFor();
      assert.ok((await words("audit-email-kept")).includes(to));
      assert.match(await words("audit-time"), /Under a minute so far, usually/);
      await page.locator(".pp-view img").first().waitFor({ timeout: 60000 });
      await state(page, "2-running", view);
      await page.getByTestId("audit-score").waitFor({ timeout: 90000 });
      assert.deepEqual((await mailTo(to, 2)).map((m) => m.subject), ["Your PortfolioRank audit didn't finish", "Your PortfolioRank audit is ready"]);
      // With a result there is one line and the link, not the whole note.
      assert.equal(await page.getByTestId("audit-consent").count(), 0);
      assert.match(await words("audit-consent-short"), /Claude, an AI made by Anthropic/);
      await fits("ready");
      await state(page, "6-ready", view);

      // A part that could not be read says why, once.
      const why = "The AI's answer for this part came back unfinished or unusable, so there was nothing we could show you. This part is left out of your score, not marked down. Your next audit will try it again.";
      const { rows } = await db.execute({ sql: "SELECT id, result FROM presence_audits WHERE rater_id = ? AND status = 'done'", args: [rater] });
      const result = JSON.parse(rows[0].result);
      Object.assign(result.surfaces.resume, { status: "failed", score: null, checks: [], error: why });
      await db.execute({ sql: "UPDATE presence_audits SET result = ? WHERE id = ?", args: [JSON.stringify(result), rows[0].id] });
      await page.reload({ waitUntil: "networkidle" });
      const all = (await page.locator("main").textContent()).replace(/\s+/g, " ");
      assert.equal(all.split("came back unfinished").length, 2, "said once");
      assert.equal(all.split("left out of your score").length, 2, "and nothing repeats it");
      await fits("a part that failed");
      if (SHOTS) await page.getByTestId("audit-ledger").screenshot({ path: path.join(SHOTS, `7-ready-one-part-failed-${view}.png`) });

      // A browser we broke is said once, above the score.
      assert.equal(await page.getByTestId("audit-notice").count(), 0);
      result.notice = "Our browser could not look at your site this time, so the checks that need it were left out. That is a problem on our side, not with your site.";
      await db.execute({ sql: "UPDATE presence_audits SET result = ? WHERE id = ?", args: [JSON.stringify(result), rows[0].id] });
      await page.reload({ waitUntil: "networkidle" });
      assert.equal(await words("audit-notice"), `This audit is missing a part. ${result.notice}`);
      const [said, score] = [await page.getByTestId("audit-notice").boundingBox(), await page.getByTestId("audit-score").boundingBox()];
      assert.ok(said && score && said.y < score.y + 200, `${view}: at the top of the result`);
      await fits("a browser we broke");
      await state(page, "8-ready-notice", view);
      assert.deepEqual(errors, []);
      await context.close();
    }
  } finally {
    await browser.close();
  }
});
