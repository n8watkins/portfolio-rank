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
import { folderStore } from "../lib/presence/audit/artifacts.mjs";
import { AUDIT_KEY } from "../lib/presence/keys.mjs";
import { LEAVE_ALONE_MS, retryDeletes } from "../lib/presence/profile/deletes.mjs";
import { addInvite, removeInvite } from "../lib/presence/profile/invites.mjs";
import { presenceObjectKeys } from "../lib/presence/profile/store.mjs";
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

/**
 * Gives back the places this account's audits took of the few the whole site has in a day
 * (lib/presence/audit/budget.mjs): every test file shares one database, and the others need them.
 */
const giveBackAudits = (id) => db.execute({ sql: "DELETE FROM presence_audit_spend WHERE audit_id IN (SELECT id FROM presence_audits WHERE rater_id = ?)", args: [`gh:${id}`] });

/** When the hourly task may delete a file written down now (lib/presence/profile/deletes.mjs). */
const later = () => Date.now() + LEAVE_ALONE_MS + 60_000;

/** How many of these files are written down for the hourly task. */
const writtenDown = async (keys) => Number((await db.execute({ sql: "SELECT COUNT(*) AS n FROM presence_file_deletes WHERE object_key IN (SELECT value FROM json_each(?))", args: [JSON.stringify(keys)] })).rows[0].n);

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
  const NONE = { profile: false, publicPage: null, files: [], audits: [] };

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

  await giveBackAudits(id);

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

  // The settings page offers them beside the JSON download, on a phone and on a wide screen.
  for (const width of [390, 1280]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    await context.addCookies([{ name: "authjs.session-token", value: await sessionToken({ id, login }), url: base }]);
    const page = await context.newPage();
    await page.goto(`${base}/settings`);
    const block = page.getByTestId("profile-files");
    await block.waitFor();
    assert.equal(await block.locator("a").first().isVisible(), true);
    await block.locator("summary").click();
    assert.equal(await block.locator("a:visible").count(), listed.files.length + listed.audits[0].pictures.length + listed.audits[0].pages.length);
    const [file] = await Promise.all([page.waitForEvent("download"), block.getByRole("link", { name: /Resume/ }).click()]);
    assert.equal(file.suggestedFilename(), "cv.pdf");
    await page.getByText("your profile and your audits").waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
    if (process.env.PRESENCE_SHOTS_DIR) {
      fs.mkdirSync(process.env.PRESENCE_SHOTS_DIR, { recursive: true });
      await page.screenshot({ path: path.join(process.env.PRESENCE_SHOTS_DIR, `settings-files-${width}.png`), fullPage: true });
    }
    await context.close();
  }

  // The storage refuses a delete (here a folder that may not be written to): the file is off the profile, remembered, and gone after the hourly retry.
  const stored = fs.readdirSync(FILES_DIR).length;
  const [{ object_key: key }] = (await db.execute({ sql: "SELECT object_key FROM presence_files WHERE rater_id = ? AND slot = 'linkedin'", args: [`gh:${id}`] })).rows;
  const remembered = async () => (await db.execute({ sql: "SELECT 1 FROM presence_file_deletes WHERE object_key = ?", args: [key] })).rows.length;
  fs.chmodSync(FILES_DIR, 0o555);
  try {
    assert.equal((await call(listed.files[2].url, { method: "DELETE" })).status, 200);
  } finally {
    fs.chmodSync(FILES_DIR, 0o755);
  }
  assert.equal((await call(listed.files[2].url)).status, 404);
  assert.deepEqual([fs.readdirSync(FILES_DIR).length, await remembered()], [stored, 1], "still stored, and written down");
  await retryDeletes(db, folderStore(FILES_DIR), { now: later() });
  assert.deepEqual([fs.readdirSync(FILES_DIR).length, await remembered()], [stored - 1, 0]);

  assert.ok(fs.readdirSync(FILES_DIR).length > 3, "uploads and screenshots are stored");
  const keys = await presenceObjectKeys(db, `gh:${id}`);
  const res = await call("/api/account", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ confirm: login }) });
  assert.equal(res.status, 200);
  assert.deepEqual(fs.readdirSync(FILES_DIR), [], "every stored file is gone, the audit's screenshots with them");
  const uploads = keys.filter((key) => !AUDIT_KEY.test(key));
  assert.deepEqual([uploads.length > 0, await writtenDown(uploads)], [true, 0], "and no upload is written down for the hourly task");
  assert.equal(await writtenDown(keys), keys.length - uploads.length, "which deletes the audit's once more, in case its browser was still storing them");
  const tables = (await db.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'presence_%'")).rows.map((r) => String(r.name));
  for (const table of tables) {
    const rows = JSON.stringify((await db.execute(`SELECT * FROM ${table}`)).rows.map((r) => ({ ...r })));
    assert.ok(!rows.includes(`gh:${id}"`) && !rows.includes(login), `${table} holds nothing of the account`);
  }
});

test("account: an invitation taken back leaves a person their files to download and remove, and nothing new to make", { timeout: 240000 }, async (t) => {
  const FILES_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "account-uninvited-"));
  const { base, stop } = await startWithProfileOn({ PRESENCE_OPEN: "", PRESENCE_TEST_FILES_DIR: FILES_DIR, PRESENCE_AUDIT_FIXTURE: path.resolve("tests/fixtures/presence-audit-run"), PRESENCE_AUDIT_FIXTURE_STEP_MS: "0" });
  const browser = await chromium.launch({ headless: true, args: ["--mute-audio"] });
  t.after(async () => {
    await browser.close();
    stop();
    fs.rmSync(FILES_DIR, { recursive: true, force: true });
  });
  const id = 8864;
  const login = "files-uninvited";
  const cookie = await sessionCookie({ id, login });
  const call = (p, init = {}, who = cookie) => fetch(`${base}${p}`, { ...init, headers: { cookie: who, origin: base, ...init.headers } });
  const upload = (slot, bytes, name) => {
    const form = new FormData();
    form.set("slot", slot);
    form.set("file", new Blob([bytes]), name);
    return call("/api/presence/files", { method: "POST", body: form });
  };
  const audit = () => call("/api/presence/audit", { method: "POST" });
  const patch = (body, who, headers = {}) => call("/api/presence/profile", { method: "PATCH", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }, who);
  const saveSite = () => patch({ links: [{ kind: "site", url: "https://ada.example" }] });

  await addInvite(db, login);
  assert.equal((await saveSite()).status, 200);
  for (const [slot, bytes, name] of [["photo", makeJpeg(), "me.jpg"], ["resume", makePdf(["Ada Lovelace, resume line"]), "cv.pdf"]]) assert.equal((await upload(slot, bytes, name)).status, 200, slot);
  assert.equal((await audit()).status, 202);
  for (let i = 0; !(await (await call("/api/presence/audit")).json()).result; i++) {
    assert.ok(i < 300, "the audit finished");
    await new Promise((r) => setTimeout(r, 200));
  }
  await giveBackAudits(id);
  assert.equal(await removeInvite(db, login), true);

  // Nothing new.
  for (const res of [await upload("resume", makePdf(["Another resume, a new one"]), "new.pdf"), await audit(), await saveSite()]) {
    assert.deepEqual([res.status, (await res.json()).error], [403, "not_invited"]);
  }
  // An audit that still runs: the address left for its email can be taken back, by them alone, and none can be given.
  const running = "r".repeat(22);
  const now = new Date().toISOString();
  await db.execute({ sql: "INSERT INTO presence_audits (id, rater_id, status, notify_email, created_at, heartbeat_at) VALUES (?, ?, 'running', 'tell-me@example.com', ?, ?)", args: [running, `gh:${id}`, now, now] });
  const address = async () => (await db.execute({ sql: "SELECT notify_email FROM presence_audits WHERE id = ?", args: [running] })).rows[0].notify_email;
  const email = (method, body, who) => call("/api/presence/audit/email", { method, headers: { "content-type": "application/json" }, body: JSON.stringify({ audit: running, ...body }) }, who);
  const given = await email("PUT", { email: "another@example.com" });
  assert.deepEqual([given.status, (await given.json()).error], [403, "not_invited"]);
  assert.equal((await email("DELETE", {}, await sessionCookie({ id: 8865, login: "files-stranger-2" }))).status, 409, "not theirs");
  assert.equal(await address(), "tell-me@example.com");
  assert.equal((await email("DELETE", {})).status, 200);
  assert.equal(await address(), null);
  await db.execute({ sql: "DELETE FROM presence_audits WHERE id = ?", args: [running] });

  // Everything that is already theirs, and still nobody else's.
  const listed = await (await call("/api/account/files")).json();
  assert.deepEqual(listed.files.map((f) => f.label), ["Photo", "Resume"]);
  assert.ok(listed.audits[0].pictures.length >= 2, "the audit's screenshots are listed");
  const stranger = await sessionCookie({ id: 8865, login: "files-stranger-2" });
  for (const f of [...listed.files, ...listed.audits[0].pictures, ...listed.audits[0].pages]) {
    assert.equal((await call(f.url)).status, 200, f.url);
    assert.equal((await call(f.url, {}, stranger)).status, 404, "nobody else's");
  }
  assert.equal((await call(listed.files[0].url, { method: "DELETE" }, stranger)).status, 404, "nobody else can remove it");
  assert.equal((await call(listed.files[0].url, { method: "DELETE" }, "")).status, 401);

  // The copy of the page is a download, never a page of this site.
  const [copy] = listed.audits[0].pages;
  const res = await call(copy.url);
  assert.match(res.headers.get("content-disposition"), /^attachment; filename="site\.html"$/);
  assert.equal(res.headers.get("content-type"), "application/octet-stream");
  assert.match(await res.text(), /<html/i);

  // A page they had made public: taking it down is the one change left to them, and only on its own.
  await db.execute({ sql: "UPDATE presence_profiles SET visibility = 'public' WHERE rater_id = ?", args: [`gh:${id}`] });
  const publicStatus = async () => (await fetch(`${base}/u/${login}`)).status;
  const refused = async (res) => assert.deepEqual([res.status, (await res.json()).error], [403, "not_invited"]);
  for (const body of [{ visibility: "public" }, { visibility: "private", headline: "New line" }, { visibility: "private", publicScore: true }, ["private"], null]) await refused(await patch(body));
  await refused(await patch({ visibility: "private" }, stranger));
  assert.equal((await db.execute("SELECT COUNT(*) AS n FROM presence_profiles WHERE rater_id = 'gh:8865'")).rows[0].n, 0, "asking makes no profile");
  assert.equal((await patch({ visibility: "private" }, "")).status, 401);
  assert.equal((await patch({ visibility: "private" }, cookie, { origin: "https://elsewhere.example" })).status, 403);
  assert.equal(await publicStatus(), 200, "still public after all of that");

  // The door points them to settings, and tells nobody else that there is anything there.
  const door = async (who) => (await call("/me", {}, who)).text();
  assert.match(await door(cookie), /presence-kept-files/);
  for (const who of [stranger, ""]) assert.doesNotMatch(await door(who), /presence-kept-files/);

  // By hand, in settings.
  for (const [width, label, left] of [[390, "Photo", 1], [1280, "Resume", 0]]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    await context.addCookies([{ name: "authjs.session-token", value: await sessionToken({ id, login }), url: base }]);
    const page = await context.newPage();
    const shot = async (what, name) => {
      if (!process.env.PRESENCE_SHOTS_DIR) return;
      fs.mkdirSync(process.env.PRESENCE_SHOTS_DIR, { recursive: true });
      await what.screenshot({ path: path.join(process.env.PRESENCE_SHOTS_DIR, `${name}-${width}.png`) });
    };
    await page.goto(`${base}/me`);
    await shot(page, "gate-kept-files");
    await page.getByTestId("presence-kept-files").getByRole("link", { name: "Settings" }).click();
    const block = page.getByTestId("profile-files");
    await block.waitFor();
    const visibility = page.getByTestId("profile-visibility");
    if (width === 390) {
      await shot(visibility, "settings-public");
      await visibility.getByRole("button", { name: "Make it private" }).click();
      await visibility.getByText("Your profile is private.").waitFor();
      await shot(visibility, "settings-private");
      assert.equal(await publicStatus(), 404, "nobody sees the page any more");
      assert.equal((await fetch(`${base}${listed.files[0].url}`)).status, 404, "nor the photo");
      await refused(await patch({ visibility: "public" }));
      assert.equal(await publicStatus(), 404, "and it cannot be made public again");
    } else assert.equal(await visibility.count(), 0, "nothing to take down once it is private");
    if (process.env.PRESENCE_SHOTS_DIR) {
      await block.locator("summary").click();
      await page.screenshot({ path: path.join(process.env.PRESENCE_SHOTS_DIR, `settings-uninvited-${width}.png`), fullPage: true });
    }
    // Asks first, and "Keep it" keeps it.
    await block.getByRole("button", { name: `Remove ${label}` }).click();
    if (process.env.PRESENCE_SHOTS_DIR) await block.screenshot({ path: path.join(process.env.PRESENCE_SHOTS_DIR, `settings-remove-${width}.png`) });
    await block.getByRole("button", { name: "Keep it" }).click();
    await block.getByRole("button", { name: `Remove ${label}` }).click();
    await block.getByRole("button", { name: "Delete it" }).click();
    await block.getByText(`${label} removed.`).waitFor();
    assert.equal(await block.getByRole("link", { name: new RegExp(`^${label}`) }).count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
    assert.equal((await db.execute({ sql: "SELECT COUNT(*) AS n FROM presence_files WHERE rater_id = ?", args: [`gh:${id}`] })).rows[0].n, left);
    await context.close();
  }
  const left = fs.readdirSync(FILES_DIR);
  assert.deepEqual(left.filter((name) => !name.includes("audits")), [], "the uploads are gone from the bucket too");

  // The account goes while the storage refuses a delete: the answer is the same, and the audit's files go with the hourly retry.
  const keys = await presenceObjectKeys(db, `gh:${id}`);
  fs.chmodSync(FILES_DIR, 0o555);
  try {
    assert.equal((await call("/api/account", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ confirm: login }) })).status, 200);
  } finally {
    fs.chmodSync(FILES_DIR, 0o755);
  }
  assert.deepEqual([fs.readdirSync(FILES_DIR).length, await writtenDown(keys)], [left.length, keys.length]);
  await retryDeletes(db, folderStore(FILES_DIR), { now: later() });
  assert.deepEqual([fs.readdirSync(FILES_DIR), await writtenDown(keys)], [[], 0]);
});

test("account: with the profile off, settings has no files to offer", async () => {
  const cookie = await sessionCookie({ id: 8863, login: "files-off" });
  assert.deepEqual(await (await fetch(`${BASE}/api/account/files`, { headers: { cookie } })).json(), { profile: false, publicPage: null, files: [], audits: [] });
});
