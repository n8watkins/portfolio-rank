// The measurement events end to end, against the production build
// scripts/test-e2e.sh starts: a face-off vote and a claim each record exactly
// one event in the events table, a repeat records nothing more, and the row
// carries hashes, never the address or the account.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@libsql/client";
import { sessionCookie } from "./helpers/session.mjs";
import { listedPagesSite } from "./helpers/sites.mjs";
import { keyedHash } from "../lib/events/core.mjs";
import { siteKeyOf } from "../lib/grader/url.mjs";

const BASE = process.env.E2E_BASE_URL;
const DB_URL = process.env.E2E_DB_URL;
const skip = !BASE || !DB_URL;
const db = skip ? null : createClient({ url: DB_URL, timeout: 10000 });
const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
// A listed GitHub Pages site no other test claims: its owner's login proves it at once.
const { url: PAGES, login: LOGIN } = listedPagesSite("events-e2e");
let seq = 930000000 + Math.floor(Math.random() * 1e6);

async function call(cookie, method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: { cookie, "user-agent": CHROME, ...(body ? { "content-type": "application/json" } : {}), ...(method !== "GET" ? { origin: BASE } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

const events = async (name, actor) =>
  (await db.execute({ sql: "SELECT * FROM events WHERE name = ? AND actor = ?", args: [name, keyedHash("actor", actor, process.env.AUTH_SECRET)] })).rows.map((r) => ({ ...r }));

before(async () => {
  if (skip) return;
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(BASE + "/api/rank")).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`no server at ${BASE}`);
});

test("a face-off vote records one battle_completed; the same vote again records nothing", { skip }, async () => {
  const id = seq++;
  const cookie = await sessionCookie({ id });
  const served = await call(cookie, "GET", "/api/rank");
  assert.equal(served.status, 200);
  const { a, b, token } = served.body;
  const vote = await call(cookie, "POST", "/api/rank", { winner: a.url, loser: b.url, token });
  assert.equal(vote.status, 200, JSON.stringify(vote.body));
  const again = await call(cookie, "POST", "/api/rank", { winner: a.url, loser: b.url, token });
  assert.notEqual(again.status, 200, "a spent token is refused");

  const rows = await events("battle_completed", `gh:${id}`);
  assert.equal(rows.length, 1);
  const [e] = rows;
  assert.deepEqual([e.stage, e.traffic, e.device, e.site, e.reason], ["official", "human", "desktop", null, null]);
  assert.ok(Number(e.duration_ms) >= 0, "the time from the pair being served to the vote");
  const text = JSON.stringify(e);
  for (const raw of [a.url, b.url, `gh:${id}`, token]) assert.ok(!text.includes(raw), `stored ${raw}`);
});

test("a claim records one portfolio_claimed when it is verified; proving it again records nothing", { skip }, async () => {
  const id = seq++;
  const cookie = await sessionCookie({ id, login: LOGIN });
  const start = await call(cookie, "POST", "/api/owner/verify", { url: PAGES, method: "start" });
  assert.equal(start.status, 200, JSON.stringify(start.body));
  assert.deepEqual([start.body.claim.status, start.body.claim.method], ["verified", "github_pages"]);
  const again = await call(cookie, "POST", "/api/owner/verify", { url: PAGES, method: "start" });
  assert.equal(again.body.claim.status, "verified");

  const rows = await events("portfolio_claimed", `gh:${id}`);
  assert.equal(rows.length, 1);
  const [e] = rows;
  assert.deepEqual([e.stage, e.traffic, e.device], ["github_pages", "human", "desktop"]);
  assert.equal(e.site, keyedHash("site", siteKeyOf(PAGES), process.env.AUTH_SECRET), "the site's keyed hash, not its address");
  const text = JSON.stringify(e);
  for (const raw of [PAGES, LOGIN, `gh:${id}`]) assert.ok(!text.includes(raw), `stored ${raw}`);
});
