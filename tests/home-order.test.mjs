// The home page reads the same order /top shows (lib/home.ts boardOrder,
// topTen): with RANKING_V2 off, the ELO board of face-off votes (lib/leaderboard.ts
// eloOrder, which loadLeaderboard renders), never Gemini's order, and
// a database error is not hidden as an empty board. Offline: a throwaway
// SQLite file, lib/*.ts loaded the way Next does.
import { before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";
import { rosterSites } from "./helpers/sites.mjs";

register(
  "data:text/javascript," +
    encodeURIComponent(`
const root = ${JSON.stringify(new URL("../", import.meta.url).href)};
const EXT = ["", ".ts", ".tsx", ".mjs", ".js"];
export async function resolve(specifier, context, next) {
  const local = specifier.startsWith("@/") ? root + specifier.slice(2) : /^\\.\\.?\\//.test(specifier) && context.parentURL?.endsWith(".ts") ? new URL(specifier, context.parentURL).href : null;
  if (!local) return next(specifier, context);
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
  if (!url.endsWith(".json")) return next(url, context);
  const r = await next(url, { ...context, format: "json", importAttributes: { type: "json" } });
  return { format: "module", source: "export default " + String(r.source), shortCircuit: true };
}`)
);

process.env.LOCAL_DB_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "home-order-")), "db.sqlite");
delete process.env.TURSO_DATABASE_URL;
delete process.env.RANKING_V2;

let db, eloOrder, loadLeaderboard;
before(async () => {
  ({ db } = await import("../lib/db.ts"));
  ({ eloOrder, loadLeaderboard } = await import("../lib/leaderboard.ts"));
  await (await import("../lib/db.ts")).ensureSchema();
});

test("with RANKING_V2 off, the home order is the ELO board /top renders, place for place", async () => {
  const sites = rosterSites(15).map((p) => p.url);
  // ELO from people's votes; one site with no votes is not on the board. Gemini's letter (here S on the weakest) plays no part.
  for (const [i, url] of sites.entries()) {
    await db().execute({ sql: "INSERT OR REPLACE INTO ratings (url, elo, votes) VALUES (?, ?, ?)", args: [url, 1500 - i * 10, i === 14 ? 0 : 3] });
    await db().execute({ sql: "INSERT OR REPLACE INTO portfolios (url, status, ai_rubric) VALUES (?, 'live', ?)", args: [url, JSON.stringify({ tier: i === 13 ? "S" : "C", is_portfolio: true })] });
  }
  const order = (await eloOrder(100)).map((r) => r.url);
  const board = (await loadLeaderboard(100)).rows;
  assert.deepEqual(order, board.map((r) => r.url), "the same sites in the same order");
  assert.deepEqual(board.map((r) => r.rank), order.map((_, i) => i + 1), "the same places");
  assert.equal(order.length, 14);
  assert.equal(order[0], sites[0]);
  assert.ok(!order.includes(sites[14]), "no votes, not on the board");
});

test("tied ELO sites keep one order (by address), so the cached pool and /top agree", async () => {
  const sites = rosterSites(4).map((p) => p.url);
  await db().execute("DELETE FROM ratings");
  for (const url of [...sites].reverse()) await db().execute({ sql: "INSERT OR REPLACE INTO ratings (url, elo, votes) VALUES (?, 1500, 3)", args: [url] });
  assert.deepEqual((await eloOrder(10)).map((r) => r.url), [...sites].sort());
});

test("an equal ELO shares a place, on the board and past its last row", async () => {
  const sites = rosterSites(6).map((p) => p.url).sort();
  const elos = [1600, 1550, 1550, 1550, 1500, 1500];
  await db().execute("DELETE FROM ratings");
  for (const [i, url] of sites.entries()) await db().execute({ sql: "INSERT INTO ratings (url, elo, votes) VALUES (?, ?, 3)", args: [url, elos[i]] });
  const rows = (await loadLeaderboard(100)).rows;
  assert.deepEqual(rows.map((r) => [r.rank, r.tied, r.sharedBy]), [[1, false, 1], [2, true, 3], [2, true, 3], [2, true, 3], [5, true, 2], [5, true, 2]]);
  // Cut inside a tie: the rows shown still count all of it.
  assert.deepEqual((await eloOrder(2)).map((r) => [r.rank, r.tied, r.sharedBy]), [[1, false, 1], [2, true, 3]]);
});

test("the board's vote count is the votes that count, not every row of the vote log", async () => {
  const [a, b] = rosterSites(2).map((p) => p.url);
  const vote = (i, type) => db().execute({ sql: "INSERT INTO votes (winner, loser, pair_key, rater_type, rater_id) VALUES (?, ?, ?, ?, ?)", args: [a, b, `count-${i}`, type, `${type}:${i}`] });
  for (const [i, type] of ["human", "human", "anon", "anon", "anon", "ai"].entries()) await vote(i, type);
  // Kept an hour (lib/leaderboard.ts countedVotes): read it fresh.
  await db().execute("DELETE FROM cache WHERE k LIKE '%counted-votes%'");
  assert.equal((await loadLeaderboard(10)).totalVotes, 2);
});

test("the home page reads /top's order in each flag state, never hides a database error, and caches its pool", () => {
  const src = fs.readFileSync(new URL("../lib/home.ts", import.meta.url), "utf8");
  const has = (re, msg) => assert.ok(re.test(src), msg);
  has(/\?\s*\(await rankedSites\(10\)\)/, "tiers on: the ranked board");
  has(/:\s*\(await eloOrder\(10\)\)/, "tiers off: the ELO board");
  assert.ok(!/rankedSites\([^)]*\)\.catch|eloOrder\([^)]*\)\.catch/.test(src), "an error is not turned into an empty board");
  assert.ok(!/gradedPool/.test(src), "never the AI grade's order");
  has(/cached<\{ sites: PoolSite\[\]; total: number \}>\("home", `pool:/, "the pool is cached");
  // The cache is an hour old at most; the count in the hero is read now, from the row /top counts.
  has(/ranked: tiersShown\(\) \? \(meta\?\.n \?\? ranked\) : null/, "the hero counts what /top and the Live card count");
});
