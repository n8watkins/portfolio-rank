// An account's audit as a job (lib/presence/audit/job.mjs, jobs.mjs): the
// state machine that survives its runner, one audit at a time, the daily cap,
// where results and captures are stored, what a public page may show, and how
// the photo stage's pictures are found. No server and no model: the stages
// are stand-ins, everything around them is the real code on a throwaway
// database. The page and its routes are tests/presence-audit-e2e.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createClient } from "@libsql/client";
import { migrate } from "../lib/schema.mjs";
import { accountData, deleteAccount } from "../lib/account.mjs";
import { JUDGE_MAX_MS, PresenceAiError } from "../lib/presence/audit/ai.mjs";
import { CRITERIA, aiKeys } from "../lib/presence/audit/criteria.mjs";
import { bucketStore, contentTypeOf, folderStore, loadCapture, localName, manifestImages, s3Store, saveCapture } from "../lib/presence/audit/artifacts.mjs";
import { createEmailGate, emailTransport } from "../lib/email/gate.mjs";
import { afterEnd, noticeAddress, setNotice, sweepAudits } from "../lib/presence/audit/ending.mjs";
import { PART_SECONDS, auditMinutes, auditProgress } from "../lib/presence/audit/estimate.mjs";
import { failCapture, handOver, waitingCapture } from "../lib/presence/audit/handover.mjs";
import { installCapture, recordCapture, recordStage, replayStage } from "../lib/presence/audit/fixture.mjs";
import { GOALS, outlineInput, siteTargets, stageInput } from "../lib/presence/audit/inputs.mjs";
import { SITE_AUDITS_PER_DAY, SITE_USD_PER_DAY, RESERVE_USD, SPEND_ALERT_KEYS, countedUsd, reserveSpend, settleSpend, spendConditions, spendGate, spendToday, spentOn } from "../lib/presence/audit/budget.mjs";
import { BUSY_POLL_MS, CAPTURE_WAIT_MS, NEEDS_CAPTURE, RUNNER_ERROR, advance, jobPlan, runToEnd } from "../lib/presence/audit/job.mjs";
import {
  AUDITS_PER_DAY,
  COUNTED,
  KEEP_FILES,
  LEASE_MS,
  NOT_COUNTED,
  STALLED_MS,
  STEP_MAX_MS,
  activeAudit,
  addStep,
  auditHistory,
  auditObjectKeys,
  claimAudit,
  failAudit,
  getAudit,
  getAuditLight,
  giveUpCapture,
  latestAudit,
  latestDone,
  newAuditId,
  publicScores,
  queueAudit,
  renewLease,
  setCapture,
  startedToday,
  stepsAfter,
} from "../lib/presence/audit/jobs.mjs";
import { createState, runStage as engineRunStage } from "../lib/presence/audit/run.mjs";
import { SHOWN, avatarUserId, discoverPhotos, pickPortraits, portraitScore } from "../lib/presence/audit/pictures.mjs";
import { makeCheck } from "../lib/presence/audit/score.mjs";
import { auditChanges, ownerResult, publicScoreView, runningView } from "../lib/presence/audit/view.mjs";
import { AUDIT_ID, AUDIT_KEY, FILE_KEY, auditKey, envSlug, isPresenceKey } from "../lib/presence/keys.mjs";
import { LEAVE_ALONE_MS, retryDeletes } from "../lib/presence/profile/deletes.mjs";
import { closeObjectKeys, deleteClosedObjects, ensureProfile, presenceObjectKeys, updateProfile } from "../lib/presence/profile/store.mjs";
import { makeJpeg, makePng } from "./helpers/presence-files.mjs";
import { putFile } from "./helpers/presence-upload.mjs";

const ME = "gh:101";
const T0 = Date.parse("2026-12-16T10:00:00Z");

async function freshDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "presence-audit-"));
  const db = createClient({ url: `file:${path.join(dir, "db.sqlite")}` });
  await migrate(db);
  return { db, dir };
}

/** Changes a profile the way a checked PATCH does (profile/rules.mjs cleanPatch gives these columns). */
const COLUMNS = { displayName: "display_name", headline: "headline", linkedinGoal: "linkedin_goal", photoSource: "photo_source" };
function setProfile(db, body) {
  const patch = {};
  for (const [key, value] of Object.entries(body)) {
    if (key === "links") patch.links = JSON.stringify(value);
    else if (key === "targetRoles") patch.target_roles = JSON.stringify(value);
    else patch[COLUMNS[key]] = value;
  }
  return updateProfile(db, ME, patch);
}

/** A database with a profile that has a site, another site, a resume and a LinkedIn upload. */
async function withProfile({ site = true } = {}) {
  const { db, dir } = await freshDb();
  await ensureProfile(db, { raterId: ME, login: "ada" });
  await setProfile(db, {
    displayName: "Ada Lovelace",
    headline: "Engineer of analytical engines",
    linkedinGoal: "full_time",
    targetRoles: ["Staff engineer"],
    links: site
      ? [
          { kind: "site", url: "https://ada.example/" },
          { kind: "site", url: "https://engines.example/" },
          { kind: "linkedin", url: "https://www.linkedin.com/in/ada" },
        ]
      : [],
  });
  const key = (n) => `private/presence/test/${String(n).repeat(43)}`;
  await putFile(db, { id: "f-resume", raterId: ME, slot: "resume", format: "pdf", objectKey: key("r"), name: "cv.pdf", bytes: 10, text: "Ada Lovelace. Staff engineer. Built the first program." });
  await putFile(db, { id: "f-linkedin", raterId: ME, slot: "linkedin", format: "pdf", objectKey: key("l"), name: "li.pdf", bytes: 10, text: "Ada Lovelace - Engineer. About: I write programs for engines." });
  const store = folderStore(path.join(dir, "files"));
  return { db, dir, store };
}

/** A stage stand-in: every surface is read with one passed and one failed check, and one fix against the failed one. */
function fakeStage({ log = [], failOn = null, throwOn = null } = {}) {
  return async (input, prior, stage, deps) => {
    log.push({ stage, hasCapture: Boolean(input.site?.capture), photos: (input.photos ?? []).map((p) => p.image.id), also: (input.site?.also ?? []).map((a) => Boolean(a.capture)) });
    if (throwOn?.stage === stage && throwOn.times-- > 0) throw new Error("the runner lost its connection");
    const state = { ...prior, done: prior.done.filter((s) => s !== stage), surfaces: { ...prior.surfaces }, steps: [...prior.steps], calls: [...prior.calls] };
    const emit = (step) => {
      const full = { kind: "log", by: "ai", ...step, seq: state.steps.length, at: new Date(T0).toISOString(), stage };
      state.steps.push(full);
      deps.onProgress?.(full);
    };
    emit({ kind: "start", narration: `Looking at ${stage}.` });
    if (stage === "critic") {
      state.critic = { ran: true, headline: "A clear profile with two quick wins.", decisions: [], caveats: [] };
      emit({ kind: "done", narration: "Your audit is ready." });
    } else if (failOn === stage) {
      state.surfaces[stage] = { id: stage, status: "failed", source: "", summary: "", checks: [], findings: [], facts: {}, corpus: [], imageIds: [], caveats: [], error: "It could not be reached." };
      emit({ kind: "surface_done", score: null, log: `${stage} could not be read: It could not be reached.` });
    } else {
      const checks = CRITERIA[stage].slice(0, 2).map((c) => makeCheck(stage, c.key, "pass", { note: "ok" }));
      state.surfaces[stage] = { id: stage, status: "read", source: stage, summary: `${stage} read.`, checks, findings: [], facts: stage === "github" ? { avatarUrl: "https://avatars.githubusercontent.com/u/101?v=4" } : {}, corpus: [], imageIds: [], caveats: [] };
      emit({ kind: "surface_done", score: 100, log: `${stage}: 100 of 100` });
    }
    state.calls.push({ stage, model: "claude-sonnet-5-6", servedBy: "claude-sonnet-5-6", attempt: 1, images: 0, inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, ms: 1200, usd: 0.01 });
    state.done.push(stage);
    return state;
  };
}

/** A JobContext over the real rows, with a clock the test moves. */
function context({ db, store, clock, runStage, startCapture, deps }) {
  return {
    db,
    store,
    now: () => clock.t,
    runner: "test",
    runStage,
    deps: deps ?? ((onProgress) => ({ ai: { calls: [] }, fetcher: async () => null, onProgress, now: () => new Date(clock.t) })),
    loadInput: (row, stage) => stageInput({ db, store, fetcher: async () => null, raterId: row.raterId, capture: row.capture, stage }),
    startCapture: startCapture ?? (async () => ({ status: "none", reason: "no browser in this test" })),
    capturePollMs: 1,
  };
}

/** One logged model call. */
const call = (usd, extra = {}) => ({ stage: "site", model: "claude-sonnet-5-6", servedBy: "claude-sonnet-5-6", attempt: 1, images: 0, inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0, ms: 1, usd, ok: true, stopReason: "end_turn", ...extra });

/** Writes down what an audit's model calls cost (what they may cost is tests/presence-audit-spend.test.mjs). */
const spend = (db, id, usd) => spendGate(db, id).settle(0, usd);

async function start(db, { now = T0 } = {}) {
  const outline = await outlineInput(db, ME);
  const targets = siteTargets(outline.profile);
  const out = await queueAudit(db, { raterId: ME, plan: jobPlan(outline.input), capture: targets.site ? { status: "wanted", site: targets.site, also: targets.also, env: "test", name: "Ada Lovelace" } : null, now });
  return out;
}

const sitePortrait = (n, extra = {}) => ({ id: `site-portrait-${n}`, label: `picture ${n}`, data: makeJpeg(200 + n, 200), where: "first screen", firstScreen: true, shownWidth: 200, shownHeight: 200, alt: "Ada", src: `https://ada.example/p${n}.jpg`, ...extra });

/** A capture as the browser returns it. */
function fakeCapture() {
  const shot = (id) => ({ id, label: id, data: makePng(40, 30) });
  return {
    perf: { ttfbMs: 120, lcpMs: 900 },
    phoneLayout: { scrollWidth: 390, viewportWidth: 390 },
    contrast: null,
    firstProjectScreens: 1.5,
    pageErrors: [],
    firstScreen: { text: "Ada Lovelace" },
    renderedHtml: "<html><body><h1>Ada Lovelace</h1></body></html>",
    desktopTop: shot("site-desktop-top"),
    phoneTop: shot("site-phone-top"),
    desktopSections: [shot("site-desktop-2"), shot("site-desktop-3")],
    phoneSections: [shot("site-phone-2")],
    portraits: [sitePortrait(1)],
  };
}

// ---------------------------------------------------------------------------
// Keys and stores
// ---------------------------------------------------------------------------

test("presence keys: an upload, an audit's file, and nothing else", () => {
  const id = newAuditId();
  assert.match(id, AUDIT_ID);
  assert.notEqual(newAuditId(), id);
  const key = auditKey("production", id, "site-desktop-top.png");
  assert.equal(key, `private/presence/production/audits/${id}/site-desktop-top.png`);
  assert.ok(AUDIT_KEY.test(key) && isPresenceKey(key));
  assert.ok(FILE_KEY.test(`private/presence/test/${"a".repeat(43)}`));
  for (const bad of ["../x.png", "a/b.png", "x.exe", "X.png", ".png", "a b.png"]) assert.throws(() => auditKey("test", id, bad), /not an audit file name/, bad);
  assert.throws(() => auditKey("test", "short", "a.png"));
  for (const bad of [null, "", "shots/a.png", `private/presence/test/audits/${id}/../../x.png`, `private/presence/test/${"a".repeat(42)}`, `private/presence/TEST/${"a".repeat(43)}`, `xprivate/presence/test/${"a".repeat(43)}`]) {
    assert.equal(isPresenceKey(bad), false, String(bad));
  }
  assert.equal(envSlug("Production!"), "production");
  assert.equal(envSlug(undefined), "local");
  assert.equal(contentTypeOf("a/b.jpg"), "image/jpeg");
  assert.equal(contentTypeOf("a/b.html"), "text/html; charset=utf-8");
});

test("a folder store keeps files by key, inside its folder, and refuses any other key", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "presence-store-"));
  const store = folderStore(dir);
  const key = auditKey("test", newAuditId(), "a.png");
  await store.put(key, makePng(4, 4), "image/png");
  assert.deepEqual(fs.readdirSync(dir), [localName(key)]);
  assert.ok(!localName(key).includes("/"));
  assert.deepEqual(Buffer.from(await store.get(key)), Buffer.from(makePng(4, 4)));
  await assert.rejects(store.put("../escape.png", makePng(4, 4), "image/png"), /not a presence file key/);
  assert.equal(await store.get("../../etc/passwd"), null);
  await store.delete([key, "../escape.png"]);
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.equal(await store.get(key), null);
});

test("the bucket and S3 stores send only presence keys, and delete in batches", async () => {
  const calls = [];
  const bucket = {
    get: async (key) => (calls.push(["get", key]), { arrayBuffer: async () => new Uint8Array([1, 2]).buffer }),
    put: async (key, _bytes, options) => void calls.push(["put", key, options.httpMetadata.contentType]),
    delete: async (keys) => void calls.push(["delete", keys.length]),
  };
  const r2 = bucketStore(bucket);
  const key = auditKey("production", newAuditId(), "a.png");
  await r2.put(key, new Uint8Array([1]), "image/png");
  assert.deepEqual([...(await r2.get(key))], [1, 2]);
  assert.equal(await r2.get("shots/someone-else.png"), null);
  await assert.rejects(r2.put("shots/x.png", new Uint8Array([1]), "image/png"));
  await r2.delete([...Array.from({ length: 1500 }, () => key), "shots/x.png"]);
  assert.deepEqual(calls, [["put", key, "image/png"], ["get", key], ["delete", 1000], ["delete", 500]]);

  const sent = [];
  class Cmd {
    constructor(input) {
      this.input = input;
    }
  }
  class GetObjectCommand extends Cmd {}
  class PutObjectCommand extends Cmd {}
  class DeleteObjectsCommand extends Cmd {}
  const s3 = s3Store({
    bucket: "portfoliorank-private",
    commands: { GetObjectCommand, PutObjectCommand, DeleteObjectsCommand },
    send: async (command) => {
      sent.push([command.constructor.name, command.input]);
      if (command instanceof GetObjectCommand) return { Body: { transformToByteArray: async () => new Uint8Array([9]) } };
      return {};
    },
  });
  await s3.put(key, new Uint8Array([9]), "image/png");
  assert.deepEqual([...(await s3.get(key))], [9]);
  await s3.delete([key, "other/key"]);
  await assert.rejects(s3.put("other/key", new Uint8Array([1]), "image/png"));
  assert.deepEqual(sent.map((s) => s[0]), ["PutObjectCommand", "GetObjectCommand", "DeleteObjectsCommand"]);
  assert.deepEqual(sent[0][1], { Bucket: "portfoliorank-private", Key: key, Body: new Uint8Array([9]), ContentType: "image/png" });
  assert.deepEqual(sent[2][1].Delete.Objects, [{ Key: key }]);
});

test("a capture is stored as files and a manifest, and read back as the engine takes it", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "presence-cap-"));
  const store = folderStore(dir);
  const auditId = newAuditId();
  const extra = { url: "https://engines.example/", capture: { desktopTop: { id: "also-1", label: "engines", data: makePng(20, 20) }, renderedHtml: "<p>engines</p>" } };
  const manifest = await saveCapture(store, { env: "test", auditId }, { url: "https://ada.example/", capture: fakeCapture(), also: [extra] }, { now: new Date(T0) });
  assert.equal(manifest.version, 1);
  assert.equal(manifest.keys.length, 9, "five screens, one portrait, the page, and the other site's screen and page");
  assert.ok(manifest.keys.every((k) => AUDIT_KEY.test(k) && k.includes(`/audits/${auditId}/`)));
  assert.equal(fs.readdirSync(dir).length, 9);
  assert.equal(JSON.stringify(manifest).includes("base64"), false);
  assert.ok(JSON.stringify(manifest).length < 4000, "the manifest holds no picture");
  assert.deepEqual(manifest.site.measured.perf, { ttfbMs: 120, lcpMs: 900 });
  assert.deepEqual([...manifestImages(manifest).keys()].sort(), ["also-1", "site-desktop-2", "site-desktop-3", "site-desktop-top", "site-phone-2", "site-phone-top", "site-portrait-1"]);

  const nothing = await loadCapture(store, manifest);
  assert.equal(nothing.capture, undefined, "a stage that looks at no pictures loads none");
  const screens = await loadCapture(store, manifest, { screens: true });
  assert.equal(screens.capture.renderedHtml, "<html><body><h1>Ada Lovelace</h1></body></html>");
  assert.equal(screens.capture.desktopSections.length, 2);
  assert.deepEqual(Buffer.from(screens.capture.phoneTop.data), Buffer.from(makePng(40, 30)));
  assert.equal(screens.capture.firstProjectScreens, 1.5);
  assert.equal(screens.also.get("https://engines.example/").renderedHtml, "<p>engines</p>");
  assert.deepEqual(screens.portraits, []);
  const { portraits } = await loadCapture(store, manifest, { portraits: true });
  assert.equal(portraits.length, 1);
  assert.equal(portraits[0].where, "first screen");
  assert.equal(portraits[0].src, "https://ada.example/p1.jpg");
  // No capture, or a manifest pointing outside presence's keys: nothing is read.
  assert.deepEqual(await loadCapture(store, null, { screens: true, portraits: true }), { capture: undefined, also: new Map(), portraits: [] });
  const forged = JSON.parse(JSON.stringify(manifest));
  forged.site.desktopTop.key = "shots/someone-else.png";
  forged.site.html = "../../etc/passwd";
  const read = await loadCapture(store, forged, { screens: true });
  assert.equal(read.capture.desktopTop, undefined);
  assert.equal(read.capture.renderedHtml, undefined);
  assert.equal(manifestImages(forged).has("site-desktop-top"), false);
});

test("the words a page showed are a file of their own, and a portrait keeps how the page drew it", async () => {
  const store = folderStore(fs.mkdtempSync(path.join(os.tmpdir(), "presence-words-")));
  const auditId = newAuditId();
  const words = { text: "Ada Lovelace\nEngines", phoneOnly: ["Call me from here"], aside: ["The second slide"], hidden: ["The feed is not live"] };
  const portrait = { ...sitePortrait(1), fileWidth: 1200, fileHeight: 900, onPhone: false };
  const manifest = await saveCapture(store, { env: "test", auditId }, { url: "https://ada.example/", capture: { ...fakeCapture(), words, portraits: [portrait] } });
  assert.ok(manifest.keys.includes(manifest.site.words) && AUDIT_KEY.test(manifest.site.words), "it is deleted with the audit's other files");
  assert.ok(!JSON.stringify(manifest).includes("Engines"), "the row does not hold the page's text");
  const { capture, portraits } = await loadCapture(store, manifest, { screens: true, portraits: true });
  assert.deepEqual(capture.words, words);
  assert.deepEqual([portraits[0].fileWidth, portraits[0].fileHeight, portraits[0].onPhone], [1200, 900, false]);
  // A damaged file, or a capture from before words were kept: the page's own code is read instead.
  await store.put(manifest.site.words, new TextEncoder().encode("{not json"), "application/json");
  assert.equal((await loadCapture(store, manifest, { screens: true })).capture.words, undefined);
  delete manifest.site.words;
  assert.equal((await loadCapture(store, manifest, { screens: true })).capture.words, undefined);
});

// ---------------------------------------------------------------------------
// One at a time, and the daily cap
// ---------------------------------------------------------------------------

test("one audit at a time per account: a second start is told which one is running", async () => {
  const { db } = await withProfile();
  const first = await start(db);
  assert.match(first.id, AUDIT_ID);
  const second = await start(db);
  assert.deepEqual(second, { error: "running", id: first.id });
  assert.equal(await startedToday(db, ME, { now: T0 }), 1, "the refused start does not count");
  // Another account is not held up.
  await ensureProfile(db, { raterId: "gh:202", login: "bob" });
  const other = await queueAudit(db, { raterId: "gh:202", plan: ["github", "critic"], now: T0 });
  assert.match(other.id, AUDIT_ID);
  // The database itself refuses a second active row, whatever the code read first.
  await assert.rejects(db.execute({ sql: "INSERT INTO presence_audits (id, rater_id, status, plan, created_at) VALUES (?, ?, 'running', '[]', ?)", args: [newAuditId(), ME, new Date(T0).toISOString()] }), /UNIQUE/i);
  // Two starts at the same moment: one wins, the other is told about it, and one is counted.
  const { db: db2 } = await withProfile();
  const both = await Promise.all([start(db2), start(db2)]);
  assert.equal(both.filter((o) => "id" in o && !("error" in o)).length, 1);
  assert.equal(both.filter((o) => o.error === "running").length, 1);
  assert.equal(await startedToday(db2, ME, { now: T0 }), 1);
});

test("the daily cap: so many audits a day, the count comes back with a new day, and a failed start is not counted", async () => {
  const { db } = await withProfile();
  assert.equal(AUDITS_PER_DAY, 3);
  for (let i = 0; i < AUDITS_PER_DAY; i++) {
    const out = await start(db, { now: T0 + i * 1000 });
    assert.match(out.id, AUDIT_ID, `audit ${i + 1} starts`);
    await db.execute({ sql: "UPDATE presence_audits SET status = 'done', score = 70, surfaces = '{}', finished_at = created_at WHERE id = ?", args: [out.id] });
  }
  assert.deepEqual(await start(db, { now: T0 + 60_000 }), { error: "daily_limit" });
  assert.equal(await startedToday(db, ME, { now: T0 }), AUDITS_PER_DAY, "the refused one is not counted");
  assert.equal(await activeAudit(db, ME, { now: T0 + 60_000 }), null, "and leaves no row behind");
  // The next UTC day starts from zero.
  const tomorrow = T0 + 24 * 3600_000;
  const next = await start(db, { now: tomorrow });
  assert.match(next.id, AUDIT_ID);
  assert.equal(await startedToday(db, ME, { now: tomorrow }), 1);
  // An audit that ends having cost the person nothing gives its count back.
  await failAudit(db, next.id, "It is not set up.", { now: tomorrow });
  assert.equal(await startedToday(db, ME, { now: tomorrow }), 0);
  // One that failed after real work keeps its count.
  const again = await start(db, { now: tomorrow + 1000 });
  await spend(db, again.id, 0.5);
  await failAudit(db, again.id, "Stopped.", { now: tomorrow + 2000 });
  assert.equal(await startedToday(db, ME, { now: tomorrow }), 1);
});

test("the site's limit: all accounts together get so many audits and so many dollars a day", async () => {
  const { db } = await withProfile();
  const as = (n, now = T0) => queueAudit(db, { raterId: `gh:${1000 + n}`, plan: ["github"], now });
  for (const n of [50, ...Array.from({ length: SITE_AUDITS_PER_DAY + 4 }, (_, i) => i)]) await ensureProfile(db, { raterId: `gh:${1000 + n}`, login: `site-${n}` });
  const started = await Promise.all(Array.from({ length: SITE_AUDITS_PER_DAY + 4 }, (_, i) => as(i)));
  assert.equal(started.filter((o) => "id" in o).length, SITE_AUDITS_PER_DAY, "at the same moment, never one more");
  const refused = started.findIndex((o) => o.error === "site_limit");
  assert.ok(refused >= 0);
  assert.equal(await startedToday(db, `gh:${1000 + refused}`, { now: T0 }), 0, "a refused start is not the account's to pay");
  assert.equal((await db.execute("SELECT count(*) AS n FROM presence_audits")).rows[0].n, SITE_AUDITS_PER_DAY);
  assert.match((await as(50, T0 + 24 * 3600_000)).id, AUDIT_ID, "the next day starts from zero");
});

test("the budget counts running audits as their reservation and finished ones as their cost", async () => {
  const { db } = await freshDb();
  for (const id of ["a", "b"]) assert.ok(await reserveSpend(db, id, { now: T0 }));
  assert.equal((await spendToday(db, { now: T0 })).usd, 2 * RESERVE_USD);
  await spend(db, "a", 2);
  await settleSpend(db, "a");
  await spend(db, "b", RESERVE_USD + 3);
  assert.equal((await spendToday(db, { now: T0 })).usd, 2 + RESERVE_USD + 3, "a running audit past its reservation counts as what it spent");
  await spend(db, "a", SITE_USD_PER_DAY);
  assert.equal(await reserveSpend(db, "c", { now: T0 }), false);
  assert.equal((await spendToday(db, { now: T0 })).full, true);
});

test("the owner is alerted at half of the day's limit and when it is used up", async () => {
  const { db } = await freshDb();
  const keys = async () => (await spendConditions(db, { now: T0 })).map((c) => c.key);
  for (let i = 0; i < SITE_AUDITS_PER_DAY; i++) {
    if (i === SITE_AUDITS_PER_DAY / 2 - 1) assert.deepEqual(await keys(), []);
    assert.ok(await reserveSpend(db, `a${i}`, { now: T0 }));
    if (i === SITE_AUDITS_PER_DAY / 2 - 1) assert.deepEqual(await keys(), [SPEND_ALERT_KEYS[0]]);
  }
  assert.deepEqual(await keys(), [SPEND_ALERT_KEYS[1]]);
  assert.deepEqual(await spendConditions(db, { now: T0 + 24 * 3600_000 }), []);
});

test("a failed audit that asked the model keeps its count, also when the runner died or the stage threw", async () => {
  const { db, store } = await withProfile();
  const clock = { t: T0 };
  // The stage asks the model, then breaks, three times over.
  const first = await start(db);
  const judge = async ({ spend: gate }) => {
    assert.equal(await gate.hold(0.4), "held");
    await gate.settle(0.4, 0.1);
  };
  const deps = () => ({ ai: { model: "m", calls: [], judge }, fetcher: async () => null });
  const runStage = async (_input, _state, stage, { ai }) => {
    await ai.judge({ stage });
    throw new Error("the runner lost its connection");
  };
  const out = await runToEnd(context({ db, store, clock, deps, runStage }), first.id, { sleep: async () => {} });
  assert.equal(out.status, "failed");
  assert.equal((await getAuditLight(db, first.id)).error, `${RUNNER_ERROR} ${COUNTED}`);
  assert.equal(Math.round((await spentOn(db, first.id)) * 100), 30, "every try's bill is written down");
  assert.equal(await startedToday(db, ME, { now: T0 }), 1);
  assert.equal((await spendToday(db, { now: T0 })).audits, 1);
  // The runner is gone in the middle of a stage: what it spent is unknown, so it is not free.
  const second = await start(db, { now: T0 + 1000 });
  await claimAudit(db, second.id, { lease: "lost", now: T0 + 1000 });
  assert.equal(await spendGate(db, second.id).hold(1.3), "held");
  assert.equal(await activeAudit(db, ME, { now: T0 + STALLED_MS + 5000 }), null);
  assert.equal((await getAuditLight(db, second.id)).error, `It was cut off part way. ${COUNTED}`);
  assert.equal(await startedToday(db, ME, { now: T0 }), 2);
  assert.equal(await spentOn(db, second.id), 1.3, "and counted at the most it can have cost");
});

test("a log of calls adds up: a refused one is free, one nobody can price counts as the most it can cost", () => {
  assert.equal(countedUsd([call(0.5), call(0, { ok: false, rejected: true, atMostUsd: 1.3 }), call(null, { atMostUsd: 2 })]), 2.5);
});

test("a running audit whose runner is gone is failed the next time anyone looks, and the account can start again", async () => {
  const { db } = await withProfile();
  const { id } = await start(db);
  const clock = { t: T0 };
  await advance(context({ db, store: folderStore(os.tmpdir()), clock, runStage: fakeStage() }), id);
  assert.equal((await activeAudit(db, ME, { now: T0 + STALLED_MS - 1000 }))?.id, id, "still alive just inside the limit");
  assert.equal(await activeAudit(db, ME, { now: T0 + STALLED_MS + 1000 }), null);
  const row = await getAuditLight(db, id);
  assert.equal(row.status, "failed");
  assert.match(row.error, /cut off part way/);
  assert.equal(await startedToday(db, ME, { now: T0 }), 0, "its count for the day came back");
  const again = await start(db, { now: T0 + STALLED_MS + 2000 });
  assert.match(again.id, AUDIT_ID);
});

test("one runner at a time: a second runner that reaches the audit mid-stage waits and runs nothing, and a dead runner's hold runs out", async () => {
  const { db, store } = await withProfile();
  const { id } = await start(db);
  const clock = { t: T0 };
  const log = [];
  const real = fakeStage({ log });
  let open;
  const gate = new Promise((ok) => (open = ok));
  let entered;
  const inside = new Promise((ok) => (entered = ok));
  const slow = async (...args) => {
    entered();
    await gate;
    return real(...args);
  };
  const first = context({ db, store, clock, runStage: slow });
  const second = context({ db, store, clock, runStage: real });
  await advance(first, id); // the capture step
  // The first runner is inside the GitHub stage (minutes of model time, in life).
  const working = advance(first, id);
  await inside;
  assert.deepEqual(await advance(second, id), { status: "wait", ms: BUSY_POLL_MS }, "the second runner is told to look again");
  assert.deepEqual(log, [], "and ran no stage of its own");
  open();
  assert.deepEqual(await working, { status: "continue" });
  assert.deepEqual(log.map((l) => l.stage), ["github"], "the stage ran once");
  const held = (await db.execute({ sql: "SELECT lease, lease_until FROM presence_audits WHERE id = ?", args: [id] })).rows[0];
  assert.equal(held.lease, null, "a finished step gives the audit back");
  // With the audit free, either runner takes the next step at once.
  assert.deepEqual(await advance(second, id), { status: "continue" });
  assert.deepEqual(log.map((l) => l.stage), ["github", "resume"]);

  // A runner that died mid-stage never gives the audit back: its hold runs out instead.
  assert.equal(await claimAudit(db, id, { lease: "dead-runner", now: clock.t }), "taken");
  assert.deepEqual(await advance(second, id), { status: "wait", ms: BUSY_POLL_MS });
  assert.equal(await renewLease(db, id, "someone-else", { now: clock.t }), false, "only the holder can keep it");
  clock.t += LEASE_MS + 1000;
  assert.deepEqual(await advance(second, id), { status: "continue" }, "after the hold ran out the next runner goes on");
  assert.deepEqual(log.map((l) => l.stage), ["github", "resume", "linkedin"]);
  // A finished audit is nobody's to take.
  await db.execute({ sql: "UPDATE presence_audits SET status = 'done' WHERE id = ?", args: [id] });
  assert.equal(await claimAudit(db, id, { lease: "late", now: clock.t }), "gone");
  assert.equal(await claimAudit(db, "nope", { lease: "late", now: clock.t }), "gone");
});

// ---------------------------------------------------------------------------
// The state machine
// ---------------------------------------------------------------------------

test("the plan: stages that need no browser first, then the ones that read the capture, then together and the critic", async () => {
  const { db } = await withProfile();
  const { input } = await outlineInput(db, ME);
  assert.deepEqual(jobPlan(input), ["github", "resume", "linkedin", "site", "photo", "together", "critic"]);
  assert.deepEqual(NEEDS_CAPTURE, ["site", "photo"]);
  assert.deepEqual(jobPlan({ subject: {}, github: { login: "ada" } }), ["github", "photo", "together", "critic"]);
  assert.deepEqual(jobPlan({ subject: {}, site: { url: "https://a.example/" } }), ["site", "critic"]);
  assert.deepEqual(jobPlan({ subject: {} }), []);
});

test("an audit runs to its end one step at a time, saves after every stage, and narrates as it goes", async () => {
  const { db, store } = await withProfile();
  const { id } = await start(db);
  const clock = { t: T0 };
  const log = [];
  const ctx = context({ db, store, clock, runStage: fakeStage({ log }) });

  // Step 1 takes the audit and asks for the capture (none here).
  assert.deepEqual(await advance(ctx, id), { status: "continue" });
  let row = await getAudit(db, id);
  assert.equal(row.status, "running");
  assert.equal(row.runner, "test");
  assert.equal(row.capture.status, "none");
  assert.equal(row.capture.site, "https://ada.example/", "the sites the audit started with stay in the row");
  assert.equal(row.state.steps.length, 1);
  assert.match(row.state.steps[0].log, /no browser capture this time \(no browser in this test\)/);
  assert.deepEqual(await stepsAfter(db, id), row.state.steps);

  // Each next step runs one stage and saves the state.
  const seen = [];
  for (let i = 0; i < 20; i++) {
    clock.t += 60_000;
    const out = await advance(ctx, id);
    row = await getAudit(db, id);
    if (out.status !== "continue") {
      assert.deepEqual(out, { status: "done" });
      break;
    }
    seen.push([...row.state.done]);
    assert.equal(row.status, "running");
    assert.equal(row.stage, row.state.done.at(-1));
    assert.equal(Date.parse(row.heartbeatAt), clock.t, "every step moves the heartbeat");
    assert.deepEqual(await stepsAfter(db, id), row.state.steps, "the steps the page reads are the steps in the state");
  }
  assert.deepEqual(seen.at(-1), ["github", "resume", "linkedin", "site", "photo", "together", "critic"]);
  assert.deepEqual(seen.map((d) => d.length), [1, 2, 3, 4, 5, 6, 7], "one stage a step");
  assert.deepEqual(log.map((l) => l.stage), ["github", "resume", "linkedin", "site", "photo", "together", "critic"]);

  // The result is stored with its scores copied out; the working state and the live steps are gone.
  assert.equal(row.status, "done");
  assert.equal(row.state, null);
  assert.equal(row.stage, null);
  assert.equal(row.score, 100);
  assert.deepEqual(Object.keys(row.surfaces).sort(), ["github", "linkedin", "photo", "resume", "site", "together"]);
  assert.equal(row.result.overall.score, 100);
  assert.equal(row.result.headline, "A clear profile with two quick wins.");
  assert.equal(row.result.subject.siteUrl, "https://ada.example/");
  assert.equal(row.result.usage.calls.length, 7);
  assert.equal(row.result.usage.usd, 0.07);
  assert.deepEqual(await stepsAfter(db, id), []);
  assert.ok(row.result.steps.length >= 15, "the result keeps the whole narration");
  assert.deepEqual(await advance(ctx, id), { status: "done" }, "a step after the end changes nothing");
  assert.equal(await activeAudit(db, ME, { now: clock.t }), null);
});

test("stepsAfter gives only what a poll has not seen yet", async () => {
  const { db, store } = await withProfile();
  const { id } = await start(db);
  const clock = { t: T0 };
  const ctx = context({ db, store, clock, runStage: fakeStage() });
  await advance(ctx, id);
  await advance(ctx, id);
  const all = await stepsAfter(db, id);
  assert.deepEqual(all.map((s) => s.seq), [0, 1, 2]);
  assert.deepEqual((await stepsAfter(db, id, 1)).map((s) => s.seq), [2]);
  assert.deepEqual(await stepsAfter(db, id, 2), []);
});

test("a crash resumes: a stage that died half way runs again from the state before it, and finished stages never run twice", async () => {
  const { db, store } = await withProfile();
  const { id } = await start(db);
  const clock = { t: T0 };
  const log = [];
  const throwOn = { stage: "resume", times: 1 };
  const ctx = context({ db, store, clock, runStage: fakeStage({ log, throwOn }) });
  await advance(ctx, id); // capture
  await advance(ctx, id); // github
  // The runner dies inside the resume stage, after it narrated a step.
  const dying = context({
    db,
    store,
    clock,
    runStage: async (input, prior, stage, deps) => {
      deps.onProgress?.({ kind: "start", by: "ai", stage, seq: prior.steps.length, at: new Date(T0).toISOString(), narration: "Reading your resume." });
      throw new Error("the Worker was evicted");
    },
  });
  await assert.rejects(advance(dying, id), /evicted/);
  let row = await getAudit(db, id);
  assert.equal(row.status, "running", "the audit is not failed by a crash: a runner picks it up");
  assert.equal(row.stage, "resume");
  assert.deepEqual(row.state.done, ["github"], "the state is the one saved before the stage");
  assert.equal((await stepsAfter(db, id)).length, row.state.steps.length + 1, "the half-told step is still on the page");

  // A new runner (another process, a Workflow retry) takes it from the row.
  const fresh = context({ db, store, clock, runStage: fakeStage({ log }) });
  const out = await runToEnd(fresh, id, { sleep: async () => {} });
  assert.deepEqual(out, { status: "done" });
  assert.deepEqual(log.map((l) => l.stage), ["github", "resume", "linkedin", "site", "photo", "together", "critic"], "github ran once, resume once to its end");
  row = await getAudit(db, id);
  assert.equal(row.status, "done");
  const seqs = row.result.steps.map((s) => s.seq);
  assert.deepEqual(seqs, seqs.map((_, i) => i), "no step is told twice or left over from the stage that died");
  assert.equal(row.result.steps.filter((s) => s.narration === "Reading your resume.").length, 0);
});

test("the loop runner tries a failing step again, then gives up, fails the audit and gives the count back", async () => {
  const { db, store } = await withProfile();
  const { id } = await start(db);
  const clock = { t: T0 };
  const log = [];
  // Twice is survived.
  const ok = await runToEnd(context({ db, store, clock, runStage: fakeStage({ log, throwOn: { stage: "linkedin", times: 2 } }) }), id, { sleep: async () => {} });
  assert.deepEqual(ok, { status: "done" });
  assert.equal(log.filter((l) => l.stage === "linkedin").length, 3);
  // Three times in a row is not.
  const second = await start(db, { now: T0 + 1000 });
  const out = await runToEnd(context({ db, store, clock, runStage: fakeStage({ throwOn: { stage: "github", times: 99 } }) }), second.id, { sleep: async () => {} });
  assert.deepEqual(out, { status: "failed", error: RUNNER_ERROR });
  const row = await getAuditLight(db, second.id);
  assert.equal(row.status, "failed");
  assert.equal(row.error, `${RUNNER_ERROR} ${NOT_COUNTED}`);
  assert.equal(await startedToday(db, ME, { now: T0 }), 1, "only the finished audit counts");
  assert.deepEqual(await advance(context({ db, store, clock, runStage: fakeStage() }), second.id), { status: "failed", error: `${RUNNER_ERROR} ${NOT_COUNTED}` });
});

test("a surface that cannot be read does not stop the audit; nothing read at all is a failed audit that costs nothing", async () => {
  const { db, store } = await withProfile();
  const { id } = await start(db);
  const clock = { t: T0 };
  assert.deepEqual(await runToEnd(context({ db, store, clock, runStage: fakeStage({ failOn: "site" }) }), id, { sleep: async () => {} }), { status: "done" });
  const row = await getAudit(db, id);
  assert.equal(row.result.surfaces.site.status, "failed");
  assert.equal(row.result.surfaces.site.error, "It could not be reached.");
  assert.equal("site" in row.surfaces, false, "a surface that was not read has no score to show");
  assert.equal(row.result.overall.surfacesRead, 5);

  const all = async (input, prior, stage, deps) => fakeStage({ failOn: stage })(input, prior, stage, deps);
  const second = await start(db, { now: T0 + 1000 });
  const out = await runToEnd(context({ db, store, clock, runStage: all }), second.id, { sleep: async () => {} });
  assert.equal(out.status, "failed");
  const failed = await getAuditLight(db, second.id);
  assert.equal(failed.status, "failed");
  assert.match(failed.error, /^Nothing could be read\. It could not be reached\./);
  assert.equal(await startedToday(db, ME, { now: T0 }), 1);
});

test("without the model key the audit fails at once, says so plainly and is not counted", async () => {
  const { db, store } = await withProfile();
  const { id } = await start(db);
  const clock = { t: T0 };
  const ctx = context({
    db,
    store,
    clock,
    runStage: fakeStage(),
    deps: () => {
      throw new PresenceAiError("missing_key", "ANTHROPIC_API_KEY is not set.");
    },
  });
  const out = await runToEnd(ctx, id, { sleep: async () => {} });
  assert.equal(out.status, "failed");
  assert.match(out.error, /not set up on this site yet/);
  assert.equal(out.error.includes("ANTHROPIC"), false, "the person is not shown a variable's name");
  assert.equal(await startedToday(db, ME, { now: T0 }), 0);
});

test("the capture: asked for once, the stages that need no browser run meanwhile, and the site stage waits for it", async () => {
  const { db, store } = await withProfile();
  const { id } = await start(db);
  const clock = { t: T0 };
  const log = [];
  let asked = 0;
  const ctx = context({ db, store, clock, runStage: fakeStage({ log }), startCapture: async () => (asked++, { status: "waiting", via: "test", run: null }) });
  await advance(ctx, id);
  let row = await getAudit(db, id);
  assert.equal(row.capture.status, "waiting");
  assert.equal(row.capture.via, "test");
  assert.match(row.state.steps[0].narration, /real browser/);
  for (let i = 0; i < 3; i++) assert.deepEqual(await advance(ctx, id), { status: "continue" });
  assert.deepEqual(log.map((l) => l.stage), ["github", "resume", "linkedin"]);
  // Nothing left that can run without it: the runner is told to wait, and nothing runs.
  assert.deepEqual(await advance(ctx, id), { status: "wait", ms: 1 });
  assert.deepEqual(await advance(ctx, id), { status: "wait", ms: 1 });
  assert.equal((await getAuditLight(db, id)).stage, "capture");
  assert.equal(log.length, 3);
  assert.equal(asked, 1, "the capture is asked for once");

  // The capture job writes its manifest into the row; the next step reads it.
  const manifest = await saveCapture(store, { env: "test", auditId: id }, { url: "https://ada.example/", capture: fakeCapture(), also: [{ url: "https://engines.example/", capture: { desktopTop: { id: "also-1", label: "x", data: makePng(8, 8) }, renderedHtml: "<p>e</p>" } }] });
  row = await getAudit(db, id);
  await db.execute({ sql: "UPDATE presence_audits SET capture = ? WHERE id = ?", args: [JSON.stringify({ ...row.capture, status: "ready", manifest }), id] });
  assert.deepEqual(await runToEnd(ctx, id, { sleep: async () => {} }), { status: "done" });
  const site = log.find((l) => l.stage === "site");
  assert.equal(site.hasCapture, true, "the site stage got the screens");
  assert.deepEqual(site.also, [true]);
  assert.deepEqual(log.find((l) => l.stage === "photo").photos, ["site-portrait-1"], "the photo stage got the picture found on the site (no avatar: this test has no network)");
  assert.equal(log.find((l) => l.stage === "github").hasCapture, false, "a stage that looks at no pictures is given none");
  // The finished audit keeps its capture's files for the page to show.
  row = await getAudit(db, id);
  assert.deepEqual(row.capture.manifest.keys, manifest.keys);
  assert.deepEqual(await auditObjectKeys(db, ME), manifest.keys);
});

test("a capture that never arrives is given up on after the wait, and the audit goes on without it", async () => {
  const { db, store } = await withProfile();
  const { id } = await start(db);
  const clock = { t: T0 };
  const log = [];
  const ctx = context({ db, store, clock, runStage: fakeStage({ log }), startCapture: async () => ({ status: "waiting", via: "test" }) });
  for (let i = 0; i < 4; i++) await advance(ctx, id);
  await spend(db, id, 0.9);
  clock.t = T0 + CAPTURE_WAIT_MS - 1000;
  assert.equal((await advance(ctx, id)).status, "wait");
  clock.t = T0 + CAPTURE_WAIT_MS + 1000;
  assert.deepEqual(await advance(ctx, id), { status: "continue" });
  const row = await getAudit(db, id);
  assert.equal(row.capture.status, "timeout");
  assert.match(row.state.steps.at(-1).log, /did not arrive in time/);
  assert.deepEqual(await runToEnd(ctx, id, { sleep: async () => {} }), { status: "done" });
  assert.equal(log.find((l) => l.stage === "site").hasCapture, false);
});

test("an audit with no site asks for no capture", async () => {
  const { db, store } = await withProfile({ site: false });
  const out = await start(db);
  const clock = { t: T0 };
  let asked = 0;
  const log = [];
  const ctx = context({ db, store, clock, runStage: fakeStage({ log }), startCapture: async () => (asked++, { status: "waiting", via: "test" }) });
  assert.deepEqual(await runToEnd(ctx, out.id, { sleep: async () => {} }), { status: "done" });
  assert.equal(asked, 0);
  assert.equal(log.some((l) => l.stage === "site"), false);
  assert.equal((await getAudit(db, out.id)).capture, null);
});

// ---------------------------------------------------------------------------
// Inputs from the profile
// ---------------------------------------------------------------------------

test("the audit's input comes from the profile: who, the sites, the login, the uploads' text, the goal and the roles", async () => {
  const { db, store } = await withProfile();
  const { input, profile } = await outlineInput(db, ME);
  assert.deepEqual(input.subject, { name: "Ada Lovelace", goal: "job", oneLine: "Engineer of analytical engines" });
  assert.deepEqual(input.github, { login: "ada" });
  assert.deepEqual(input.site, { url: "https://ada.example/", also: [{ url: "https://engines.example/" }] });
  assert.deepEqual(input.linkedin, { text: "Ada Lovelace - Engineer. About: I write programs for engines.", profileUrl: "https://www.linkedin.com/in/ada" });
  assert.deepEqual(input.resume, { text: "Ada Lovelace. Staff engineer. Built the first program.", targetRoles: ["Staff engineer"] });
  assert.equal(input.photos, undefined, "pictures are loaded for the photo stage alone");
  assert.deepEqual(siteTargets(profile), { site: "https://ada.example/", also: ["https://engines.example/"] });
  assert.deepEqual(GOALS, { full_time: "job", contract: "contract", customers: "clients" });
  assert.equal(await outlineInput(db, "gh:999"), null, "no profile, no audit");

  // The sites an audit started with are the ones it reads, whatever the profile says later.
  await setProfile(db, { links: [{ kind: "site", url: "https://new.example/" }] });
  const frozen = await stageInput({ db, store, fetcher: async () => null, raterId: ME, capture: { status: "none", site: "https://ada.example/", also: [] }, stage: "site" });
  assert.equal(frozen.site.url, "https://ada.example/");
  const live = await stageInput({ db, store, fetcher: async () => null, raterId: ME, capture: null, stage: "github" });
  assert.equal(live.site.url, "https://new.example/");
});

test("the photo stage's pictures: the avatar fetched from GitHub, the upload from the bucket, the site's from the capture", async () => {
  const { db, store } = await withProfile();
  const upload = makeJpeg(300, 300);
  const objectKey = `private/presence/test/${"p".repeat(43)}`;
  await store.put(objectKey, upload, "image/jpeg");
  await putFile(db, { id: "f-photo", raterId: ME, slot: "photo", format: "jpeg", objectKey, name: "me.jpg", bytes: upload.length });
  await setProfile(db, { photoSource: "upload" });
  const auditId = newAuditId();
  const manifest = await saveCapture(store, { env: "test", auditId }, { url: "https://ada.example/", capture: fakeCapture() });
  const avatar = makePng(64, 64);
  const asked = [];
  const fetcher = async (url) => (asked.push(url), { res: new Response(avatar, { status: 200 }), url });
  const input = await stageInput({ db, store, fetcher, raterId: ME, capture: { status: "ready", site: "https://ada.example/", also: [], manifest }, stage: "photo" });
  assert.deepEqual(asked, ["https://avatars.githubusercontent.com/u/101?v=4&s=460"]);
  assert.deepEqual(
    input.photos.map((p) => [p.image.id, p.shownOn, Boolean(p.uploaded), Boolean(p.found)]),
    [
      ["avatar-github", ["GitHub avatar"], false, false],
      ["photo-upload", ["PortfolioRank profile"], true, false],
      ["site-portrait-1", ["ada.example first screen"], false, true],
    ]
  );
  assert.equal(input.site.capture, undefined, "the photo stage is not given the site's screens");
  // GitHub not answering leaves the other pictures.
  const without = await stageInput({ db, store, fetcher: async () => ({ res: new Response("no", { status: 404 }), url: "" }), raterId: ME, capture: null, stage: "photo" });
  assert.deepEqual(without.photos.map((p) => p.image.id), ["photo-upload"]);
  // Back to the avatar: the upload is not in use, so it is not even read, and the avatar is the profile's picture.
  await setProfile(db, { photoSource: "github" });
  const reads = [];
  const back = await stageInput({ db, store: { ...store, get: async (key) => (reads.push(key), store.get(key)) }, fetcher, raterId: ME, capture: null, stage: "photo" });
  assert.deepEqual([back.photos.map((p) => [p.image.id, p.shownOn]), reads], [[["avatar-github", ["GitHub avatar", "PortfolioRank profile"]]], []]);
});

// ---------------------------------------------------------------------------
// Photo discovery
// ---------------------------------------------------------------------------

const cand = (over = {}) => ({ src: "https://a.example/x.jpg", alt: "", width: 200, height: 200, top: 100, firstScreen: true, round: false, hint: false, named: false, inAbout: false, inWork: false, repeated: 1, background: false, ...over });

test("portraits on a page are picked from layout: the likeliest on the first screen, then the ones that say what they are", () => {
  const hero = cand({ src: "https://a.example/me.jpg", round: true, named: true, width: 320, height: 320 });
  const about = cand({ src: "https://a.example/about.jpg", top: 2400, firstScreen: false, inAbout: true, hint: true, round: true });
  const project = cand({ src: "https://a.example/project.png", top: 1200, firstScreen: false, inWork: true, width: 800, height: 500 });
  const logos = [1, 2, 3, 4].map((n) => cand({ src: `https://a.example/logo${n}.png`, repeated: 4, top: 1800, firstScreen: false, round: true }));
  const banner = cand({ src: "https://a.example/banner.jpg", width: 1200, height: 400, background: true });
  const picked = pickPortraits([project, ...logos, about, banner, hero]);
  assert.deepEqual(picked.map((c) => c.src), ["https://a.example/me.jpg", "https://a.example/about.jpg"]);
  assert.ok(portraitScore(hero) > portraitScore(about) && portraitScore(about) > portraitScore(project));
  // A grid of round team faces is not the owner, unless one carries their name.
  assert.deepEqual(pickPortraits(logos), []);
  assert.deepEqual(pickPortraits([...logos.slice(0, 3), { ...logos[3], named: true }]).map((c) => c.src), ["https://a.example/logo4.png"]);
  // A plain image on the first screen counts when nothing better is there; a screenshot inside the work section does not.
  assert.deepEqual(pickPortraits([cand({ src: "https://a.example/plain.jpg", width: 400, height: 400 })]).map((c) => c.src), ["https://a.example/plain.jpg"]);
  assert.deepEqual(pickPortraits([cand({ inWork: true, width: 400, height: 400 })]), []);
  // The same file twice (srcset variants, a query string) is one picture, and there is a ceiling.
  const many = [1, 2, 3, 4, 5].map((n) => cand({ src: `https://a.example/p${n}.jpg`, round: true, named: true, top: n * 900, firstScreen: n === 1 }));
  assert.equal(pickPortraits(many).length, 3);
  assert.equal(pickPortraits(many, { max: 1 }).length, 1);
  assert.equal(pickPortraits([hero, { ...hero, src: "https://a.example/me.jpg?w=640" }]).length, 1);
  assert.deepEqual(pickPortraits([]), []);
});

test("photos are found, not labelled: each picture once, with every place it is shown", async () => {
  const avatar = makePng(64, 64);
  const upload = makeJpeg(300, 300);
  // The avatar is the photo in use; the site shows it too (same bytes), plus one other picture.
  const found = await discoverPhotos({
    avatar: { data: avatar, userId: "101" },
    portraits: [sitePortrait(1, { data: avatar }), sitePortrait(2, { where: "further down the page", firstScreen: false })],
    siteHost: "ada.example",
  });
  assert.deepEqual(
    found.map((p) => [p.image.id, p.shownOn, Boolean(p.found)]),
    [
      ["avatar-github", [SHOWN.github, SHOWN.profile, "ada.example first screen"], false],
      ["site-portrait-2", ["ada.example further down the page"], true],
    ]
  );
  // The site serves the avatar straight from GitHub: the same picture by its address, whatever the bytes.
  const hot = await discoverPhotos({ avatar: { data: avatar, userId: "101" }, portraits: [sitePortrait(1, { src: "https://avatars.githubusercontent.com/u/101?v=4&s=200" })], siteHost: "ada.example" });
  assert.deepEqual(hot.map((p) => [p.image.id, p.shownOn]), [["avatar-github", [SHOWN.github, SHOWN.profile, "ada.example first screen"]]]);
  // Someone else's avatar on the page is not theirs.
  const other = await discoverPhotos({ avatar: { data: avatar, userId: "101" }, portraits: [sitePortrait(1, { src: "https://avatars.githubusercontent.com/u/999?v=4" })], siteHost: "ada.example" });
  assert.deepEqual(other.map((p) => p.image.id), ["avatar-github", "site-portrait-1"]);
  assert.equal(avatarUserId("https://avatars.githubusercontent.com/u/101?v=4"), "101");
  assert.equal(avatarUserId("https://avatars.githubusercontent.com.evil.example/u/101"), null);
  assert.equal(avatarUserId("https://example.com/u/101"), null);

  // An uploaded photo in use is the profile's picture; the avatar is then GitHub's alone.
  const both = await discoverPhotos({ avatar: { data: avatar, userId: "101" }, upload: { data: upload }, portraits: [sitePortrait(1, { data: upload })], siteHost: "ada.example" });
  assert.deepEqual(
    both.map((p) => [p.image.id, p.shownOn, Boolean(p.uploaded), Boolean(p.found)]),
    [
      ["avatar-github", [SHOWN.github], false, false],
      ["photo-upload", [SHOWN.profile, "ada.example first screen"], true, false],
    ]
  );
  // The upload is the same file as the avatar: one picture, known to be handed to us.
  const same = await discoverPhotos({ avatar: { data: avatar, userId: "101" }, upload: { data: avatar } });
  assert.deepEqual(same.map((p) => [p.image.id, p.shownOn, p.uploaded]), [["avatar-github", [SHOWN.github, SHOWN.profile], true]]);
  // Nothing at all, or only the site's pictures.
  assert.deepEqual(await discoverPhotos({}), []);
  const only = await discoverPhotos({ portraits: [sitePortrait(1)], siteHost: "" });
  assert.deepEqual(only.map((p) => [p.image.id, p.shownOn, p.found]), [["site-portrait-1", ["their site first screen"], true]]);
});

test("the photo stage keeps a picture found on the site only when the model sees one person in it", async () => {
  const verdicts = aiKeys("photo").map((criterion) => ({ criterion, status: "pass", note: `${criterion} looked at.`, evidence: [] }));
  const image = async (id, label) => ({ id, label, data: await makeJpeg(400, 400) });
  const photos = async () => [
    { image: await image("avatar-github", "GitHub avatar"), shownOn: ["GitHub avatar"] },
    { image: await image("site-portrait-1", "picture on their site"), shownOn: ["their site first screen", "their site about section"], found: true },
    { image: await image("site-portrait-2", "picture on their site"), shownOn: ["their site work section"], found: true },
  ];
  const run = async (judged) => {
    const asked = [];
    const ai = {
      model: "scripted",
      calls: [],
      judge: async (req) => {
        asked.push(req);
        return { summary: "s", photos: judged, same_picture_groups: [], advice: [], verdict: "v", findings: [], caveats: [] };
      },
    };
    const state = await engineRunStage({ subject: {}, photos: await photos() }, createState(new Date(T0)), "photo", { ai, fetcher: async () => null, now: () => new Date(T0), onProgress: () => {} });
    return { photo: state.surfaces.photo, asked };
  };

  // The likeliest picture on the site is a team photo, and another is a product screenshot: both are left out and said so.
  const { photo, asked } = await run([
    { id: "avatar-github", kind: "photograph", people: 1, description: "A headshot.", verdicts },
    { id: "site-portrait-1", kind: "photograph", people: 4, description: "Four people at a table.", verdicts },
    { id: "site-portrait-2", kind: "not_a_person", people: 0, description: "A screenshot of an app.", verdicts },
  ]);
  const listing = asked[0].parts.filter((p) => p.type === "text").map((p) => p.text).join("\n");
  assert.equal(listing.match(/We found this one on their site/g)?.length, 2, "the model is told which pictures were found by layout, not given");
  assert.equal(photo.status, "read");
  assert.equal(photo.facts.primary, "avatar-github", "a left-out picture is never the one the person is scored on, however many places show it");
  assert.deepEqual(photo.facts.photos.map((p) => [p.id, Boolean(p.found), Boolean(p.leftOut)]), [["avatar-github", false, false], ["site-portrait-1", true, true], ["site-portrait-2", true, true]]);
  assert.deepEqual(photo.caveats, [
    "A picture found on your site was left out, because it does not look like a picture of one person: Four people at a table. (their site first screen, their site about section).",
    "A picture found on your site was left out, because it does not look like a picture of one person: A screenshot of an app. (their site work section).",
  ]);
  assert.match(photo.checks.find((c) => c.id === "photo.same_image").note, /^We know of only one place this picture is shown/, "and it does not count as a place the person's photo is shown");

  // One person in it: it stays, and being shown in the most places it is the one scored.
  const kept = await run([
    { id: "avatar-github", kind: "illustration", people: 1, description: "A drawing.", verdicts },
    { id: "site-portrait-1", kind: "photograph", people: 1, description: "A headshot.", verdicts },
    { id: "site-portrait-2", kind: "illustration", people: 1, description: "A drawn portrait.", verdicts },
  ]);
  assert.equal(kept.photo.facts.primary, "site-portrait-1");
  assert.deepEqual(kept.photo.facts.photos.map((p) => Boolean(p.leftOut)), [false, false, false]);
  assert.deepEqual(kept.photo.caveats, []);

  // Nothing but pictures that are not a person: the surface fails with a plain reason instead of scoring a logo.
  const none = await engineRunStage(
    { subject: {}, photos: (await photos()).slice(1) },
    createState(new Date(T0)),
    "photo",
    { ai: { model: "scripted", calls: [], judge: async () => ({ summary: "s", photos: [{ id: "site-portrait-1", kind: "logo_or_graphic", people: 0, description: "A logo.", verdicts }, { id: "site-portrait-2", kind: "not_a_person", people: 0, description: "A room.", verdicts }], same_picture_groups: [], advice: [], verdict: "v", findings: [], caveats: [] }) }, fetcher: async () => null, now: () => new Date(T0), onProgress: () => {} }
  );
  assert.equal(none.surfaces.photo.status, "failed");
  assert.equal(none.surfaces.photo.error, "No picture of a person was found: add a photo to your profile.");
});

// ---------------------------------------------------------------------------
// Results, history and what each reader is shown
// ---------------------------------------------------------------------------

async function finished(db, store, { now = T0, runStage = fakeStage() } = {}) {
  const { id } = await start(db, { now });
  const clock = { t: now };
  const out = await runToEnd(context({ db, store, clock, runStage }), id, { sleep: async () => {} });
  assert.equal(out.status, "done");
  return id;
}

test("results are kept as history, newest first, and the latest is the one shown", async () => {
  const { db, store } = await withProfile();
  assert.equal(await latestDone(db, ME), null);
  assert.equal(await publicScores(db, ME), null);
  const first = await finished(db, store, { now: T0 });
  const second = await finished(db, store, { now: T0 + 3600_000, runStage: fakeStage({ failOn: "linkedin" }) });
  const history = await auditHistory(db, ME);
  assert.deepEqual(history.map((h) => h.id), [second, first]);
  assert.deepEqual(history.map((h) => h.score), [100, 100]);
  assert.equal("linkedin" in history[0].surfaces, false);
  assert.equal(history[1].surfaces.linkedin, 100);
  assert.equal((await latestDone(db, ME)).id, second);
  assert.equal((await latestDone(db, ME, { before: (await getAuditLight(db, second)).createdAt })).id, first);
  assert.equal((await latestAudit(db, ME)).id, second);
  assert.deepEqual(await publicScores(db, ME), history[0]);
  // A failed audit after them changes nothing that is shown.
  const third = await start(db, { now: T0 + 7200_000 });
  await failAudit(db, third.id, "Stopped.", { now: T0 + 7200_000 });
  assert.equal((await latestDone(db, ME)).id, second);
  assert.equal((await latestAudit(db, ME)).status, "failed");
});

test("only the newest audits keep their capture's files; the rest are deleted from the bucket when a new one finishes", async () => {
  const { db, store, dir } = await withProfile();
  assert.equal(KEEP_FILES, 2);
  const ids = [];
  for (let i = 0; i < 3; i++) {
    const now = T0 + i * 24 * 3600_000;
    const { id } = await start(db, { now });
    const clock = { t: now };
    const startCapture = async () => ({ status: "ready", manifest: await saveCapture(store, { env: "test", auditId: id }, { url: "https://ada.example/", capture: fakeCapture() }) });
    assert.deepEqual(await runToEnd(context({ db, store, clock, runStage: fakeStage(), startCapture }), id, { sleep: async () => {} }), { status: "done" });
    ids.push(id);
  }
  const files = fs.readdirSync(path.join(dir, "files"));
  assert.equal(files.some((f) => f.includes(ids[0])), false, "the oldest audit's files are gone");
  assert.equal(files.filter((f) => f.includes(ids[1])).length, 7);
  assert.equal(files.filter((f) => f.includes(ids[2])).length, 7);
  assert.equal((await getAudit(db, ids[0])).capture, null);
  assert.ok((await getAudit(db, ids[0])).result, "its result stays");
  assert.equal((await auditObjectKeys(db, ME)).length, 14);
});

test("deleting the account takes its audits, their steps and their files' keys with it", async () => {
  const { db, store } = await withProfile();
  const { id } = await start(db);
  const clock = { t: T0 };
  const startCapture = async () => ({ status: "ready", manifest: await saveCapture(store, { env: "test", auditId: id }, { url: "https://ada.example/", capture: fakeCapture() }) });
  const ctx = context({ db, store, clock, runStage: fakeStage(), startCapture });
  for (let i = 0; i < 3; i++) await advance(ctx, id);
  const keys = await presenceObjectKeys(db, ME);
  assert.equal(keys.filter((k) => AUDIT_KEY.test(k)).length, 7, "the capture's files");
  assert.equal(keys.filter((k) => FILE_KEY.test(k)).length, 2, "and the uploads");
  const mine = await accountData(db, ME);
  assert.ok(JSON.stringify(mine).includes(id), "the account's data export has its audits");
  await deleteAccount(db, ME);
  for (const table of ["presence_audits", "presence_audit_steps", "presence_audit_days"]) {
    assert.equal(Number((await db.execute(`SELECT count(*) AS n FROM ${table}`)).rows[0].n), 0, table);
  }
});

test("the owner is shown their result without the model's bill or the raw log; what changed since last time is worked out", async () => {
  const { db, store } = await withProfile();
  const stageWithFix = (fixed) => async (input, prior, stage, deps) => {
    const state = await fakeStage()(input, prior, stage, deps);
    if (stage === "site") {
      const d = state.surfaces.site;
      d.checks = [makeCheck("site", "five_second", "pass", { note: "clear" }), makeCheck("site", "https", fixed ? "pass" : "fail", { note: fixed ? "https" : "served over http", evidence: [{ kind: "measurement", source: "site.https", text: "http://ada.example/" }] })];
      if (!fixed) {
        d.findings = [{ id: "site-https", surface: "site", title: "Serve the site over HTTPS", evidence: [{ kind: "measurement", source: "site.https", text: "http://ada.example/" }], whyItMatters: "Browsers warn.", peerComparison: { measured: false, text: "" }, fix: "Turn on HTTPS.", copyText: null, effort: "5min", thenEffort: null, resolves: ["site.https"], expectedGain: {}, overallGain: 0 }];
      }
    }
    return state;
  };
  const first = await finished(db, store, { now: T0, runStage: stageWithFix(false) });
  const second = await finished(db, store, { now: T0 + 3600_000, runStage: stageWithFix(true) });
  const before = await getAudit(db, first);
  const after = await getAudit(db, second);
  assert.ok(before.score < 100 && after.score === 100);
  assert.equal(before.result.fixes[0].id, "site-https");
  assert.ok(before.result.fixes[0].overallGain > 0);

  const shown = ownerResult(before.result);
  assert.equal("usage" in shown, false);
  assert.equal("steps" in shown, false);
  assert.equal("subject" in shown, false);
  assert.equal(JSON.stringify(shown).includes("usd"), false);
  assert.equal(shown.overall.score, before.score);
  assert.deepEqual(shown.fixes, before.result.fixes);
  assert.deepEqual(Object.keys(shown.surfaces.site.checks[0]).sort(), ["by", "criterion", "id", "note", "status"]);
  assert.equal(shown.critic.removed, 0);

  const changes = auditChanges(after.result, before);
  assert.deepEqual(changes.score, { before: before.score, now: 100 });
  assert.deepEqual(changes.verified, [{ id: "site-https", title: "Serve the site over HTTPS", surface: "site" }]);
  assert.deepEqual(changes.surfaces.site, { before: before.surfaces.site, now: 100 });
  assert.equal(changes.auditedAt, before.finishedAt);
  assert.equal(auditChanges(before.result, null), null, "a first audit has nothing before it");
  assert.deepEqual(auditChanges(before.result, before).verified, [], "a fix still open is not confirmed");
});

test("a running audit as the page narrates it: each surface waiting, being looked at, read with its score, or failed", async () => {
  const { db, store } = await withProfile();
  const { id } = await start(db);
  const clock = { t: T0 };
  const ctx = context({ db, store, clock, runStage: fakeStage({ failOn: "resume" }) });
  for (let i = 0; i < 3; i++) await advance(ctx, id);
  const view = runningView(await getAuditLight(db, id), await stepsAfter(db, id));
  assert.equal(view.id, id);
  assert.equal(view.stage, "resume");
  assert.equal(view.capture, "none");
  assert.deepEqual(view.surfaces, {
    github: { state: "read", score: 100 },
    resume: { state: "failed", score: null },
    linkedin: { state: "waiting", score: null },
    site: { state: "waiting", score: null },
    photo: { state: "waiting", score: null },
    together: { state: "waiting", score: null },
  });
  assert.equal(view.steps.length, 5);
  assert.equal("at" in view.steps[0], false);
  // A stage that has said something and not finished is being looked at.
  const partial = runningView(await getAuditLight(db, id), [...(await stepsAfter(db, id)), { seq: 5, stage: "linkedin", kind: "start", by: "ai", at: "", narration: "Reading LinkedIn." }]);
  assert.deepEqual(partial.surfaces.linkedin, { state: "looking", score: null });
  // The capture's narration is the job's, not the site stage's: the site is still waiting.
  assert.equal(view.steps[0].stage, "site");
  assert.deepEqual(view.surfaces.site, { state: "waiting", score: null });
});

test("a public page shows the score only when its owner ticked it, the surfaces only when they ticked those, and never anything else", () => {
  const scores = { id: "x", score: 72, surfaces: { site: 80, github: 64, photo: null, together: 70 }, auditedAt: "2026-12-16T10:00:00.000Z" };
  assert.equal(publicScoreView({ publicScore: false, publicSurfaces: false }, scores), null);
  assert.deepEqual(publicScoreView({ publicScore: true, publicSurfaces: false }, scores), { auditedAt: scores.auditedAt, score: 72 });
  assert.deepEqual(publicScoreView({ publicScore: false, publicSurfaces: true }, scores), { auditedAt: scores.auditedAt, surfaces: [{ id: "photo", score: null }, { id: "site", score: 80 }, { id: "github", score: 64 }, { id: "together", score: 70 }].filter((s) => typeof s.score === "number") });
  const both = publicScoreView({ publicScore: true, publicSurfaces: true }, scores);
  assert.deepEqual(Object.keys(both).sort(), ["auditedAt", "score", "surfaces"]);
  assert.equal(JSON.stringify(both).includes('"id":"x"'), false, "not even the audit's id");
  assert.equal(publicScoreView({ publicScore: true, publicSurfaces: true }, null), null, "no audit yet, nothing to show");
  assert.equal(publicScoreView({ publicScore: true, publicSurfaces: true }, { ...scores, score: null }), null);
  assert.equal(publicScoreView(undefined, scores), null);
});

// ---------------------------------------------------------------------------
// The recorded audit the end-to-end tests replay
// ---------------------------------------------------------------------------

test("a recorded audit plays back through the real job: same steps, same result, no model", async () => {
  const { db, store, dir } = await withProfile();
  const fixture = path.join(dir, "fixture");
  // Record: a run whose stages are wrapped by recordStage, and its capture.
  const { id } = await start(db);
  const clock = { t: T0 };
  const startCapture = async () => ({ status: "ready", manifest: await saveCapture(store, { env: "test", auditId: id }, { url: "https://ada.example/", capture: fakeCapture() }) });
  await runToEnd(context({ db, store, clock, runStage: recordStage(fixture, fakeStage()), startCapture }), id, { sleep: async () => {} });
  const recorded = await getAudit(db, id);
  await recordCapture(fixture, store, recorded.capture.manifest);
  assert.deepEqual(fs.readdirSync(fixture).sort(), ["files", "manifest.json", "state.json"]);
  assert.equal(fs.readdirSync(path.join(fixture, "files")).length, 7);
  assert.equal(fs.readFileSync(path.join(fixture, "manifest.json"), "utf8").includes(id), false, "the fixture names no audit");

  // Replay on a fresh database: no stage stand-in, no key.
  const again = await withProfile();
  const second = await start(again.db);
  const replayCapture = async (row) => ({ status: "ready", manifest: await installCapture(fixture, again.store, { env: "test", auditId: row.id }) });
  const live = [];
  const ctx = context({ db: again.db, store: again.store, clock, runStage: replayStage(fixture), startCapture: replayCapture });
  const deps = ctx.deps;
  ctx.deps = (onProgress) => deps((step) => (live.push(step.seq), onProgress(step)));
  assert.deepEqual(await runToEnd(ctx, second.id, { sleep: async () => {} }), { status: "done" });
  const replayed = await getAudit(again.db, second.id);
  assert.equal(replayed.score, recorded.score);
  assert.deepEqual(replayed.surfaces, recorded.surfaces);
  assert.deepEqual(replayed.result.fixes, recorded.result.fixes);
  assert.deepEqual(replayed.result.steps.map((s) => [s.stage, s.kind, s.narration ?? s.log]), recorded.result.steps.map((s) => [s.stage, s.kind, s.narration ?? s.log]));
  assert.equal(replayed.result.usage.calls.length, recorded.result.usage.calls.length);
  assert.equal(live.length, recorded.result.steps.length - 1, "every stage step was narrated live (the capture's step is the job's own)");
  assert.ok(replayed.capture.manifest.keys.every((k) => k.includes(second.id)), "the capture belongs to the new audit");
  assert.equal((await loadCapture(again.store, replayed.capture.manifest, { screens: true })).capture.desktopSections.length, 2);
});

// ---------------------------------------------------------------------------
// What an ended audit leaves behind
// ---------------------------------------------------------------------------

const countRows = async (db, table) => Number((await db.execute(`SELECT COUNT(*) AS n FROM ${table}`)).rows[0].n);
const storedFor = (dir, id) => (fs.existsSync(path.join(dir, "files")) ? fs.readdirSync(path.join(dir, "files")).filter((f) => f.includes(id)) : []);

test("a failed audit keeps none of what it was working with: no state, no steps, no screenshots", async () => {
  const { db, store, dir } = await withProfile();
  const clock = { t: T0 };
  const { id } = await start(db);
  const startCapture = async () => ({ status: "ready", manifest: await saveCapture(store, { env: "test", auditId: id }, { url: "https://ada.example/", capture: fakeCapture() }) });
  const ctx = context({ db, store, clock, startCapture, runStage: fakeStage({ throwOn: { stage: "linkedin", times: 99 } }) });
  await advance(ctx, id);
  await advance(ctx, id);
  assert.ok((await getAudit(db, id)).state, "while it runs it has its state");
  assert.equal(storedFor(dir, id).length, 7);
  assert.equal((await runToEnd(ctx, id, { sleep: async () => {} })).status, "failed");
  const row = (await db.execute({ sql: "SELECT status, state, stage, capture, error FROM presence_audits WHERE id = ?", args: [id] })).rows[0];
  assert.deepEqual([row.status, row.state, row.stage, row.capture], ["failed", null, null, null]);
  assert.match(String(row.error), /stopped on an error/, "it still says why");
  assert.equal(await countRows(db, "presence_audit_steps"), 0);
  assert.deepEqual(storedFor(dir, id), []);

  // One whose runner is gone: cleared the next time anyone looks.
  const second = await start(db, { now: T0 + 1000 });
  await advance(context({ db, store, clock: { t: T0 + 1000 }, runStage: fakeStage() }), second.id);
  await advance(context({ db, store, clock: { t: T0 + 1000 }, runStage: fakeStage() }), second.id);
  assert.ok((await getAudit(db, second.id)).state);
  assert.equal(await activeAudit(db, ME, { now: T0 + STALLED_MS + 5000 }), null);
  assert.equal((await getAudit(db, second.id)).state, null);
  assert.equal(await countRows(db, "presence_audit_steps"), 0);
});

test("an account deleted while its audit runs stays deleted, whatever the runner still writes", async () => {
  const { db, store, dir } = await withProfile();
  const clock = { t: T0 };
  const { id } = await start(db);
  const stage = fakeStage();
  const runStage = async (input, prior, name, deps) => {
    if (name === "resume") await deleteAccount(db, ME);
    return stage(input, prior, name, deps);
  };
  assert.deepEqual(await runToEnd(context({ db, store, clock, runStage }), id, { sleep: async () => {} }), { status: "gone" });
  for (const table of ["presence_audits", "presence_audit_steps", "presence_audit_days", "presence_profiles", "presence_files"]) assert.equal(await countRows(db, table), 0, table);
  assert.deepEqual(storedFor(dir, id), []);

  // A step that arrives after the audit ended is not kept either.
  await ensureProfile(db, { raterId: ME, login: "ada" });
  const next = await start(db, { now: T0 + 1000 });
  await failAudit(db, next.id, "Stopped.", { now: T0 + 1000 });
  await addStep(db, next.id, { seq: 0, stage: "site", kind: "log", at: new Date(T0).toISOString(), by: "code", log: "late" });
  assert.equal(await countRows(db, "presence_audit_steps"), 0);
});

test("a start that loses the race with deleting the account leaves nothing", async () => {
  const { db } = await withProfile();
  await deleteAccount(db, ME);
  assert.deepEqual(await queueAudit(db, { raterId: ME, plan: ["github", "critic"], now: T0 }), { error: "nothing_to_audit" });
  for (const table of ["presence_audits", "presence_audit_days", "presence_audit_spend"]) assert.equal(await countRows(db, table), 0, table);
});

test("a capture whose upload breaks half way leaves no file", async () => {
  const { store, dir } = await withProfile();
  const id = newAuditId();
  let left = 3;
  const broken = { ...store, put: async (...args) => { if (left-- <= 0) throw new Error("the bucket went away"); return store.put(...args); } };
  await assert.rejects(saveCapture(broken, { env: "test", auditId: id }, { url: "https://ada.example/", capture: fakeCapture() }), /went away/);
  assert.deepEqual(storedFor(dir, id), []);
});

// ---------------------------------------------------------------------------
// The email when it's ready (lib/presence/audit/ending.mjs)
// ---------------------------------------------------------------------------

const TO = "ada@example.com";
const addressOf = async (db, id) => (await db.execute({ sql: "SELECT notify_email FROM presence_audits WHERE id = ?", args: [id] })).rows[0]?.notify_email ?? null;
const outbox = async (db) => (await db.execute("SELECT kind, to_addr, subject, text FROM email_outbox ORDER BY id")).rows;
/** The real gate on the test outbox. */
const outboxGate = (db, { now = () => new Date(T0), caps, log = () => {} } = {}) =>
  createEmailGate({ db, transport: emailTransport({ SITE_ENV: "test", EMAIL_TRANSPORT: "outbox" }, { db }), secret: "test-secret-not-real", now, log, ...(caps ? { caps } : {}) });
const quick = { sleep: async () => {} };

test("one email when the audit is ready: no score, no finding, no name, and the address is erased", async () => {
  const { db, store } = await withProfile();
  const { id } = await start(db);
  assert.equal(await setNotice(db, { id, raterId: ME, email: TO }), true);
  const said = [];
  const ctx = { ...context({ db, store, clock: { t: T0 }, runStage: fakeStage() }), gate: outboxGate(db, { log: (l) => said.push(l) }), siteUrl: "https://site.example", log: (...a) => said.push(JSON.stringify(a)) };
  assert.deepEqual(await runToEnd(ctx, id, quick), { status: "done" });
  const mail = await outbox(db);
  assert.equal(mail.length, 1);
  assert.deepEqual([mail[0].kind, mail[0].to_addr, mail[0].subject], ["audit-ready", TO, "Your PortfolioRank audit is ready"]);
  assert.match(mail[0].text, /https:\/\/site\.example\/me\b/);
  const row = await getAudit(db, id);
  for (const secret of ["Ada", "ada.example", row.result.headline, "of 100", ...row.result.fixes.map((f) => f.title)]) assert.ok(!mail[0].text.includes(secret), `the email does not say "${secret}"`);
  assert.doesNotMatch(mail[0].text, /score|\u2014/i);
  assert.equal(await addressOf(db, id), null);
  assert.ok(!said.join("\n").includes(TO), "no log names the address");
  assert.ok(!JSON.stringify(row).includes(TO));
  assert.ok(!JSON.stringify((await db.execute("SELECT * FROM email_sends")).rows).includes(TO));
  // Run again, by a retried step, the sweep or a page: nothing more is sent.
  await advance(ctx, id);
  await afterEnd(ctx, id);
  await sweepAudits(ctx, { now: T0 });
  assert.equal((await outbox(db)).length, 1);
});

test("one email however many runners reach the end at once, also after a crash before it was sent", async () => {
  const { db, store } = await withProfile();
  const { id } = await start(db);
  await setNotice(db, { id, raterId: ME, email: TO });
  // The runner died right after writing the result: nothing that follows the end was done.
  await db.execute({ sql: "UPDATE presence_audits SET status = 'done', score = 70, surfaces = '{}', finished_at = created_at WHERE id = ?", args: [id] });
  const ctx = { ...context({ db, store, clock: { t: T0 }, runStage: fakeStage() }), gate: outboxGate(db), siteUrl: "https://site.example" };
  await Promise.all([advance(ctx, id), advance(ctx, id), afterEnd(ctx, id), sweepAudits(ctx, { now: T0 }), afterEnd(ctx, id)]);
  assert.equal((await outbox(db)).length, 1);
  assert.equal(await addressOf(db, id), null);
});

test("an audit that ends without a result sends one honest email, and the address is erased on every way out", async () => {
  // It fails on an error.
  const { db, store } = await withProfile();
  const ends = { gate: outboxGate(db, { caps: { day: 100, kinds: {}, perRecipient: 100, reserve: {} } }), siteUrl: "https://site.example" };
  const first = await start(db);
  await setNotice(db, { id: first.id, raterId: ME, email: TO });
  assert.equal((await runToEnd({ ...context({ db, store, clock: { t: T0 }, runStage: fakeStage({ throwOn: { stage: "github", times: 99 } }) }), ...ends }, first.id, quick)).status, "failed");
  const mail = await outbox(db);
  assert.equal(mail.length, 1);
  assert.equal(mail[0].subject, "Your PortfolioRank audit didn't finish");
  assert.match(mail[0].text, /there is no result/);
  assert.equal(await addressOf(db, first.id), null);

  // Its runner is gone and nobody looks: the sweep ends it, and clears everything.
  const second = await start(db, { now: T0 + 1000 });
  await setNotice(db, { id: second.id, raterId: ME, email: TO });
  await advance({ ...context({ db, store, clock: { t: T0 + 1000 }, runStage: fakeStage() }), ...ends }, second.id);
  assert.equal(await sweepAudits({ db, store, ...ends }, { now: T0 + 60_000 }), 0, "a running audit is left alone");
  assert.equal(await addressOf(db, second.id), TO);
  assert.equal(await sweepAudits({ db, store, ...ends }, { now: T0 + STALLED_MS + 5000 }), 1);
  assert.equal((await getAudit(db, second.id)).status, "failed");
  assert.equal(await addressOf(db, second.id), null);
  assert.equal((await outbox(db)).length, 2);

  // It never started: the page says so on the spot, so there is no email.
  const third = await start(db, { now: T0 + 2000 });
  await setNotice(db, { id: third.id, raterId: ME, email: TO });
  await failAudit(db, third.id, "The audit could not be started.", { now: T0 + 2000 });
  await afterEnd({ db, store, ...ends }, third.id, { tell: false });
  assert.equal(await addressOf(db, third.id), null);

  // The provider refuses, or there is no way to send: erased all the same, and not tried again.
  let tries = 0;
  const refusing = createEmailGate({ db, secret: "s", now: () => new Date(T0), log: () => {}, transport: { name: "x", send: async () => { tries++; throw new Error(`no route to ${TO}`); } } });
  for (const gate of [refusing, null]) {
    const { id } = await start(db, { now: T0 + 3000 });
    await setNotice(db, { id, raterId: ME, email: TO });
    await failAudit(db, id, "Stopped.", { now: T0 + 3000 });
    for (let i = 0; i < 2; i++) await afterEnd({ db, store, gate, siteUrl: "x" }, id);
    assert.equal(await addressOf(db, id), null);
  }
  assert.equal(tries, 1);

  // The account is deleted while it runs: the row goes, and no email is sent.
  const last = await start(db, { now: T0 + 24 * 3600_000 });
  await setNotice(db, { id: last.id, raterId: ME, email: TO });
  await deleteAccount(db, ME);
  await afterEnd({ db, store, ...ends }, last.id);
  assert.equal((await db.execute("SELECT COUNT(*) AS n FROM presence_audits WHERE notify_email IS NOT NULL")).rows[0].n, 0);
  assert.equal((await outbox(db)).length, 2);
});

test("only the audit's owner sets, reads or clears the address, and only while it runs", async () => {
  const { db } = await withProfile();
  const { id } = await start(db);
  assert.equal(await setNotice(db, { id, raterId: "gh:202", email: "thief@example.com" }), false);
  assert.equal(await setNotice(db, { id, raterId: ME, email: TO }), true);
  assert.equal(await noticeAddress(db, { id, raterId: "gh:202" }), null);
  assert.equal(await noticeAddress(db, { id, raterId: ME }), TO);
  const active = await activeAudit(db, ME, { now: T0 });
  assert.equal(active.notify, true, "a row says there is one, never which");
  assert.ok(!JSON.stringify(active).includes(TO));
  assert.equal(await setNotice(db, { id, raterId: "gh:202", email: null }), false);
  assert.equal(await setNotice(db, { id, raterId: ME, email: null }), true);
  assert.equal(await addressOf(db, id), null);
  await failAudit(db, id, "Stopped.", { now: T0 });
  assert.equal(await setNotice(db, { id, raterId: ME, email: TO }), false, "an audit that is over takes no address");
  assert.equal(await addressOf(db, id), null);
});

// ---------------------------------------------------------------------------
// The capture job's files (lib/presence/audit/handover.mjs)
// ---------------------------------------------------------------------------

/** When the hourly task may delete a file written down now (lib/presence/profile/deletes.mjs). */
const later = () => Date.now() + LEAVE_ALONE_MS + 60_000;

test("a capture that arrives after its audit ended, or is cut off, leaves no file", async () => {
  const { db, store, dir } = await withProfile();
  const waitingRow = { status: "waiting", site: "https://ada.example/", also: [], env: "test" };
  const site = { url: "https://ada.example/", capture: fakeCapture() };
  const ended = async (id) => afterEnd({ db, store, gate: null, siteUrl: "" }, id);

  // On time: the audit has it.
  const a = await start(db);
  await setCapture(db, a.id, waitingRow, { now: T0 });
  assert.ok(await handOver({ db, store, id: a.id, waiting: await waitingCapture(db, a.id), site }));
  assert.equal(storedFor(dir, a.id).length, 7);
  assert.equal((await getAudit(db, a.id)).capture.status, "ready");
  await failAudit(db, a.id, "Stopped.", { now: T0 });
  await ended(a.id);
  assert.deepEqual(storedFor(dir, a.id), []);

  // The audit was over before the upload: nothing is stored.
  const b = await start(db, { now: T0 + 1000 });
  await setCapture(db, b.id, waitingRow, { now: T0 });
  await failAudit(db, b.id, "Stopped.", { now: T0 });
  let puts = 0;
  assert.equal(await handOver({ db, store: { ...store, put: async (...x) => (puts++, store.put(...x)) }, id: b.id, waiting: waitingRow, site }), null);
  assert.equal(puts, 0);

  // The audit ended, or went with its account, while the files were being stored.
  for (const gone of ["failed", "deleted"]) {
    const c = await queueAudit(db, { raterId: ME, plan: ["site"], now: T0 + 24 * 3600_000 });
    await setCapture(db, c.id, waitingRow, { now: T0 });
    let n = 0;
    const slow = {
      ...store,
      put: async (...x) => {
        await store.put(...x);
        if (++n !== 3) return;
        if (gone === "deleted") return void (await deleteAccount(db, ME));
        await failAudit(db, c.id, "Stopped.", { now: T0 });
        await ended(c.id);
      },
    };
    assert.equal(await handOver({ db, store: slow, id: c.id, waiting: waitingRow, site }), null);
    assert.deepEqual(storedFor(dir, c.id), [], gone);
  }

  // The capture job was killed half way: the row names the files, so the end of the audit deletes them.
  await ensureProfile(db, { raterId: ME, login: "ada" });
  const d = await queueAudit(db, { raterId: ME, plan: ["site"], now: T0 + 48 * 3600_000 });
  await setCapture(db, d.id, waitingRow, { now: T0 });
  const dead = async () => {
    throw new Error("killed");
  };
  await assert.rejects(handOver({ db, store: { ...store, delete: dead, put: async (...x) => (await store.put(...x), dead()) }, id: d.id, waiting: waitingRow, site }), /killed/);
  assert.equal(storedFor(dir, d.id).length, 1);
  await failAudit(db, d.id, "Stopped.", { now: T0 });
  await ended(d.id);
  assert.deepEqual(storedFor(dir, d.id), []);
});

test("a capture that breaks while the bucket will not delete either: every stored file stays known", async () => {
  const { db, store, dir } = await withProfile();
  const waitingRow = { status: "waiting", site: "https://ada.example/", also: [], env: "test" };
  const site = { url: "https://ada.example/", capture: fakeCapture() };
  const remembered = async () => (await db.execute("SELECT object_key FROM presence_file_deletes")).rows.map((r) => localName(String(r.object_key)));
  /** A bucket that takes three files and then goes away, for deletes too; `then` runs as it goes. */
  const breaking = (then = async () => {}) => {
    let n = 0;
    return {
      ...store,
      put: async (...x) => {
        if (n === 3) {
          n++;
          await then();
        }
        if (n > 3) throw new Error("the bucket went away");
        n++;
        return store.put(...x);
      },
      delete: async () => {
        throw new Error("still away");
      },
    };
  };

  // The job says it failed, as scripts/presence-capture.mjs does: the row still names the files, and the end of the audit deletes them.
  const a = await start(db);
  await setCapture(db, a.id, waitingRow, { now: T0 });
  await assert.rejects(handOver({ db, store: breaking(), id: a.id, waiting: waitingRow, site }), /the bucket went away/, "the job's error is the first one, not the clean-up's");
  assert.equal(await failCapture(db, a.id, "while storing the capture: the bucket went away"), true);
  const left = storedFor(dir, a.id);
  assert.equal(left.length, 3);
  const { capture } = await getAudit(db, a.id);
  assert.deepEqual([capture.status, capture.error], ["failed", "while storing the capture: the bucket went away"]);
  for (const file of left) assert.ok(capture.keys.map(localName).includes(file), "the row still names it");
  await failAudit(db, a.id, "Stopped.", { now: T0 });
  await afterEnd({ db, store, gate: null, siteUrl: "" }, a.id);
  assert.deepEqual(storedFor(dir, a.id), []);

  // The account went meanwhile, and the row with it: the hourly retry knows the files.
  const b = await start(db, { now: T0 + 1000 });
  await setCapture(db, b.id, waitingRow, { now: T0 });
  await assert.rejects(handOver({ db, store: breaking(() => deleteAccount(db, ME)), id: b.id, waiting: waitingRow, site }), /the bucket went away/);
  assert.equal(await failCapture(db, b.id, "x"), false, "there is no row to write in");
  const orphans = storedFor(dir, b.id);
  assert.equal(orphans.length, 3);
  const waiting = await remembered();
  for (const file of orphans) assert.ok(waiting.includes(file), "remembered for the hourly retry");
  await retryDeletes(db, store, { now: later() });
  assert.deepEqual([storedFor(dir, b.id), await remembered()], [[], []]);

  // All stored, but the account went before the answer, and the bucket refuses the delete.
  await ensureProfile(db, { raterId: ME, login: "ada" });
  const c = await start(db, { now: T0 + 24 * 3600_000 });
  await setCapture(db, c.id, waitingRow, { now: T0 });
  let puts = 0;
  const refuses = { ...breaking(), put: async (...x) => (await store.put(...x), ++puts === 7 && (await deleteAccount(db, ME))) };
  assert.equal(await handOver({ db, store: refuses, id: c.id, waiting: waitingRow, site }), null);
  assert.deepEqual((await remembered()).sort(), storedFor(dir, c.id).sort());
  assert.equal(storedFor(dir, c.id).length, 7);
});

test("a capture job killed after its audit or its account is gone: what it stored late is deleted once its time is up", async () => {
  const { db, store, dir } = await withProfile();
  const waitingRow = { status: "waiting", site: "https://ada.example/", also: [], env: "test" };
  const site = { url: "https://ada.example/", capture: fakeCapture() };
  const waiting = async () => (await db.execute("SELECT object_key FROM presence_file_deletes")).rows.length;
  /** What app/api/account/route.ts does with an account's files. */
  const deleteWithFiles = async () => {
    const keys = await closeObjectKeys(db, ME);
    await deleteAccount(db, ME);
    assert.equal(await deleteClosedObjects(db, store, keys), null);
  };
  const gone = {
    "timed out": async (id) => {
      assert.equal(await giveUpCapture(db, id, { now: T0 }), true);
      await db.execute({ sql: "UPDATE presence_audits SET status = 'done', finished_at = ? WHERE id = ?", args: [new Date(T0).toISOString(), id] });
      await afterEnd({ db, store, gate: null, siteUrl: "" }, id);
    },
    failed: async (id) => {
      await failAudit(db, id, "Stopped.", { now: T0 });
      await afterEnd({ db, store, gate: null, siteUrl: "" }, id);
    },
    deleted: deleteWithFiles,
  };
  for (const [how, end] of Object.entries(gone)) {
    const { id } = await queueAudit(db, { raterId: ME, plan: ["site"], now: T0 });
    await setCapture(db, id, waitingRow, { now: T0 });
    // The audit ends while the third file is stored; the job stores the rest and is killed, so it takes nothing out again.
    let n = 0;
    const killed = {
      ...store,
      put: async (...x) => {
        await store.put(...x);
        if (++n === 3) await end(id);
        if (n === 7) throw new Error("killed");
      },
      delete: () => new Promise((_, no) => no(new Error("killed"))),
    };
    const dead = { execute: async (q) => (n < 7 ? db.execute(q) : assert.fail("killed")), batch: (...x) => db.batch(...x) };
    await assert.rejects(handOver({ db: dead, store: killed, id, waiting: waitingRow, site }), /killed/);
    assert.deepEqual([storedFor(dir, id).length, await waiting()], [4, 7], how);
    assert.equal(await retryDeletes(db, store), 0, `${how}: not while the job may still be storing`);
    assert.equal(await retryDeletes(db, store, { now: later() }), 7);
    assert.deepEqual([storedFor(dir, id), await waiting()], [[], 0], how);
  }
});

test("giving up on the browser never writes over a capture that has just arrived", async () => {
  const { db } = await withProfile();
  const { id } = await start(db);
  await setCapture(db, id, { status: "ready", manifest: { keys: ["k"] } }, { now: T0 });
  assert.equal(await giveUpCapture(db, id, { now: T0 }), false);
  assert.equal((await getAudit(db, id)).capture.status, "ready");
  await setCapture(db, id, { status: "waiting", keys: ["k"] }, { now: T0 });
  assert.equal(await giveUpCapture(db, id, { now: T0 }), true);
  assert.deepEqual((await getAudit(db, id)).capture, { status: "timeout", keys: ["k"] }, "the files it may still be storing stay named");
});

test("a bucket that does not answer keeps the files on the row until they are really gone", async () => {
  const { db, store, dir } = await withProfile();
  const { id } = await start(db);
  const manifest = await saveCapture(store, { env: "test", auditId: id }, { url: "https://ada.example/", capture: fakeCapture() });
  await setCapture(db, id, { status: "ready", manifest }, { now: T0 });
  await failAudit(db, id, "Stopped.", { now: T0 });
  const down = { ...store, delete: async () => { throw new Error("down"); } };
  await afterEnd({ db, store: down, gate: null, siteUrl: "" }, id);
  assert.equal((await auditObjectKeys(db, ME)).length, 7, "still named, so deleting the account finds them too");
  assert.equal(await sweepAudits({ db, store, gate: null, siteUrl: "" }, { now: T0 }), 1);
  assert.deepEqual([storedFor(dir, id), await auditObjectKeys(db, ME)], [[], []]);
});

// ---------------------------------------------------------------------------
// How long it takes (lib/presence/audit/estimate.mjs)
// ---------------------------------------------------------------------------

test("the estimate is a range that grows with what is included, and holds the recorded run", () => {
  const bare = auditMinutes(["github", "photo", "together", "critic"]);
  const site = auditMinutes(["github", "site", "photo", "together", "critic"]);
  const all = auditMinutes(["github", "resume", "linkedin", "site", "photo", "together", "critic"]);
  assert.ok(bare.from <= site.from && site.from <= all.from && bare.to < site.to && site.to < all.to, JSON.stringify([bare, site, all]));
  const recorded = JSON.parse(fs.readFileSync("tests/fixtures/presence-audit-run/state.json", "utf8"));
  const seconds = {};
  for (const c of recorded.calls) seconds[c.stage] = (seconds[c.stage] ?? 0) + c.ms / 1000;
  for (const [stage, s] of Object.entries(seconds)) assert.ok(Math.abs(s - PART_SECONDS[stage][0]) <= 1, `${stage}: ${s} s recorded, ${PART_SECONDS[stage][0]} s in the estimate`);
  const minutes = Object.values(seconds).reduce((a, b) => a + b, 0) / 60;
  assert.ok(minutes > site.from && minutes < site.to);
});

test("a running audit says what it does now and the time so far, and says so when it is slow or silent", () => {
  const plan = ["github", "site", "photo", "together", "critic"];
  const { from, to } = auditMinutes(plan);
  const at = (minutes, over = {}) => auditProgress({ plan, stage: "critic", elapsedMs: minutes * 60_000, quietMs: 5000, ...over });
  assert.deepEqual(at(0.5), { now: "checking its own findings", soFar: "Under a minute so far", usual: `usually ${from} to ${to} min`, long: false, quietMinutes: 0 });
  assert.equal(at(4, { stage: "capture" }).now, "waiting for your site's screenshots");
  assert.equal(at(4, { stage: null }).now, "getting ready");
  assert.equal(at(to).long, false);
  assert.equal(at(to + 1).long, true);
  assert.equal(at(8, { quietMs: 6 * 60_000 }).quietMinutes, 6);
  assert.match(fs.readFileSync("components/presence/AuditPanel.tsx", "utf8"), new RegExp(`quiet for ${STALLED_MS / 60_000} minutes`), "the page names the real limit");
});

test("a step has room for a whole question and its other work, and ends before the audit is taken for lost", () => {
  assert.ok(STEP_MAX_MS >= JUDGE_MAX_MS + 5 * 60_000);
  assert.ok(STALLED_MS >= STEP_MAX_MS + LEASE_MS);
  assert.match(fs.readFileSync("worker/presence-audit.ts", "utf8"), /const STEP = .*timeout: STEP_MAX_MS/);
});
