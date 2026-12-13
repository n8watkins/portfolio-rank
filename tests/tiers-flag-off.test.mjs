// Tiers by ELO are shown only with RANKING_V2 (owner decision D2). With the
// flag off (production, and this local production build: scripts/test-e2e.sh
// never sets it) every page renders as before: the plain ELO and the ELO
// board, even when the tier data is there in the background (a profile shows
// only the stored letter beside its code score). The
// site below gets a top tier-by-ELO row and stored rank, which a page would
// show if it ignored the flag.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@libsql/client";
import feed from "../data/feed.json" with { type: "json" };
import { ensureTierSchema, writeTierMeta } from "../lib/tiers-db.mjs";
import { cautious } from "../lib/tiers.mjs";

const BASE = process.env.E2E_BASE_URL;
const DB_URL = process.env.E2E_DB_URL;
const SITE = feed[205].url;

const get = async (path) => {
  const res = await fetch(BASE + path, { redirect: "manual" });
  // React separates neighbouring text with <!-- --> markers; the text a visitor reads has none.
  return { status: res.status, html: (await res.text()).replaceAll("<!-- -->", "") };
};

/** What only tiers by ELO would show; none of it may appear with the flag off. */
const TIER_MARKERS = [
  "Starting rank",
  "Report card: how to improve",
  "real vote",
  "Automated checks",
  "Quickest points",
  "Your tier comes from your place",
  "Points from automated checks",
  "By code checks and votes",
  "From code checks to a tier",
  "Tier S plus",
  "Tier SSS",
];

test("with RANKING_V2 off, no page shows tiers by ELO, though the tier data is there", { skip: !BASE || !DB_URL }, async () => {
  const db = createClient({ url: DB_URL });
  await ensureTierSchema(db);
  const rank = { tier: "SSS", elo: 1700, faceoffs: 0, votes: 0, top: 1, place: 1, of: 100, provisional: false, seeded: true, points: 95, check: [["perfMobile", 15, 1]] };
  const grade = { tier: "B", is_portfolio: true, visual_design: { score: 4, note: "n" }, five_second_test: { score: 4, note: "n" }, storytelling: { score: 3, note: "n" }, writing: { score: 4, note: "n" }, memorability: { score: 3, note: "n" }, rank };
  await db.execute({
    sql: "INSERT INTO portfolios (url, status, ai_rubric) VALUES (?, 'live', ?) ON CONFLICT(url) DO UPDATE SET ai_rubric = excluded.ai_rubric",
    args: [SITE, JSON.stringify(grade)],
  });
  const r = { mu: 40, sigma: 3 };
  await db.execute({
    sql: "INSERT OR REPLACE INTO tier_ratings (url, mu, sigma, rating, bucket, member, seeded, points, tier) VALUES (?, ?, ?, ?, 0, 1, 1, 95, 'SSS')",
    args: [SITE, r.mu, r.sigma, cautious(r)],
  });
  await writeTierMeta(db, { n: 1, cutoffs: [{ tier: "SSS", min: null }], hist: [[0, 1]], perPoint: 4, at: new Date().toISOString() });

  // The profile: the plain ELO, no Gemini report card (owner, 2026-11-23) and never its letter B, no tier card.
  const profile = await get(`/p/${encodeURIComponent(SITE)}`);
  assert.equal(profile.status, 200);
  // The profile (components/profile-next): the plain ELO and its votes in the tier block, never a tier by ELO there.
  assert.match(profile.html, />ELO<[\s\S]*?<b>[\d,]+<\/b><span>votes? so far<\/span>/);
  assert.ok(!profile.html.includes("Not placed in a tier") && !profile.html.includes("Not ranked yet"));
  assert.doesNotMatch(profile.html, /Gemini report card|AI design review/);
  assert.doesNotMatch(profile.html, /aria-label="Tier B"/);
  // The one letter a profile shows with the flag off is the stored tier beside its code score (owner, 2026-11-26;
  // lib/profile-next/code-tier.mjs), so its badge is not one of the markers here.
  for (const m of TIER_MARKERS.filter((x) => !x.startsWith("Tier S"))) assert.ok(!profile.html.includes(m), `profile shows "${m}"`);
  assert.ok((profile.html.match(/aria-label="Tier /g) ?? []).length <= 1, "at most the one stored letter, beside the code score");

  // The leaderboard: the ELO board (or its empty state), not the ranked board; no view pages.
  const top = await get("/top");
  assert.equal(top.status, 200);
  assert.ok(/Ranked by ELO from head-to-head face-off votes|No portfolios on this board yet/.test(top.html));
  for (const m of TIER_MARKERS) assert.ok(!top.html.includes(m), `/top shows "${m}"`);
  assert.equal((await get("/top/ai")).status, 404);

  // A grade report for the same site: Gemini's letter (B) on the page and in the API, not the tier by ELO (SSS).
  const id = "flagOffTierReport00001";
  const report = { facts: [], judgments: [], strengths: [], fixes: [], percentile: null, similar: [], better: [] };
  await db.execute({
    sql: `INSERT OR REPLACE INTO grade_jobs (id, url, site_key, status, result, report, created_at, updated_at, done_at)
          VALUES (?, ?, ?, 'done', ?, ?, '2026-11-13T00:00:00Z', '2026-11-13T00:00:00Z', '2026-11-13T00:00:00Z')`,
    args: [id, SITE, new URL(SITE).hostname.replace(/^www\./, ""), JSON.stringify(grade), JSON.stringify(report)],
  });
  const api = await (await fetch(`${BASE}/api/grade/${id}`)).json();
  assert.equal(api.report.tier, "B");
  assert.equal(api.report.eloTiers, undefined);
  const page = await get(`/grade/${id}`);
  assert.equal(page.status, 200);
  assert.match(page.html, /aria-label="Tier B"/);
  for (const m of TIER_MARKERS) assert.ok(!page.html.includes(m), `the report shows "${m}"`);

  // Home, and How grading works: as before.
  for (const path of ["/", "/grading"]) {
    const page = await get(path);
    assert.equal(page.status, 200);
    for (const m of TIER_MARKERS) assert.ok(!page.html.includes(m), `${path} shows "${m}"`);
  }
});
