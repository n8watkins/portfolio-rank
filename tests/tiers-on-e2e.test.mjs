// End to end with the tier ranking on (RANKING_V2 "true"): ranking is code
// only (RANKING.md). The launch switches are build-time values for the
// prerendered pages (/top, /grading, the home page: next.config.ts), so this
// test makes its own build beside the usual one (NEXT_DIST_DIR), on its own
// throwaway database: listed sites measured by code and never graded by
// Gemini, ranked by the real rebuild (lib/tiers-store.mjs refreshTiers).
// Then a visitor's requests: the leaderboard is the ranked board in the
// order of the Code checks points, with letters; the pages say grades and
// letters come from code checks and promise no AI comparison; the API serves
// the same board; the old comparison views are gone; and nothing wrote the
// old comparison tables or asked Gemini (no key is set in a test run).
//
// Runs with the end-to-end tests only (scripts/test-e2e.sh sets E2E_BASE_URL).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createClient } from "@libsql/client";
import feed from "../data/feed.json" with { type: "json" };
import { migrate } from "../lib/schema.mjs";
import { ensureRosterSchema } from "../pipeline/roster.mjs";
import { refreshTiers } from "../lib/tiers-store.mjs";
import { applyFaceoff, readTierMeta, standingOf, topRows } from "../lib/tiers-db.mjs";
import { isPublicTier } from "../lib/tiers.mjs";

const skip = !process.env.E2E_BASE_URL;
const DIST = ".next-tiers";
const NOW = Date.parse("2026-12-08T12:00:00Z");
const CAPTURED = "2026-12-06 10:00:00";

// Twenty listed sites with plain addresses. The first has every basic, the last none of them.
const plain = feed.filter((p) => !new URL(p.url).search && new URL(p.url).pathname.replace(/\/+$/, "") === "");
const SITES = plain.slice(600, 620);
const BEST = SITES[0];
const WORST = SITES[SITES.length - 1];

/** Measured facts as the capture stores them: all six portfolio signals, and `k` of the basics that score. */
const facts = (k) => ({
  v: 2,
  resume: k > 0,
  github: k > 1,
  contact: k > 2,
  own_domain: k > 3,
  footer_year: k > 4 ? 2026 : 2019,
  project_links: k > 5 ? { checked: 3, ok: 3, broken: 0, blocked: 0 } : { checked: 3, ok: 0, broken: 3, blocked: 0 },
  signals: { name: true, projects: true, about: true, contact: true, resume: true, github: true, score: 6 },
  measured_at: "2026-12-06T10:00:00Z",
});
/** Basics that score, by place in SITES: 6 for the first, then fewer, 0 for the last. */
const basicsOf = (i) => (i === 0 ? 6 : i === SITES.length - 1 ? 0 : 1 + (i % 5));

const freePort = () =>
  new Promise((ok, no) => {
    const s = net.createServer();
    s.once("error", no);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });

const run = (args, env) =>
  new Promise((ok, no) => {
    const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("error", no);
    child.on("close", (code) => (code === 0 ? ok(out) : no(new Error(`next ${args.join(" ")} exited ${code}:\n${out.slice(-3000)}`))));
  });

let base;
let db;
let server;
let dir;
let expected;

before(async () => {
  if (skip) return;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "tiers-on-e2e-"));
  const file = path.join(dir, "db.sqlite");
  db = createClient({ url: `file:${file}`, timeout: 10000 });
  await migrate(db);
  await ensureRosterSchema(db);
  await db.batch(
    SITES.map((s, i) => ({
      sql: "INSERT INTO portfolios (url, name, status, shot_key, captured_at, facts) VALUES (?, ?, 'live', ?, ?, ?)",
      args: [s.url, s.name, `tiers-on-${i}`, CAPTURED, JSON.stringify(facts(basicsOf(i)))],
    })),
    "write"
  );
  // The real rebuild: points from the saved checks, places from the points, letters from the places.
  const built = await refreshTiers(db, { now: NOW });
  assert.equal(built.library, SITES.length, "every measured site is a library member without a Gemini grade");
  const meta = await readTierMeta(db);
  expected = (await topRows(db, 100)).map((r) => ({ url: r.url, points: r.points, tier: standingOf(r, meta).tier }));

  const port = await freePort();
  const env = { ...process.env, RANKING_V2: "true", NEXT_DIST_DIR: DIST, LOCAL_DB_FILE: file, PORT: String(port) };
  delete env.RANKING_AI_COMPARE;
  delete env.GEMINI_API_KEY;
  await run(["build"], env);
  server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(port)], { env, stdio: "ignore", detached: true });
  base = `http://localhost:${port}`;
  for (let i = 0; i < 60; i++) {
    if (await fetch(`${base}/`).then(() => true, () => false)) return;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error("the tiers-on server did not start");
});

after(() => {
  if (server) {
    try {
      process.kill(-server.pid);
    } catch {
      server.kill();
    }
  }
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(path.join(process.cwd(), DIST), { recursive: true, force: true });
});

/** A page as a visitor reads it: React's text separators and HTML entities for quotes taken out. */
const get = async (p) => {
  const res = await fetch(base + p, { redirect: "manual" });
  const html = (await res.text()).replaceAll("<!-- -->", "").replaceAll("&#x27;", "'").replaceAll("&quot;", '"');
  return { status: res.status, html };
};
const mainOf = (html) => html.slice(html.indexOf("<main"), html.indexOf("</main>"));
/** The sites a board lists, in the order shown. */
const listed = (html) => [...mainOf(html).matchAll(/<li[^>]*><a href="\/p\/([^"]+)"/g)].map((m) => decodeURIComponent(m[1]));

/** What the old system said; none of it may be on a page any more. */
const OLD_PROMISES = [/AI comparison counts/i, /an AI comparison (a quarter|half)/i, /AI's comparisons/i, /crowd's and an AI's view/i, /Merged/, /Ranked by ELO from face-off votes/, /face-offs set your tier/, /lean on the AI grade/, /No AI model decides anything/];

test("the rebuild ranks measured sites by their Code checks points alone", { skip }, () => {
  assert.equal(expected.length, SITES.length);
  assert.equal(expected[0].url, BEST.url, "every basic: first");
  assert.equal(expected.at(-1).url, WORST.url, "no basics: last");
  for (let i = 1; i < expected.length; i++) assert.ok(expected[i - 1].points >= expected[i].points, `place ${i} has no fewer points than place ${i + 1}`);
  assert.ok(expected[0].points > expected.at(-1).points);
  // Letters by share of the order: A at the top, C at the bottom, no S (it is earned with votes) and no D.
  assert.equal(expected[0].tier[0], "A");
  assert.equal(expected.at(-1).tier[0], "C");
  assert.ok(expected.every((e) => /^[ABC][+-]?$/.test(e.tier)));
});

test("/top is the ranked board in the code checks order, with letters, and says where the order comes from", { skip }, async () => {
  const top = await get("/top");
  assert.equal(top.status, 200);
  const main = mainOf(top.html);
  assert.deepEqual(listed(top.html), expected.map((e) => e.url));
  for (const text of [
    "Every portfolio starts from code checks of its page, its speed and its share card; people's face-off votes refine the order.",
    "Your tier comes from your place.",
    "a place from the Code checks score, out of 100",
    "people's face-off votes move it from there; sign in for yours to count",
    "No AI comparison runs.",
    "It is not a verdict on the developer.",
  ]) {
    assert.ok(main.replace(/\s+/g, " ").includes(text), `/top says "${text}"`);
  }
  for (const old of OLD_PROMISES) assert.doesNotMatch(main, old);
  // A public letter on the rows that have one (A and B); none on the C rows.
  const shown = expected.filter((e) => isPublicTier(e.tier)).length;
  assert.ok(shown > 0 && shown < expected.length);
  assert.equal([...main.matchAll(/role="img" aria-label="Tier [AB]( plus| minus)?"/g)].length, shown);
  assert.equal([...main.matchAll(/aria-label="Tier [CD]/g)].length, 0);
  assert.match(top.html, /<meta name="description" content="Developer portfolios ranked from code checks of each page, refined by people(&#x27;|')s face-off votes\."/);
});

test("the leaderboard API serves the same ranked board; the old comparison views are gone", { skip }, async () => {
  const res = await fetch(`${base}/api/leaderboard?limit=5`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.board, "ranked");
  assert.equal(body.total, SITES.length);
  assert.deepEqual(body.rows.map((r) => [r.rank, r.url]), expected.slice(0, 5).map((e, i) => [i + 1, e.url]));
  assert.equal(body.rows[0].tier, expected[0].tier);
  assert.equal(body.rows[0].votes, 0);
  // Whatever view a caller asks for, there is one board.
  const old = await (await fetch(`${base}/api/leaderboard?view=ai&limit=5`)).json();
  assert.deepEqual(old, body);
  const all = await (await fetch(`${base}/api/leaderboard`)).json();
  assert.deepEqual(all.rows.filter((r) => r.tier == null).map((r) => r.url), expected.filter((e) => !isPublicTier(e.tier)).map((e) => e.url), "a C tier is not public");
  for (const view of ["ai", "people", "merged"]) assert.equal((await get(`/top/${view}`)).status, 404, `/top/${view}`);
});

test("How grading works and the home page say a tier starts from code checks and people's votes refine it", { skip }, async () => {
  const grading = await get("/grading");
  assert.equal(grading.status, 200);
  const main = mainOf(grading.html);
  for (const text of [
    "Your tier starts from code checks of your page, its speed and its share card. People's face-off votes refine it from there.",
    "No AI model grades a page.",
    "Your tier is your place in the ranking",
    "People's face-off votes refine it from there: a signed-in vote moves the two portfolios it compares, the winner up and the loser down.",
    "A practice vote moves nothing.",
    "No AI comparison runs.",
    "Votes are what move a place after its start.",
    "Points from automated checks",
    "From code checks to a tier",
    "Sets your tier, once a day",
    `Ranked against ${SITES.length} portfolios today.`,
  ]) {
    assert.ok(main.replace(/\s+/g, " ").includes(text), `/grading says "${text}"`);
  }
  for (const old of OLD_PROMISES) assert.doesNotMatch(main, old);

  const home = await get("/");
  assert.equal(home.status, 200);
  assert.ok(home.html.includes("By code checks and votes"), "the home page's Top 10 names its order");
  for (const old of OLD_PROMISES) assert.doesNotMatch(mainOf(home.html), old);
});

test("showing tiers fills no comparison table and asks no AI", { skip }, async () => {
  const tables = new Set((await db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")).rows.map((r) => String(r.name)));
  for (const t of ["site_ratings", "rank_history", "ranking_runs", "comparisons"]) {
    if (!tables.has(t)) continue;
    assert.equal(Number((await db.execute(`SELECT COUNT(*) AS n FROM ${t}`)).rows[0].n), 0, `${t} stays empty`);
  }
  // Every place came from the points: no face-off counted for anyone.
  const t = (await db.execute("SELECT COUNT(*) AS n, SUM(seeded) AS seeded, SUM(faceoffs) AS faceoffs, SUM(votes) AS votes FROM tier_ratings WHERE member = 1")).rows[0];
  assert.deepEqual([Number(t.n), Number(t.seeded), Number(t.faceoffs), Number(t.votes)], [SITES.length, SITES.length, 0, 0]);
  assert.equal(Number((await db.execute("SELECT COUNT(*) AS n FROM portfolios WHERE ai_rubric IS NOT NULL AND json_extract(ai_rubric, '$.model') IS NOT NULL")).rows[0].n), 0, "no site has a Gemini grade");
});

// Last, because it changes the order: people's votes are what refine a place after its start.
test("a person's face-off vote refines the order: the winner passes the site it beat", { skip }, async () => {
  const [above, below] = [expected[9], expected[10]];
  assert.ok(await applyFaceoff(db, { winner: below.url, loser: above.url, rater: "human", at: new Date(NOW).toISOString() }));
  const rows = (await (await fetch(`${base}/api/leaderboard`)).json()).rows;
  const place = (url) => rows.find((r) => r.url === url);
  assert.ok(place(below.url).rank < place(above.url).rank, "the winner is now above the loser");
  assert.ok(place(below.url).rank < 11, "the winner moved up");
  assert.ok(place(above.url).rank > 10, "the loser moved down");
  assert.deepEqual([place(below.url).votes, place(above.url).votes], [1, 1]);
  // Nobody else's vote count changed, and the vote wrote nothing to the retired comparison tables.
  assert.equal(rows.filter((r) => r.votes > 0).length, 2);
  assert.equal(Number((await db.execute("SELECT COUNT(*) AS n FROM comparisons")).rows[0].n), 0);
});
