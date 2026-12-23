// End to end: GET /api/leaderboard on the running production build
// (`npm run test:e2e`). The API serves the board /top shows. This build has
// tiers not shown (RANKING_V2 off, scripts/test-e2e.sh), so it is the ELO
// board from face-off votes; the ranked board with tiers on is
// tests/tiers-on-e2e.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@libsql/client";
import { migrate } from "../lib/schema.mjs";
import { listedSites } from "./helpers/sites.mjs";

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:7691";
const DB_URL = process.env.E2E_DB_URL ?? `file:${process.cwd()}/data/portfoliorank.db`;
const db = createClient({ url: DB_URL, timeout: 10000 });

test("leaderboard API: the ELO board best first, listed and shown sites with a counted vote only, no letters", async () => {
  await migrate(db);
  const sites = listedSites("leaderboard-api");
  const [a, b, c, d] = sites.map((p) => p.url);
  const rate = (url, elo, votes) => ({ sql: "INSERT INTO ratings (url, elo, votes) VALUES (?, ?, ?) ON CONFLICT(url) DO UPDATE SET elo = excluded.elo, votes = excluded.votes", args: [url, elo, votes] });
  await db.batch([
    rate(b, 2400, 9),
    // Not on the list: never shown.
    rate("https://not-on-the-list.example", 2390, 9),
    rate(a, 2380, 2),
    // No counted vote yet: not on the board.
    rate(d, 2370, 0),
    rate(c, 2360, 4),
  ]);
  for (const url of [a, b, c, d]) {
    await db.execute({ sql: "INSERT INTO portfolios (url, status) VALUES (?, 'live') ON CONFLICT(url) DO UPDATE SET status = 'live', health = NULL, delisted_at = NULL", args: [url] });
  }
  try {
    const res = await fetch(`${BASE}/api/leaderboard?limit=2`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.board, "elo");
    assert.deepEqual(body.rows.map((r) => [r.rank, r.url, r.elo, r.votes, r.tier]), [[1, b, 2400, 9, null], [2, a, 2380, 2, null]]);
    assert.equal(body.rows[0].name, sites[1].name);
    const more = await (await fetch(`${BASE}/api/leaderboard?limit=3`)).json();
    assert.deepEqual(more.rows.map((r) => r.url), [b, a, c]);
    // The old comparison views are gone: a view is ignored, there is one board.
    const old = await fetch(`${BASE}/api/leaderboard?view=people&limit=3`);
    assert.equal(old.status, 200);
    assert.deepEqual(await old.json(), more);
    const all = (await (await fetch(`${BASE}/api/leaderboard`)).json()).rows.map((r) => r.url);
    assert.ok(!all.includes(d) && !all.includes("https://not-on-the-list.example"));
  } finally {
    await db.execute({ sql: "DELETE FROM ratings WHERE url IN (?, ?, ?, ?, ?)", args: [a, b, c, d, "https://not-on-the-list.example"] });
  }
});
