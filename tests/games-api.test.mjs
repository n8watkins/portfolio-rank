// End to end: the games, badges, claims, live stats and report APIs on the
// running production build with GAMES_V2=true (`npm run test:e2e`): a
// Daily 5 that never leaks a percentile before the guess, scoring and the
// one-answer rule, challenge links, badges and the guest merge at sign-in,
// claims through review to owner actions, the live numbers, the report
// download and its one-time link, and the abuse cases (forged origins, bad
// input, rate limits, strangers acting as owners).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createClient } from "@libsql/client";
import { ADMIN_ID, sessionCookie } from "./helpers/session.mjs";
import { applyDueRemovals, autoProof } from "../lib/games/claims.mjs";
import { LISTED_COUNT, listedSites } from "./helpers/sites.mjs";
import { listen } from "./helpers/listen.mjs";

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:7691";
const DB_URL = process.env.E2E_DB_URL ?? `file:${process.cwd()}/data/portfoliorank.db`;
const GH_PORT = Number(process.env.E2E_GAMES_GH_PORT ?? 7694);
const db = createClient({ url: DB_URL, timeout: 10000 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Twenty listed sites on all three boards; the report site has a grade.
const LISTED = listedSites("games-api").map((p) => p.url);
const SITES = LISTED.slice(0, 20);
const REPORT = SITES[0];
const OWNED = LISTED[20];

// A stand-in for the GitHub API (GAMES_TEST_GITHUB_API in scripts/test-e2e.sh).
const gh = createServer((req, res) => {
  if (req.url.includes("/contributors")) {
    res.writeHead(200, { "content-type": "application/json", link: '<http://x/?per_page=1&page=2>; rel="next", <http://x/?per_page=1&page=321>; rel="last"' });
    return res.end("[{}]");
  }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ stargazers_count: 12 }));
});

let seq = Math.floor(Math.random() * 1e6);
async function account({ login, admin = false, ageDays } = {}) {
  const id = admin ? ADMIN_ID : 700000000 + seq++;
  return { id: `gh:${id}`, cookie: await sessionCookie({ id, login, ageDays }) };
}

function jar(initial = "") {
  const c = new Map(initial ? initial.split("; ").map((kv) => kv.split(/=(.*)/s).slice(0, 2)) : []);
  return {
    header: () => [...c].map(([k, v]) => `${k}=${v}`).join("; "),
    absorb(res) {
      for (const sc of res.headers.getSetCookie?.() ?? []) {
        const [k, v] = sc.split(";")[0].split(/=(.*)/s);
        if (v === "" || /max-age=0|expires=thu, 01 jan 1970/i.test(sc)) c.delete(k);
        else c.set(k, v);
      }
    },
    get: (k) => c.get(k),
  };
}

async function call(j, method, path, body, { origin = BASE, redirect = "follow" } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    redirect,
    headers: { cookie: j.header(), ...(body === undefined ? {} : { "content-type": "application/json" }), ...(origin ? { origin } : {}) },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  j.absorb(res);
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* HTML */
  }
  return { status: res.status, body: json, text, headers: res.headers };
}

const grade = JSON.stringify({
  tier: "A",
  quality_score: 4.1,
  checks_score: 71,
  visual_design: { score: 4, note: "Clean type and spacing" },
  five_second_test: { score: 4, note: "Name and role clear at the top" },
  writing: { score: 3, note: "Short project blurbs" },
  checks: { resume: true, github: false },
  model: "gemini-3.5-flash-lite",
  judged_at: new Date().toISOString(),
  is_portfolio: true,
});

/** A capture's measured facts (pipeline/facts.mjs), as the profile and the report download read them. */
const measuredFacts = (url) =>
  JSON.stringify({ v: 4, final_url: url, own_domain: true, resume: true, github: false, contact: true, footer_year: 2026, project_links: { checked: 3, ok: 3, broken: 0, blocked: 0 }, measured_at: new Date().toISOString() });

/** What the twenty sites' rows held before this file changed them. */
let before_ = new Map();
async function savedRows() {
  const marks = SITES.map(() => "?").join(",");
  const [portfolios, ratings] = await db.batch(
    [
      { sql: `SELECT url, ai_rubric, facts FROM portfolios WHERE url IN (${marks})`, args: SITES },
      { sql: `SELECT url, elo, votes FROM ratings WHERE url IN (${marks})`, args: SITES },
    ],
    "read"
  );
  const saved = new Map(SITES.map((u) => [u, { portfolio: null, rating: null }]));
  for (const r of portfolios.rows) saved.get(String(r.url)).portfolio = { ai_rubric: r.ai_rubric, facts: r.facts };
  for (const r of ratings.rows) saved.get(String(r.url)).rating = { elo: Number(r.elo), votes: Number(r.votes) };
  return saved;
}

before(async () => {
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(`${BASE}/api/polls`)).ok) break;
    } catch {}
    await sleep(1000);
  }
  await listen(gh, GH_PORT);
  // The quiz pool is the graded sites, best grade first, with people's view from the ELO board
  // (lib/games/pool.mjs): twenty graded sites people have voted on, each a little below the one before.
  before_ = await savedRows();
  const stmts = [];
  SITES.forEach((url, i) => {
    stmts.push(
      {
        sql: "INSERT INTO portfolios (url, status, ai_rubric) VALUES (?, 'live', ?) ON CONFLICT(url) DO UPDATE SET ai_rubric = excluded.ai_rubric",
        args: [url, JSON.stringify({ ...JSON.parse(grade), tier: "B", quality_score: 4.05 - 0.05 * i })],
      },
      { sql: "INSERT OR REPLACE INTO ratings (url, elo, votes) VALUES (?, ?, 3)", args: [url, 1600 - 10 * i] }
    );
  });
  stmts.push(
    // The report download draws what the profile shows, from the capture's measured facts (lib/report-card.mjs).
    { sql: "INSERT INTO portfolios (url, status, ai_rubric, facts) VALUES (?, 'live', ?, ?) ON CONFLICT(url) DO UPDATE SET ai_rubric = excluded.ai_rubric, facts = excluded.facts", args: [REPORT, grade, measuredFacts(REPORT)] },
    { sql: "INSERT INTO portfolios (url, status, ai_rubric, facts) VALUES (?, 'live', ?, ?) ON CONFLICT(url) DO UPDATE SET ai_rubric = excluded.ai_rubric, facts = excluded.facts", args: [OWNED, grade, measuredFacts(OWNED)] },
    { sql: "DELETE FROM cache WHERE k IN ('games:pool', 'stats:site', 'stats:github')", args: [] },
    { sql: "DELETE FROM rate_limits WHERE k LIKE 'quiz-%' OR k LIKE 'badge-event:%' OR k LIKE 'claim:%' OR k LIKE 'owner-action:%' OR k LIKE 'report-email:%'", args: [] }
  );
  await db.batch(stmts, "write");
});

after(async () => {
  // Put the twenty sites back as they were: their grade, and their place on the ELO board.
  const stmts = [];
  for (const url of SITES) {
    const was = before_.get(url);
    if (was?.portfolio) stmts.push({ sql: "UPDATE portfolios SET ai_rubric = ?, facts = ? WHERE url = ?", args: [was.portfolio.ai_rubric, was.portfolio.facts, url] });
    else stmts.push({ sql: "DELETE FROM portfolios WHERE url = ?", args: [url] });
    if (was?.rating) stmts.push({ sql: "INSERT OR REPLACE INTO ratings (url, elo, votes) VALUES (?, ?, ?)", args: [url, was.rating.elo, was.rating.votes] });
    else stmts.push({ sql: "DELETE FROM ratings WHERE url = ?", args: [url] });
  }
  await db.batch(stmts, "write");
  await db.execute("DELETE FROM cache WHERE k = 'games:pool'");
  gh.close();
});

const PERCENT_KEYS = /"(merged|ai|people)"\s*:\s*\d/;

/** The pool the server is answering from (its cache row), so a site another test graded is counted as the server counts it. */
async function serverPool() {
  const row = (await db.execute("SELECT v FROM cache WHERE k = 'games:pool'")).rows[0];
  assert.ok(row, "the server has built its pool");
  return JSON.parse(String(row.v));
}

test("Daily 5: the same five for everyone, and no percentile before the guess", async () => {
  const a = await call(jar(), "GET", "/api/games/quiz");
  assert.equal(a.status, 200, a.text);
  assert.match(a.headers.get("cache-control"), /no-store/);
  const quiz = a.body.quiz;
  assert.match(quiz.id, /^daily-\d{4}-\d{2}-\d{2}$/);
  assert.equal(quiz.kind, "daily");
  assert.equal(quiz.rounds.length, 5);
  const pool = await serverPool();
  assert.equal(pool.source, "grades");
  for (const url of SITES) assert.ok(pool.sites.some((x) => x.u === url && x.p != null), `${url} is in the pool, with people's view`);
  assert.ok(quiz.rounds.every((r) => pool.sites.some((x) => x.u === r.url) && r.name && r.path.startsWith("/p/")));
  assert.doesNotMatch(a.text, PERCENT_KEYS);
  const b = await call(jar(), "GET", "/api/games/quiz");
  assert.deepEqual(b.body.quiz.rounds.map((r) => r.url), quiz.rounds.map((r) => r.url));
});

test("guesses: scored on the server, once a round; the fifth finishes and earns First quiz", async () => {
  const j = jar();
  const { quiz } = (await call(j, "GET", "/api/games/quiz")).body;
  const pool = await serverPool();
  const pctOf = (url) => Math.max(1, Math.min(100, Math.ceil((pool.sites.find((x) => x.u === url).m / pool.totals.merged) * 100)));
  let last;
  for (const r of quiz.rounds) {
    last = await call(j, "POST", `/api/games/quiz/${quiz.id}/guess`, { index: r.index, guess: pctOf(r.url) });
    assert.equal(last.status, 200, last.text);
    assert.equal(last.body.result.merged, pctOf(r.url));
    assert.equal(last.body.result.points, 100);
    assert.equal(last.body.result.hit, true);
    if (r.index < 4) assert.equal(last.body.finished, null);
  }
  assert.ok(j.get("pr_anon"), "a guest gets the signed practice cookie");
  assert.deepEqual(last.body.finished, { score: 500, hits: 5, perfect: true });
  assert.ok(last.body.badges.includes("quiz") && last.body.badges.includes("perfect"));

  const again = await call(j, "POST", `/api/games/quiz/${quiz.id}/guess`, { index: 0, guess: 1 });
  assert.equal(again.status, 409);
  assert.equal(again.body.error, "already_guessed");
  assert.equal(again.body.result.points, 100, "the first guess stands");
  const mine = (await call(j, "GET", `/api/games/quiz/${quiz.id}`)).body.quiz.progress;
  assert.deepEqual([mine.finished, mine.score, mine.hits, mine.results.length], [true, 500, 5, 5]);
});

test("guesses: bad input, forged origin and unknown quizzes are refused", async () => {
  const j = jar();
  const { quiz } = (await call(j, "GET", "/api/games/quiz")).body;
  const path = `/api/games/quiz/${quiz.id}/guess`;
  for (const body of [{ index: 0, guess: 0 }, { index: 0, guess: 101 }, { index: 0, guess: "50" }, { index: 0.5, guess: 50 }, "{nope"]) {
    assert.equal((await call(j, "POST", path, body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await call(j, "POST", path, { index: 9, guess: 50 })).body.error, "bad_index");
  assert.equal((await call(j, "POST", path, { index: 0, guess: 50 }, { origin: "https://evil.example" })).status, 403);
  assert.equal((await call(j, "POST", path, { index: 0, guess: 50 }, { origin: null })).status, 403);
  assert.equal((await call(j, "POST", "/api/games/quiz/r-zzzzzzzzzz/guess", { index: 0, guess: 50 })).status, 404);
  assert.equal((await call(j, "GET", "/api/games/quiz/not-a-quiz")).status, 404);
});

test("random quizzes: a challenge link replays the same five; new quizzes are rate limited", async () => {
  const j = jar();
  const made = await call(j, "POST", "/api/games/quiz");
  assert.equal(made.status, 201, made.text);
  const quiz = made.body.quiz;
  assert.match(quiz.id, /^r-[A-Za-z0-9_-]{10}$/);
  assert.equal(quiz.challenge, `/play?mode=guess&quiz=${quiz.id}`);
  assert.doesNotMatch(made.text, PERCENT_KEYS);
  const friend = await call(jar(), "GET", `/api/games/quiz/${quiz.id}`);
  assert.deepEqual(friend.body.quiz.rounds.map((r) => r.url), quiz.rounds.map((r) => r.url));
  assert.deepEqual(friend.body.quiz.progress.results, []);
  assert.equal((await call(j, "POST", "/api/games/quiz", undefined, { origin: "https://evil.example" })).status, 403);
  const statuses = [];
  for (let i = 0; i < 30; i++) statuses.push((await call(j, "POST", "/api/games/quiz")).status);
  assert.equal(statuses.at(-1), 429);
});

test("badges: earned and locked with progress, told once; events are checked", async () => {
  const j = jar();
  const anon = await call(j, "GET", "/api/badges");
  assert.equal(anon.body.signedIn, false);
  assert.ok(anon.body.badges.length >= 18 && anon.body.badges.every((b) => !b.earned));

  const { quiz } = (await call(j, "GET", "/api/games/quiz")).body;
  const pool = await serverPool();
  for (const r of quiz.rounds) await call(j, "POST", `/api/games/quiz/${quiz.id}/guess`, { index: r.index, guess: 50 });
  const listed = await call(j, "GET", "/api/badges");
  const first = listed.body.badges.find((b) => b.id === "quiz");
  assert.deepEqual([first.earned, first.new, first.progress, first.target], [true, true, 1, 1]);
  const votes = listed.body.badges.find((b) => b.id === "votes10");
  assert.deepEqual([votes.earned, votes.progress, votes.target], [false, 0, 10]);
  assert.equal((await call(j, "GET", "/api/badges")).body.badges.find((b) => b.id === "quiz").new, false);

  const share = await call(j, "POST", "/api/badges", { kind: "share" });
  assert.deepEqual(share.body, { recorded: true, badges: ["share"] });
  assert.equal((await call(j, "POST", "/api/badges", { kind: "visit", url: "https://not-listed.example" })).body.error, "unknown_portfolio");
  assert.equal((await call(j, "POST", "/api/badges", { kind: "vote" })).status, 400);
  assert.equal((await call(j, "POST", "/api/badges", { kind: "visit", url: SITES[1] })).body.recorded, true);
  assert.equal((await call(j, "POST", "/api/badges", { kind: "visit", url: SITES[1] })).body.recorded, false, "visits are distinct");

  const eye = await call(j, "GET", "/api/games/eye");
  assert.equal(eye.status, 200);
  // People's view counts for each guessed site people have voted on. The date picks the five, and on some days
  // (2026-12-29) it is five sites nobody has voted on, so the count is worked out from the pool.
  const votedOn = quiz.rounds.filter((r) => pool.sites.find((x) => x.u === r.url)?.p != null).length;
  assert.equal(eye.body.eye.guesses.crowd.of, votedOn, JSON.stringify(eye.body.eye));
  assert.equal(eye.body.eye.guesses.ai.of, quiz.rounds.length);
  assert.ok(pool.totals.people >= SITES.length);
});

test("sign-in moves a guest's quizzes and badges to the account", async () => {
  const guest = jar();
  const { quiz } = (await call(guest, "GET", "/api/games/quiz")).body;
  for (const r of quiz.rounds) await call(guest, "POST", `/api/games/quiz/${quiz.id}/guess`, { index: r.index, guess: 40 });
  await call(guest, "POST", "/api/badges", { kind: "share" });
  const me = await account();
  const signed = jar(`${me.cookie}; pr_anon=${guest.get("pr_anon")}`);
  const claim = await call(signed, "POST", "/api/claim");
  assert.equal(claim.status, 200, claim.text);
  // On another browser, the account has them.
  const elsewhere = jar(me.cookie);
  const badges = (await call(elsewhere, "GET", "/api/badges")).body;
  assert.equal(badges.signedIn, true);
  assert.ok(badges.badges.find((b) => b.id === "quiz").earned);
  assert.ok(badges.badges.find((b) => b.id === "share").earned);
  assert.equal((await call(elsewhere, "GET", `/api/games/quiz/${quiz.id}`)).body.quiz.progress.finished, true);
});

test("claims: sign-in required, review by the site owner, then owner actions; strangers can't act", async () => {
  assert.equal((await call(jar(), "POST", "/api/owner/claims", { url: OWNED })).status, 401);
  const owner = await account();
  const j = jar(owner.cookie);
  assert.equal((await call(j, "POST", "/api/owner/claims", { url: "https://not-listed.example" })).body.error, "unknown_portfolio");
  assert.equal((await call(j, "POST", "/api/owner/claims", { url: OWNED, method: "manual", note: "x".repeat(501) })).status, 400);
  assert.equal((await call(j, "POST", "/api/owner/claims", { url: OWNED, method: "manual" }, { origin: "https://evil.example" })).status, 403);
  const asked = await call(j, "POST", "/api/owner/claims", { url: OWNED, method: "manual", note: "My site; see the footer." });
  assert.equal(asked.status, 200, asked.text);
  assert.equal(asked.body.claim.status, "review");
  assert.match(asked.body.claim.meta.tag, /^<meta name="portfoliorank-verify" content="[A-Za-z0-9_-]{16}">$/);
  assert.equal((await call(j, "GET", "/api/owner/claims")).body.claims[0].url, OWNED);
  assert.equal((await call(j, "POST", "/api/owner/actions", { url: OWNED, action: "hide_grade" })).body.error, "not_owner");

  // Only the admin account reviews.
  assert.equal((await call(j, "GET", "/api/admin/claims")).status, 403);
  const admin = jar((await account({ admin: true })).cookie);
  const queue = (await call(admin, "GET", "/api/admin/claims")).body.claims;
  const mine = queue.find((c) => c.url === OWNED && c.owner === owner.id);
  assert.ok(mine);
  assert.equal((await call(admin, "POST", "/api/admin/claims", { id: mine.id, decision: "maybe" })).status, 400);
  assert.equal((await call(admin, "POST", "/api/admin/claims", { id: mine.id, decision: "verified" })).body.claim.status, "verified");
  assert.equal((await call(admin, "POST", "/api/admin/claims", { id: mine.id, decision: "rejected" })).status, 409);

  // Before hiding, anyone signed in gets the full report, with no "only you" note.
  const stranger = jar((await account()).cookie);
  const shown = await call(stranger, "GET", `/report/print?url=${encodeURIComponent(OWNED)}`);
  assert.equal(shown.status, 200);
  assert.ok(shown.text.includes("data-section=") && !shown.text.includes("data-hidden-grade"), "shown grade: full report, no private note");

  // The owner hides the grade: the report is the owner's alone, and still the full one.
  assert.deepEqual((await call(j, "POST", "/api/owner/actions", { url: OWNED, action: "hide_grade" })).body.state, { hideGrade: true, removedAt: null, removeAfter: null });
  const refused = await call(stranger, "GET", `/report/print?url=${encodeURIComponent(OWNED)}`);
  assert.equal(refused.status, 403);
  assert.ok(!refused.text.includes("data-section=") && !refused.text.includes('data-stat="code"'), "a stranger sees nothing of a hidden grade");
  const own = await call(j, "GET", `/report/print?url=${encodeURIComponent(OWNED)}`);
  assert.equal(own.status, 200);
  assert.ok(own.text.includes("data-hidden-grade"), "the owner is told only they can see it");
  assert.ok(own.text.includes("data-section=") && own.text.includes('class="ways'), "the owner's hidden grade: the full report, sections and fixes");
  assert.ok(own.text.includes('data-stat="code"'), "the owner's hidden grade: the code score");
  assert.equal((await call(stranger, "POST", "/api/owner/actions", { url: OWNED, action: "remove", confirm: true })).status, 403);

  const regrade = await call(j, "POST", "/api/owner/actions", { url: OWNED, action: "regrade" });
  assert.deepEqual(regrade.body.regrade, { queued: true, pending: true });
  assert.equal((await call(j, "POST", "/api/owner/actions", { url: OWNED, action: "regrade" })).body.regrade.queued, false);
  assert.equal((await call(j, "POST", "/api/owner/actions", { url: OWNED, action: "remove" })).body.error, "confirm_required");
  // The claim was reviewed, so it may remove; the removal is held a day.
  assert.equal((await call(j, "GET", "/api/owner/claims")).body.claims.find((c) => c.url === OWNED).removable, true);
  const removed = await call(j, "POST", "/api/owner/actions", { url: OWNED, action: "remove", confirm: true });
  assert.equal(removed.body.state.removedAt, null);
  const removeAfter = Date.parse(removed.body.state.removeAfter);
  assert.ok(Math.abs(removeAfter - Date.now() - 24 * 3600000) < 60000, "a day from now");
  assert.equal((await call(j, "GET", `/report/print?url=${encodeURIComponent(OWNED)}`)).status, 200, "still listed while held");
  const held = (await call(admin, "GET", "/api/admin/removals")).body.pending.find((p) => p.url === OWNED);
  assert.equal(held.requestedBy, owner.id);
  // The hourly tick (worker/owner-removals.ts) once the day is up: gone from the site.
  assert.deepEqual(await applyDueRemovals(db, { now: new Date(removeAfter) }), [OWNED]);
  assert.equal((await call(j, "GET", `/report/print?url=${encodeURIComponent(OWNED)}`)).status, 404);
  const log = (await db.execute({ sql: "SELECT action FROM claim_log WHERE url = ? ORDER BY id", args: [OWNED] })).rows.map((r) => String(r.action));
  assert.deepEqual(log.slice(-8), ["claim_started", "claim_review", "claim_verified", "hide_grade", "regrade_requested", "regrade_already_pending", "remove_requested", "remove"]);

  // Only the admin can take it back, from this site's pages.
  assert.equal((await call(j, "POST", "/api/admin/removals", { url: OWNED, action: "undo" })).status, 403);
  assert.equal((await call(admin, "POST", "/api/admin/removals", { url: OWNED, action: "undo" }, { origin: "https://evil.example" })).status, 403);
  const undone = await call(admin, "POST", "/api/admin/removals", { url: OWNED, action: "undo" });
  assert.equal(undone.status, 200, undone.text);
  assert.deepEqual([undone.body.wasRemoved, undone.body.state.removedAt], [true, null]);
  assert.match(undone.body.note, /restored in the next weekly update/);
  assert.equal((await call(j, "GET", `/report/print?url=${encodeURIComponent(OWNED)}`)).status, 200, "listed again");
  assert.equal((await call(admin, "POST", "/api/admin/removals", { url: OWNED, action: "undo" })).status, 404);
});

test("claims: a repository link proves nothing, and a link alone can't hide the grade or remove a site", async () => {
  // Bob's repository is linked from Jane's page: no claim for Bob.
  const site = LISTED[22];
  const page = { html: `<a href="https://github.com/bob/shared-app">Code</a>`, finalUrl: site };
  assert.equal(autoProof({ url: site, page, login: "bob" }), null);
  // A claim verified by a profile link (a collaborator's, say) may ask for a re-grade, but neither hide the grade nor remove the site.
  const bob = await account({ login: "bob" });
  const j = jar(bob.cookie);
  await call(j, "GET", "/api/owner/claims");
  await call(j, "POST", "/api/owner/claims", { url: site, method: "manual" });
  await db.execute({ sql: "UPDATE claims SET status = 'verified', method = 'github_link' WHERE url = ? AND owner = ?", args: [site, bob.id] });
  const claim = (await call(j, "GET", "/api/owner/claims")).body.claims.find((c) => c.url === site);
  assert.equal(claim.removable, false);
  const res = await call(j, "POST", "/api/owner/actions", { url: site, action: "remove", confirm: true });
  assert.equal(res.status, 403);
  assert.equal(res.body.error, "remove_needs_meta");
  for (const action of ["hide_grade", "show_grade"]) {
    const r = await call(j, "POST", "/api/owner/actions", { url: site, action });
    assert.equal(r.status, 403);
    assert.equal(r.body.error, "hide_needs_meta");
  }
  assert.deepEqual((await db.execute({ sql: "SELECT removed_at, remove_after FROM portfolio_owner WHERE url = ?", args: [site] })).rows.map((r) => [r.removed_at, r.remove_after]), [], "nothing changed for the site");
});

test("claims: a GitHub account younger than 30 days can't act as an owner, even once verified", async () => {
  const site = LISTED[21];
  const admin = jar((await account({ admin: true })).cookie);
  for (const ageDays of [5, null]) {
    // null: a session from before the account date was recorded.
    const fresh = await account({ ageDays });
    const j = jar(fresh.cookie);
    assert.equal((await call(j, "POST", "/api/owner/claims", { url: site, method: "manual" })).body.claim.status, "review");
    const mine = (await call(admin, "GET", "/api/admin/claims")).body.claims.find((c) => c.url === site && c.owner === fresh.id);
    assert.equal((await call(admin, "POST", "/api/admin/claims", { id: mine.id, decision: "verified" })).body.claim.status, "verified");
    for (const body of [{ url: site, action: "hide_grade" }, { url: site, action: "remove", confirm: true }]) {
      const res = await call(j, "POST", "/api/owner/actions", body);
      assert.equal(res.status, 403, res.text);
      assert.equal(res.body.error, "account_too_new");
      assert.equal(res.body.minAccountAgeDays, 30);
    }
  }
  const state = (await db.execute({ sql: "SELECT hide_grade, removed_at FROM portfolio_owner WHERE url = ?", args: [site] })).rows[0];
  assert.ok(!state || (Number(state.hide_grade) === 0 && state.removed_at == null), "nothing changed");
});

test("live stats: many numbers in one cached answer, GitHub numbers included", async () => {
  const res = await fetch(`${BASE}/api/stats/live`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("cache-control"), /public, max-age=60/);
  const s = await res.json();
  for (const k of ["portfolios", "graded", "gradedThisWeek", "votesToday", "votes", "quizzesPlayed"]) assert.equal(typeof s[k], "number", k);
  assert.equal("changedThisMonth" in s, false, "no longer measured");
  assert.equal(s.portfolios, LISTED_COUNT);
  assert.ok(s.graded >= 1);
  assert.ok(s.quizzesPlayed >= 3);
  assert.equal(s.stars, 12);
  assert.equal(s.contributors, 321);
  assert.ok("commonRole" in s && "averageTier" in s && "newest" in s && "ownDomainPct" in s && "resumePct" in s);
});

test("report download: signed in, or a one-time link sent through the email gate", async () => {
  const path = `/report/print?url=${encodeURIComponent(REPORT)}`;
  const anon = await call(jar(), "GET", path);
  assert.equal(anon.status, 401);
  const me = jar((await account()).cookie);
  const page = await call(me, "GET", path);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-type"), /text\/html/);
  // The profile as a report card (lib/report-card.mjs): its name, its standing, the date and a paper layout.
  assert.ok(page.text.includes("Portfolio report card") && page.text.includes('data-stat="votes"') && page.text.includes("@media print"));
  assert.ok(page.text.includes('class="btn btn-gold print"'), "Save as PDF");
  assert.ok(!page.text.includes("Clean type and spacing") && !page.text.includes("Name and role clear at the top"), "no Gemini note is shown (owner, 2026-11-23)");
  assert.equal((await call(me, "GET", `/report/print?url=${encodeURIComponent("https://not-listed.example")}`)).status, 404);

  const j = jar();
  const to = `report-${Date.now()}@example.dev`;
  assert.equal((await call(j, "POST", "/api/report/email", { url: REPORT, email: "not-an-email" })).body.error, "bad_email");
  assert.equal((await call(j, "POST", "/api/report/email", "{nope")).body.error, "bad_request");
  assert.equal((await call(j, "POST", "/api/report/email", { url: "https://not-listed.example", email: to })).body.error, "unknown_portfolio");
  assert.equal((await call(j, "POST", "/api/report/email", { url: REPORT, email: to }, { origin: "https://evil.example" })).status, 403);
  const mail = await call(j, "POST", "/api/report/email", { url: REPORT, email: to });
  assert.equal(mail.status, 202, mail.text);
  assert.deepEqual(mail.body, { sent: true });

  // The email went through the shared gate (kind "report-link"), which logs no address.
  const sent = (await db.execute({ sql: "SELECT text FROM email_outbox WHERE kind = 'report-link' AND to_addr = ? ORDER BY id DESC LIMIT 1", args: [to] })).rows[0];
  assert.ok(sent, "the email is in the test outbox");
  const gateLog = (await db.execute("SELECT kind, status, to_hash FROM email_sends WHERE kind = 'report-link' ORDER BY id DESC LIMIT 1")).rows[0];
  assert.equal(gateLog.status, "sent");
  assert.ok(!String(gateLog.to_hash).includes("@"));
  const link = String(sent.text).match(/(\/report\/print\?t=[^\s]+)/)?.[1];
  assert.ok(link, sent.text);

  // The link opens that one report in that browser, once.
  const visitor = jar();
  const open = await call(visitor, "GET", link, undefined, { redirect: "manual" });
  assert.equal(open.status, 303);
  assert.equal(open.headers.get("location"), path);
  assert.equal((await call(visitor, "GET", path)).status, 200);
  assert.equal((await call(visitor, "GET", `/report/print?url=${encodeURIComponent(SITES[1])}`)).status, 401, "only that report");
  assert.equal((await call(jar(), "GET", link, undefined, { redirect: "manual" })).status, 410, "used");
  // The retired grader's email-link route opens nothing (it redirects to /add), and a forged pass is ignored.
  const asGrade = await call(jar(), "GET", `/api/grade/link?t=${link.split("?t=")[1]}`, undefined, { redirect: "manual" });
  assert.equal(asGrade.status, 308);
  assert.match(asGrade.headers.get("location") ?? "", /\/add(\?|$)/);
  assert.equal((await call(jar(), "GET", `/report/print?t=${"e2e".padEnd(43, "x")}`, undefined, { redirect: "manual" })).status, 410, "forged");
  assert.equal((await call(jar(`pr_report=${Date.now() + 9e6}|${REPORT}.${"a".repeat(43)}`), "GET", path)).status, 401);
});

test("report links by email: a few a day per network, however many browsers it uses", async () => {
  const send = (ip, i) =>
    fetch(`${BASE}/api/report/email`, {
      method: "POST",
      headers: { origin: BASE, "content-type": "application/json", "cf-connecting-ip": ip },
      body: JSON.stringify({ url: REPORT, email: `net-${Date.now()}-${i}@example.dev` }),
    });
  const statuses = [];
  // Fresh cookies every time, from one IPv6 /64.
  for (let i = 0; i < 4; i++) statuses.push((await send(`2001:db8:77:1::${i + 1}`, i)).status);
  assert.deepEqual(statuses, [202, 202, 202, 429]);
  assert.equal((await send("2001:db8:77:2::1", 9)).status, 202, "another network has its own");
});
