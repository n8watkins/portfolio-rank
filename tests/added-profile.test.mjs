// What the profile of a site that is not listed knows (lib/profile.ts and
// lib/profile-next/load.ts, what /p/<address> renders), for every kind of row
// discovery can have: only a site someone added has the day it was added and a
// capture to come, and a site discovery judged says nothing of how. Offline: a
// throwaway SQLite file, lists of its own in place of data/feed.json and
// data/excluded.json, lib/*.ts loaded the way Next does.
import { before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";

const LISTED = "https://listed-lee.example";
const TAKEN_OFF = "https://taken-off.example/";
const DATA = {
  "/data/feed.json": JSON.stringify([{ name: "Lee Listed", url: LISTED }]),
  "/data/excluded.json": JSON.stringify([{ url: TAKEN_OFF, kind: "dead" }]),
};

register(
  "data:text/javascript," +
    encodeURIComponent(`
const root = ${JSON.stringify(new URL("../", import.meta.url).href)};
const DATA = ${JSON.stringify(DATA)};
const EXT = ["", ".ts", ".tsx", ".mjs", ".js"];
export async function resolve(specifier, context, next) {
  const local = specifier.startsWith("@/") ? root + specifier.slice(2) : /^\\.\\.?\\//.test(specifier) && context.parentURL?.endsWith(".ts") ? new URL(specifier, context.parentURL).href : null;
  if (!local) {
    try {
      return await next(specifier, context);
    } catch (e) {
      // A package subpath without its extension, as a bundler resolves it (next/server).
      if (/^next\\//.test(specifier)) return next(specifier + ".js", context);
      throw e;
    }
  }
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
  const own = Object.keys(DATA).find((f) => url.endsWith(f));
  if (own) return { format: "module", source: "export default " + DATA[own], shortCircuit: true };
  // The edge's purge (lib/edge-purge.ts): which profiles it was asked for, in place of Cloudflare.
  if (url.endsWith("/lib/edge-purge.ts")) return { format: "module", source: "export const purgeProfile = async (url) => (globalThis.purged.push(url), false);", shortCircuit: true };
  if (!url.endsWith(".json")) return next(url, context);
  const r = await next(url, { ...context, format: "json", importAttributes: { type: "json" } });
  return { format: "module", source: "export default " + String(r.source), shortCircuit: true };
}`)
);

process.env.LOCAL_DB_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "added-profile-")), "db.sqlite");
process.env.TOOLS_ENABLED = "true";
delete process.env.TURSO_DATABASE_URL;

let db, addPending, loadNextProfile, seenId;
before(async () => {
  ({ db } = await import("../lib/db.ts"));
  ({ loadNextProfile } = await import("../lib/profile-next/load.ts"));
  ({ addPending, seenId } = await import("../lib/discovery/sites.mjs"));
  await (await import("../lib/db.ts")).ensureSchema();
});

const SEEN = "2026-12-01T10:00:00.000Z";
/** A row as discovery left it, with the owner's review row when it has one. */
async function put(url, { status, reason = null, source = "github", by = null, review = null }) {
  await db().execute({
    sql: "INSERT INTO discovery_sites (id, status, reason, source, first_seen, checked_at, url, decided_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    args: [seenId(url), status, reason, source, SEEN, SEEN, url, by],
  });
  if (!review) return;
  await db().execute({
    sql: "INSERT INTO status_reviews (batch, url, grp, current, proposed, agreed, verdicts, status, created_at) VALUES ('discovery', ?, 'discovery_unsure', 'unlisted', 'relist', 0, '{}', ?, ?)",
    args: [url, review, SEEN],
  });
}
/** A saved Lighthouse result, as a check stores it; `kind` and `day` for another check's and another day's. */
const check = (url, kind = "psi", day = 12, ok = true) =>
  db().execute({ sql: "INSERT INTO cache (k, v, at) VALUES (?, ?, ?)", args: [`${kind}:${url}`, JSON.stringify({ ok, strategy: "mobile", scores: { performance: 77 } }), Date.UTC(2026, 11, day)] });
const nobody = (stage) => ({ stage, review: null, addedOn: null, checkedOn: null, retryOn: null, measured: false });

test("a site nobody added has no day it was added and no capture to come; one on its way or ruled out says that", async () => {
  for (const [name, row, stage] of [
    ["found", { status: "found" }, "not_added"],
    ["checked-by-discovery", { status: "pending" }, "not_added"],
    ["held", { status: "held", by: "rule:discovery-clear" }, "not_added"],
    ["approved", { status: "approved", by: "admin:owner" }, "joining"],
    ["confirmed", { status: "review", review: "confirmed" }, "joining"],
    ["listed", { status: "listed", by: "rule:discovery-clear" }, "joining"],
    ["ruled-out", { status: "dropped", reason: "not_portfolio", review: "rejected" }, "left_off"],
    ["same-site", { status: "dropped", reason: "duplicate" }, "left_off"],
  ]) {
    const url = `https://${name}.example/`;
    await put(url, row);
    const d = await loadNextProfile(url);
    assert.deepEqual([d.added, d.p.addedAt], [nobody(stage), null], name);
    // With checks saved it says when they ran, and its code score is an estimate.
    await check(url);
    const checked = await loadNextProfile(url);
    assert.deepEqual([checked.added, checked.code.estimate], [{ ...nobody(stage), checkedOn: "12 Dec 2026" }, true], name);
  }
});

test("a site nobody added that has a capture has its code score, not an estimate of it", async () => {
  const url = "https://captured-once.example/";
  await put(url, { status: "found" });
  await check(url);
  await db().execute({ sql: "INSERT INTO portfolios (url, name, status, shot_key, facts) VALUES (?, 'Dana Reyes', 'live', 'captured-once', '{}')", args: [url] });
  const d = await loadNextProfile(url);
  assert.deepEqual([d.added.stage, d.added.measured, Boolean(d.code), d.code?.estimate], ["not_added", true, true, undefined]);
});

test("what a rule or a waiting review made of a site is not in its profile", async () => {
  const page = async (name, row) => {
    const url = `https://${name}.example/`;
    await put(url, row);
    return JSON.parse(JSON.stringify(await loadNextProfile(url)).replaceAll(name, "alexkim"));
  };
  const found = await page("only-found", { status: "found" });
  assert.deepEqual(await page("dropped-by-rule", { status: "dropped", reason: "not_portfolio" }), found);
  assert.deepEqual(await page("cleared-by-rule", { status: "approved", by: "rule:discovery-clear" }), found);
  assert.deepEqual(await page("waiting-for-owner", { status: "review", review: "pending" }), found);
});

test("once someone adds the site, its profile has the day it was added and tonight's capture", async () => {
  const url = "https://danareyes.example/";
  await put(url, { status: "dropped", reason: "dead" });
  assert.equal((await loadNextProfile(url)).added.stage, "not_added");
  await addPending(db(), { url, source: "tools", now: new Date("2026-12-13T10:00:00Z") });
  const d = await loadNextProfile(url);
  assert.deepEqual(d.added, { stage: "waiting", review: null, addedOn: "13 Dec 2026", checked: null, checkedOn: null, retryOn: null });
  assert.equal(d.p.addedAt, "2026-12-13T10:00:00.000Z");
});

test("an added site's profile names only the checks that have a good result, whichever they are", async () => {
  const url = "https://alexkim.example/";
  await addPending(db(), { url, source: "tools", now: new Date("2026-12-13T10:00:00Z") });
  const says = async () => {
    const { checked, checkedOn } = (await loadNextProfile(url)).added;
    return [checked, checkedOn];
  };
  await check(url, "share", 13);
  assert.deepEqual(await says(), ["The link preview", "13 Dec 2026"], "added by the share preview tool");
  await check(url, "psi", 15, false);
  assert.deepEqual(await says(), ["The link preview", "13 Dec 2026"], "a speed check that failed measured nothing");
  await check(url, "psi-desktop", 16);
  await check("alexkim.example", "grader:quick", 14);
  assert.deepEqual(await says(), ["The basics, the link preview and speed on a laptop", "16 Dec 2026"]);
});

test("a site taken off the lists is not offered to be added; one known only by an old grade was never added; a listed one has none of this", async () => {
  await put(TAKEN_OFF, { status: "listed", by: "rule:discovery-clear" });
  assert.deepEqual((await loadNextProfile(TAKEN_OFF)).added, nobody("taken_off"));
  await db().execute({
    sql: "INSERT INTO grade_jobs (id, url, site_key, status, created_at, updated_at) VALUES ('oldGrade', 'https://old-grade.example/', 'old-grade.example', 'failed', ?, ?)",
    args: [SEEN, SEEN],
  });
  assert.deepEqual((await loadNextProfile("https://old-grade.example/")).added, nobody("not_added"));
  assert.deepEqual([(await loadNextProfile(LISTED)).added, (await loadNextProfile(LISTED)).p.forAdd], [null, null]);
});

test("while the owner's removal waits out its day the profile knows, so it does not offer the add that /add refuses", async () => {
  const url = "https://asked-off.example/";
  await put(url, { status: "found" });
  const removing = async () => (await loadNextProfile(url)).p.removing;
  assert.equal(await removing(), false);
  await db().execute({ sql: "INSERT INTO portfolio_owner (url, remove_after, removed_by, updated_at) VALUES (?, ?, 'gh:1', ?)", args: [url, new Date(Date.now() + 3600000).toISOString(), SEEN] });
  assert.equal(await removing(), true);
  // The page leaves the link out then (components/profile-next/ProfileNext.tsx).
  const page = fs.readFileSync(path.join(import.meta.dirname, "..", "components", "profile-next", "ProfileNext.tsx"), "utf8");
  assert.match(page, /<AddedSteps added=\{d\.added\} url=\{p\.removing \? null : p\.url\} \/>/);
});

test("a check that loaded drops the site's cached profile, at its own address, whatever became of its row; one that did not leaves it", async () => {
  const { remember } = await import("../lib/tools/server.ts");
  /** One check of `url`: what it did to the row, and which profiles it dropped. A purge that fails (the stub's answer) changes nothing. */
  const checked = async (url, { loaded = true, listed = null } = {}) => {
    globalThis.purged = [];
    const row = await remember({ url, listed, body: { url: "typed text" } }, loaded);
    return [row, globalThis.purged];
  };
  const [found, ruledOut] = ["https://purge-me.example/", "https://purge-ruled-out.example/"];
  await put(found, { status: "found" });
  await put(ruledOut, { status: "dropped", reason: "not_portfolio", review: "rejected" });
  assert.deepEqual(await checked(found, { loaded: false }), [null, []], "it did not load: nothing is saved");
  assert.deepEqual(await checked(found), [{ status: "pending", added: true }, [found]], "it says somebody added it");
  assert.deepEqual(await checked(found), [{ status: "pending", added: false }, [found]], "added before: its new results");
  assert.deepEqual(await checked(ruledOut), [{ status: "dropped", added: false }, [ruledOut]], "left off the list: its new results");
  assert.deepEqual(await checked(TAKEN_OFF), [null, [TAKEN_OFF]], "taken off the lists: its new results");
  assert.deepEqual(await checked(LISTED, { listed: LISTED }), [null, [LISTED]], "listed: its new results");
});
