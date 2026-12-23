// The account API (GET and DELETE /api/account) end to end against the
// running production build (scripts/test-e2e.sh): a grade requested while
// signed in is stored under the grader's keyed id for the account, and the
// download and the deletion both find it there.
import { before, test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createClient } from "@libsql/client";
import { chromium } from "playwright";
import { makePdf } from "./helpers/make-pdf.mjs";
import { LINKEDIN_EXPORT, makeJpeg, makeZip } from "./helpers/presence-files.mjs";
import { startWithProfileOn } from "./helpers/presence-server.mjs";
import { sessionCookie, sessionToken } from "./helpers/session.mjs";

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:7691";
const DB_URL = process.env.E2E_DB_URL ?? `file:${process.cwd()}/data/portfoliorank.db`;
const db = createClient({ url: DB_URL, timeout: 10000 });

// lib/grader/server.ts keyed("visitor", <rater id>), with the run's AUTH_SECRET.
const keyedVisitor = (id) => createHmac("sha256", process.env.AUTH_SECRET).update(`grader-visitor\n${id}`).digest("base64url").slice(0, 22);

before(async () => {
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(BASE + "/api/rank")).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`no server at ${BASE}`);
});

test("account: the download and the deletion include grades requested while signed in", async () => {
  const n = 960000000 + Math.floor(Math.random() * 1e6);
  const login = `e2e-acct-${n}`;
  const cookie = await sessionCookie({ id: n, login });
  const job = `acct${n}`;
  const now = new Date().toISOString();
  await db.execute({
    sql: "INSERT INTO grade_jobs (id, url, site_key, status, visitor, network, created_at, updated_at) VALUES (?, 'https://acct-e2e.dev', 'acct-e2e.dev', 'done', ?, 'net', ?, ?)",
    args: [job, keyedVisitor(`gh:${n}`), now, now],
  });

  const data = await (await fetch(`${BASE}/api/account`, { headers: { cookie } })).json();
  assert.deepEqual(data.tables.grade_jobs?.map((j) => j.id), [job]);

  const res = await fetch(`${BASE}/api/account`, { method: "DELETE", headers: { cookie, origin: BASE, "content-type": "application/json" }, body: JSON.stringify({ confirm: login }) });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).deleted.grade_jobs, 1);
  assert.equal((await db.execute({ sql: "SELECT COUNT(*) AS n FROM grade_jobs WHERE id = ?", args: [job] })).rows[0].n, 0);
});

// ---------------------------------------------------------------------------
// With the presence profile on: a second server, whose files go to a folder of its own
// ---------------------------------------------------------------------------

test("account: a profile's files and audit screenshots can be fetched from settings, and all of it goes with the account", { timeout: 240000 }, async (t) => {
  const FILES_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "account-files-"));
  const { base, stop } = await startWithProfileOn({ PRESENCE_TEST_FILES_DIR: FILES_DIR, PRESENCE_AUDIT_FIXTURE: path.resolve("tests/fixtures/presence-audit-run"), PRESENCE_AUDIT_FIXTURE_STEP_MS: "0" });
  const browser = await chromium.launch({ headless: true, args: ["--mute-audio"] });
  t.after(async () => {
    await browser.close();
    stop();
    fs.rmSync(FILES_DIR, { recursive: true, force: true });
  });
  const id = 8861;
  const login = "files-owner";
  const cookie = await sessionCookie({ id, login });
  const call = (p, init = {}, who = cookie) => fetch(`${base}${p}`, { ...init, headers: { cookie: who, origin: base, ...init.headers } });
  const NONE = { profile: false, files: [], audits: [] };

  assert.deepEqual(await (await call("/api/account/files")).json(), NONE, "no profile yet");
  assert.deepEqual(await (await call("/api/account/files", {}, "")).json(), NONE, "signed out");

  const saved = await call("/api/presence/profile", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ displayName: "Ada Lovelace", links: [{ kind: "site", url: "https://ada.example" }] }) });
  assert.equal(saved.status, 200);
  const resume = makePdf(["Ada Lovelace, resume line"]);
  for (const [slot, bytes, name] of [["photo", makeJpeg(), "me.jpg"], ["resume", resume, "cv.pdf"], ["linkedin", makeZip(LINKEDIN_EXPORT), "export.zip"]]) {
    const form = new FormData();
    form.set("slot", slot);
    form.set("file", new Blob([bytes]), name);
    assert.equal((await call("/api/presence/files", { method: "POST", body: form })).status, 200, slot);
  }
  assert.equal((await call("/api/presence/audit", { method: "POST" })).status, 202);
  for (let i = 0; ; i++) {
    const status = await (await call("/api/presence/audit")).json();
    if (status.result) break;
    assert.ok(i < 300 && !status.failed, "the audit finished");
    await new Promise((r) => setTimeout(r, 200));
  }

  const listed = await (await call("/api/account/files")).json();
  assert.deepEqual(listed.files.map((f) => f.label), ["Photo", "Resume", "LinkedIn"]);
  assert.equal(listed.audits.length, 1);
  assert.ok(listed.audits[0].pictures.length >= 2);
  const stranger = await sessionCookie({ id: 8862, login: "files-stranger" });
  for (const f of [...listed.files, ...listed.audits[0].pictures]) {
    const mine = await call(f.url);
    assert.equal(mine.status, 200, f.url);
    assert.ok((await mine.arrayBuffer()).byteLength > 0);
    assert.equal((await call(f.url, {}, stranger)).status, 404, "nobody else's");
  }
  assert.deepEqual(new Uint8Array(await (await call(listed.files[1].url)).arrayBuffer()), new Uint8Array(resume), "the resume comes back as it was uploaded");
  const data = await (await call("/api/account")).json();
  for (const table of ["presence_profiles", "presence_files", "presence_audits"]) assert.ok(data.tables[table]?.length, table);
  assert.ok(data.tables.presence_files.some((f) => String(f.text).includes("resume line")), "with the text read out of the resume");

  // The settings page offers them beside the JSON download, on a phone and on a wide screen, in both themes.
  for (const [name, width, scheme] of [["390-light", 390, "light"], ["390-dark", 390, "dark"], ["1280-light", 1280, "light"], ["1280-dark", 1280, "dark"]]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: scheme });
    await context.addCookies([{ name: "authjs.session-token", value: await sessionToken({ id, login }), url: base }]);
    const page = await context.newPage();
    await page.goto(`${base}/settings`);
    const block = page.getByTestId("profile-files");
    await block.waitFor();
    assert.equal(await block.locator("a").first().isVisible(), true);
    await block.locator("summary").click();
    assert.equal(await block.locator("a:visible").count(), listed.files.length + listed.audits[0].pictures.length);
    const [file] = await Promise.all([page.waitForEvent("download"), block.getByRole("link", { name: /Resume/ }).click()]);
    assert.equal(file.suggestedFilename(), "cv.pdf");
    await page.getByText("your profile and your audits").waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
    if (process.env.PRESENCE_SHOTS_DIR) {
      fs.mkdirSync(process.env.PRESENCE_SHOTS_DIR, { recursive: true });
      await page.screenshot({ path: path.join(process.env.PRESENCE_SHOTS_DIR, `settings-files-${name}.png`), fullPage: true });
    }
    await context.close();
  }

  assert.ok(fs.readdirSync(FILES_DIR).length > 3, "uploads and screenshots are stored");
  const res = await call("/api/account", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ confirm: login }) });
  assert.equal(res.status, 200);
  assert.deepEqual(fs.readdirSync(FILES_DIR), [], "every stored file is gone, the audit's screenshots with them");
  const tables = (await db.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'presence_%'")).rows.map((r) => String(r.name));
  for (const table of tables) {
    const rows = JSON.stringify((await db.execute(`SELECT * FROM ${table}`)).rows.map((r) => ({ ...r })));
    assert.ok(!rows.includes(`gh:${id}"`) && !rows.includes(login), `${table} holds nothing of the account`);
  }
});

test("account: with the profile off, settings has no files to offer", async () => {
  const cookie = await sessionCookie({ id: 8863, login: "files-off" });
  assert.deepEqual(await (await fetch(`${BASE}/api/account/files`, { headers: { cookie } })).json(), { profile: false, files: [], audits: [] });
});
