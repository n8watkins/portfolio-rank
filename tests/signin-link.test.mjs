// Email and GitHub accounts with the same VERIFIED address become one account
// (lib/signin/link.mjs), in either order, on an in-memory database: what is
// merged, what is not, and that an unverified or public address never links.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createClient } from "@libsql/client";
import { migrate } from "../lib/schema.mjs";
import { consumeToken, issueToken } from "../lib/signin/store.mjs";
import { fetchVerifiedAddresses, linkGithubAccount, verifiedAddresses } from "../lib/signin/link.mjs";
import { accountData, deleteAccount } from "../lib/account.mjs";
import { DEFAULT_EMAIL_CAPS, capReason } from "../lib/email/gate.mjs";

const SECRET = "test-secret";
const T0 = Date.UTC(2026, 11, 13, 12);
const GH = "gh:1001";
const OTHER_GH = "gh:2002";

async function freshDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "signin-link-"));
  const db = createClient({ url: `file:${path.join(dir, "db.sqlite")}` });
  await migrate(db);
  return db;
}

/** Signs an address in by email link, as auth.ts does. */
async function emailSignIn(db, email, now = T0) {
  const token = await issueToken(db, { email, now });
  const out = await consumeToken(db, token, { now: now + 1000, secret: SECRET });
  assert.ok("account" in out, JSON.stringify(out));
  return out.account;
}

const vote = (db, rater, winner, loser, pair) =>
  db.execute({ sql: "INSERT INTO votes (winner, loser, pair_key, rater_type, rater_id) VALUES (?, ?, ?, 'human', ?)", args: [winner, loser, pair, rater] });
const count = async (db, sql, ...args) => Number((await db.execute({ sql, args })).rows[0].n);
const github = (db, addresses, extra = {}) =>
  linkGithubAccount(db, { ghId: GH, login: "ada-gh", createdAt: "2015-01-01T00:00:00Z", addresses, secret: SECRET, now: T0, admin: null, ...extra });

test("only addresses GitHub reports as verified count", () => {
  const list = [
    { email: "Ada@Example.com", verified: true, primary: true },
    { email: "public@example.com", verified: false, visibility: "public" },
    { email: "missing@example.com" },
    { email: "str@example.com", verified: "true" },
    { email: "not an address", verified: true },
    null,
  ];
  assert.deepEqual(verifiedAddresses(list), ["ada@example.com"]);
  assert.deepEqual(verifiedAddresses({ message: "Bad credentials" }), []);
  assert.deepEqual(verifiedAddresses(undefined), []);
});

test("asking GitHub for the addresses never breaks a sign-in", async () => {
  const ok = async (url, init) => {
    assert.match(String(url), /\/user\/emails$/);
    assert.equal(init.headers.authorization, "Bearer tok");
    return { ok: true, json: async () => [{ email: "a@example.com", verified: true }, { email: "b@example.com", verified: false }] };
  };
  assert.deepEqual(await fetchVerifiedAddresses("tok", { fetchImpl: ok }), ["a@example.com"]);
  assert.deepEqual(await fetchVerifiedAddresses("tok", { fetchImpl: async () => ({ ok: false, status: 403 }) }), []);
  assert.deepEqual(await fetchVerifiedAddresses("tok", { fetchImpl: async () => { throw new Error("offline"); } }), []);
  assert.deepEqual(await fetchVerifiedAddresses(undefined, { fetchImpl: ok }), []);
});

test("email first, then GitHub: everything is merged under the GitHub account, each pair voted once", async () => {
  const db = await freshDb();
  const em = await emailSignIn(db, "ada@example.com");
  assert.match(em.id, /^em:/);
  assert.equal(em.linked, false);
  const emId = em.id;

  // Both accounts voted on pair p1; only the email account on p2; only GitHub on p3.
  await vote(db, emId, "a.example", "b.example", "p1");
  await vote(db, emId, "c.example", "d.example", "p2");
  await vote(db, GH, "b.example", "a.example", "p1");
  await vote(db, GH, "e.example", "f.example", "p3");
  assert.equal(await count(db, "SELECT n FROM vote_totals WHERE k = 'all'"), 4);
  await db.execute({ sql: "INSERT INTO likes (rater_id, url) VALUES (?, 'x.example'), (?, 'y.example'), (?, 'y.example')", args: [emId, emId, GH] });
  await db.execute({ sql: "INSERT INTO lists (owner, name, slug) VALUES (?, 'Mine', 'slug-em')", args: [emId] });
  await db.execute({ sql: "INSERT INTO player_counters (player, k, n) VALUES (?, 'votes', 4), (?, 'votes', 6), (?, 'only-em', 1)", args: [emId, GH, emId] });
  await db.execute({ sql: "INSERT INTO badges (player, badge, earned_at) VALUES (?, 'first', 'x'), (?, 'first', 'y'), (?, 'second', 'z')", args: [emId, GH, emId] });
  await db.execute({ sql: "INSERT INTO matchups (rater_id, pair_key, window_start, draws) VALUES (?, 'p9', 0, 1)", args: [emId] });

  const linked = await github(db, ["ada@example.com"]);
  assert.deepEqual(linked, ["ada@example.com"]);

  // Votes: p1 (the GitHub one stays), p2 (moved), p3; the dropped one leaves the totals too.
  const votes = (await db.execute({ sql: "SELECT rater_id, pair_key, winner FROM votes ORDER BY pair_key" })).rows.map((r) => [r.rater_id, r.pair_key, r.winner]);
  assert.deepEqual(votes, [[GH, "p1", "b.example"], [GH, "p2", "c.example"], [GH, "p3", "e.example"]]);
  assert.equal(await count(db, "SELECT n FROM vote_totals WHERE k = 'all'"), 3);
  assert.equal(await count(db, "SELECT COUNT(*) AS n FROM votes WHERE rater_id = ?", emId), 0);
  // Likes: x and y once each. Lists move. Counters add up. Badges are all kept, once.
  assert.deepEqual((await db.execute({ sql: "SELECT url FROM likes WHERE rater_id = ? ORDER BY url", args: [GH] })).rows.map((r) => r.url), ["x.example", "y.example"]);
  assert.equal(await count(db, "SELECT COUNT(*) AS n FROM lists WHERE owner = ?", GH), 1);
  assert.equal(await count(db, "SELECT n FROM player_counters WHERE player = ? AND k = 'votes'", GH), 10);
  assert.equal(await count(db, "SELECT n FROM player_counters WHERE player = ? AND k = 'only-em'", GH), 1);
  assert.deepEqual((await db.execute({ sql: "SELECT badge FROM badges WHERE player = ? ORDER BY badge", args: [GH] })).rows.map((r) => r.badge), ["first", "second"]);
  assert.equal(await count(db, "SELECT COUNT(*) AS n FROM matchups WHERE rater_id = ?", emId), 0);
  for (const t of [["likes", "rater_id"], ["badges", "player"], ["player_counters", "player"], ["lists", "owner"]]) {
    assert.equal(await count(db, `SELECT COUNT(*) AS n FROM ${t[0]} WHERE ${t[1]} = ?`, emId), 0, `${t[0]} left behind`);
  }

  // The email address now signs in as the GitHub account, with its GitHub login.
  const again = await emailSignIn(db, "ada@example.com", T0 + 60_000);
  assert.equal(again.id, GH);
  assert.equal(again.linked, true);
  assert.equal(again.login, "ada-gh");
  assert.equal(again.createdAt, "2015-01-01T00:00:00Z");
  // GitHub signing in again changes nothing: merged once.
  assert.deepEqual(await github(db, ["ada@example.com"]), []);
  assert.equal(await count(db, "SELECT COUNT(*) AS n FROM votes"), 3);
});

test("GitHub first, then email: the first email sign-in is already the GitHub account", async () => {
  const db = await freshDb();
  assert.deepEqual(await github(db, ["ada@example.com", "ada.work@example.com"]), [], "no email account yet, nothing to merge");
  const hashes = await count(db, "SELECT COUNT(*) AS n FROM github_emails WHERE gh_id = ?", GH);
  assert.equal(hashes, 2);
  // Only a keyed hash of each address is kept.
  const stored = JSON.stringify((await db.execute("SELECT * FROM github_emails")).rows);
  assert.ok(!stored.includes("ada@example.com") && !stored.includes("ada.work"));

  const account = await emailSignIn(db, "Ada.Work@example.com");
  assert.equal(account.id, GH);
  assert.equal(account.linked, true);
  assert.equal(account.login, "ada-gh");
  assert.equal(await count(db, "SELECT COUNT(*) AS n FROM email_accounts WHERE linked_to = ?", GH), 1);
});

test("an address GitHub did not verify, or one another GitHub account verified, never links", async () => {
  const db = await freshDb();
  const em = await emailSignIn(db, "ada@example.com");
  await vote(db, em.id, "a.example", "b.example", "p1");
  // The sign-in reads only verified addresses; an unverified or public one never reaches the link.
  const addresses = verifiedAddresses([{ email: "ada@example.com", verified: false, visibility: "public" }]);
  assert.deepEqual(await github(db, addresses), []);
  assert.equal((await emailSignIn(db, "ada@example.com", T0 + 60_000)).id, em.id);
  assert.equal(await count(db, "SELECT COUNT(*) AS n FROM votes WHERE rater_id = ?", em.id), 1);

  // Another GitHub account that verified it first keeps it: this one cannot take it over.
  await linkGithubAccount(db, { ghId: OTHER_GH, login: "other", addresses: ["bob@example.com"], secret: SECRET, now: T0, admin: null });
  assert.deepEqual(await github(db, ["bob@example.com"]), []);
  assert.equal((await emailSignIn(db, "bob@example.com")).id, OTHER_GH);
});

test("the admin's GitHub account is never linked: the admin pages stay behind a GitHub sign-in", async () => {
  const db = await freshDb();
  const em = await emailSignIn(db, "boss@example.com");
  assert.deepEqual(await github(db, ["boss@example.com"], { admin: GH }), []);
  assert.equal(await count(db, "SELECT COUNT(*) AS n FROM github_emails"), 0);
  assert.equal((await emailSignIn(db, "boss@example.com", T0 + 60_000)).id, em.id);
  // Even if the address was recorded before the account became the admin.
  await github(db, ["boss@example.com"]);
  process.env.ADMIN_GITHUB_ID = "1001";
  try {
    assert.match((await emailSignIn(db, "boss@example.com", T0 + 120_000)).id, /^em:/);
  } finally {
    delete process.env.ADMIN_GITHUB_ID;
  }
});

test("deleting the GitHub account takes the merged email account and its address records with it", async () => {
  const db = await freshDb();
  await emailSignIn(db, "ada@example.com");
  await github(db, ["ada@example.com"]);
  await vote(db, GH, "a.example", "b.example", "p1");
  const data = await accountData(db, GH);
  assert.equal(data.tables.email_accounts?.length, 1);
  assert.equal(data.tables.github_emails?.length, 1);
  await deleteAccount(db, GH);
  for (const t of ["email_accounts", "github_emails", "votes"]) assert.equal(await count(db, `SELECT COUNT(*) AS n FROM ${t}`), 0, t);
  assert.equal(await count(db, "SELECT COUNT(*) AS n FROM email_signin_tokens"), 0);
});

test("sign-in emails: 200 a day with a reserve, apart from reports", () => {
  assert.equal(DEFAULT_EMAIL_CAPS.kinds.signin, 200);
  assert.equal(DEFAULT_EMAIL_CAPS.day, 300);
  assert.equal(DEFAULT_EMAIL_CAPS.reserve.signin, 40);
  assert.equal(capReason(DEFAULT_EMAIL_CAPS, "signin", { signin: 199 }), null);
  assert.equal(capReason(DEFAULT_EMAIL_CAPS, "signin", { signin: 200 }), "cap:kind");
  // A day full of reports leaves the sign-in reserve alone.
  assert.equal(capReason(DEFAULT_EMAIL_CAPS, "grade-report", { "grade-report": 80, "report-link": 40, "owner-alert": 20 }), "cap:kind");
  assert.equal(capReason(DEFAULT_EMAIL_CAPS, "signin", { "grade-report": 80, "report-link": 40, "owner-alert": 20 }), null);
});
