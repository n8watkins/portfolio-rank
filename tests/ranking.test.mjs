// The rating engine (lib/ranking), offline: no network, no Gemini, no database.
// What is left of it after the AI comparison job and its boards were retired
// (2026-12-13): the scale, one result applied to two ratings, a grade as a
// number, the seeded random numbers and the board's medals.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MU, SEED_SIGMA, SEED_SIGMA_OLD_GRADE, SIGMA_UNSURE, TIER_MU, rankingConfig } from "../lib/ranking/config.mjs";
import { rateRanking, seedFromGrade, validRanking } from "../lib/ranking/engine.mjs";
import { parseRanking, toIso } from "../lib/ranking/vote-log.mjs";
import { createRng, weightedIndex } from "../lib/ranking/prng.mjs";
import { medalFor, shownPlaces } from "../lib/ranking/places.mjs";

const v2 = (tier, quality_score = null) => ({ tier, quality_score, rubric_version: 2, model: "gemini-3.5-flash-lite", is_portfolio: true });
test("seeds: the tier sets the mean, the quality score nudges it within the tier, the grade's age sets sigma", () => {
  for (const [tier, mu] of Object.entries(TIER_MU)) assert.equal(seedFromGrade(v2(tier)).mu, mu);
  assert.equal(seedFromGrade(v2("S")).sigma, SEED_SIGMA);
  // A v1 grade or one by the backup model is trusted a little less.
  assert.equal(seedFromGrade({ ...v2("S"), rubric_version: 1 }).sigma, SEED_SIGMA_OLD_GRADE);
  assert.equal(seedFromGrade({ ...v2("S"), model: "gemini-3.1-flash-lite" }).sigma, SEED_SIGMA_OLD_GRADE);
  // Above the tier's usual quality nudges up, below nudges down, never more than 1.5.
  assert.ok(seedFromGrade(v2("B", 4)).mu > TIER_MU.B);
  assert.ok(seedFromGrade(v2("B", 3)).mu < TIER_MU.B);
  assert.equal(seedFromGrade(v2("B", 5)).mu, TIER_MU.B + 1.5);
  assert.equal(seedFromGrade(v2("D", 1)).mu, TIER_MU.D - 1.1);
  // The best A never reaches the worst S: tiers never overlap.
  assert.ok(seedFromGrade(v2("A", 5)).mu < seedFromGrade(v2("S", 1)).mu);
  // A v1 grade's axes give the quality when quality_score is missing.
  assert.equal(seedFromGrade({ tier: "A", visual_design: { score: 5 }, five_second_test: { score: 5 } }).quality, 5);
  // No grade, a bad tier or an error sentinel: neutral and unsure.
  for (const g of [null, {}, { tier: "Z" }, { error: "x" }]) assert.deepEqual([seedFromGrade(g).mu, seedFromGrade(g).sigma], [MU, SIGMA_UNSURE]);
});

test("rateRanking: the winner rises, weights scale the move, ties stay level, bad rankings are refused", () => {
  const start = { mu: 25, sigma: 6 };
  const get = () => start;
  const full = new Map(rateRanking(get, [["a"], ["b"]], 1));
  assert.ok(full.get("a").mu > 25 && full.get("b").mu < 25);
  assert.ok(full.get("a").sigma < 6);
  const half = new Map(rateRanking(get, [["a"], ["b"]], 0.5));
  assert.ok(Math.abs(half.get("a").mu - 25 - (full.get("a").mu - 25) / 2) < 1e-9, "half weight moves half as far");
  assert.ok(half.get("a").sigma > full.get("a").sigma, "and shrinks sigma less");
  const twice = new Map(rateRanking(get, [["a"], ["b"]], 2));
  assert.ok(twice.get("a").mu > full.get("a").mu);
  const tie = new Map(rateRanking(get, [["a", "b"]], 1));
  assert.equal(tie.get("a").mu, 25);
  assert.equal(tie.get("b").mu, 25);
  // A ranked group of five: the order holds.
  const group = new Map(rateRanking(get, [["a"], ["b"], ["c"], ["d"], ["e"]], 1));
  const mus = ["a", "b", "c", "d", "e"].map((u) => group.get(u).mu);
  assert.deepEqual([...mus].sort((x, y) => y - x), mus);
  for (const bad of [null, [], [["a"]], [["a"], ["a"]], [["a"], []], "x"]) {
    assert.equal(validRanking(bad), false);
    assert.equal(rateRanking(get, bad, 1), null);
  }
  assert.equal(rateRanking(get, [["a"], ["b"]], 0), null);
});

test("an upset moves an unsure site more than a settled one", () => {
  const ratings = { u: { mu: 25, sigma: 8 }, s: { mu: 25, sigma: 2 } };
  const unsure = new Map(rateRanking((x) => (x === "u" ? ratings.u : { mu: 25, sigma: 4 }), [["u"], ["o"]], 1));
  const settled = new Map(rateRanking((x) => (x === "s" ? ratings.s : { mu: 25, sigma: 4 }), [["s"], ["o"]], 1));
  assert.ok(unsure.get("u").mu - 25 > 4 * (settled.get("s").mu - 25));
});

test("prng: seeded, uniform-ish, weighted picks follow weights", () => {
  const r1 = createRng("s");
  const r2 = createRng("s");
  for (let i = 0; i < 5; i++) assert.equal(r1(), r2());
  const rng = createRng("w");
  const hits = [0, 0, 0];
  for (let i = 0; i < 9000; i++) hits[weightedIndex(rng, [1, 2, 6])]++;
  assert.ok(hits[2] > hits[1] && hits[1] > hits[0]);
  assert.equal(weightedIndex(rng, [0, 0]), -1);
});

test("config: tiers are shown only when RANKING_V2 is true, and nothing else is read", () => {
  assert.deepEqual(rankingConfig({}), { enabled: false });
  assert.deepEqual(rankingConfig({ RANKING_V2: "TRUE" }), { enabled: true });
  // The retired AI comparison switch and its settings turn nothing on.
  assert.deepEqual(rankingConfig({ RANKING_AI_COMPARE: "true", RANKING_BUDGET: '{"batched": 40}', RANKING_AI_WEIGHT: "0.3" }), { enabled: false });
});

test("vote log helpers: SQLite and ISO times read the same, and a ranking is two or more distinct sites", () => {
  assert.equal(toIso("2026-11-10 13:00:00"), "2026-11-10T13:00:00.000Z");
  assert.equal(toIso("2026-11-10T13:00:00Z"), "2026-11-10T13:00:00.000Z");
  assert.deepEqual(parseRanking('[["a"],["b"]]'), [["a"], ["b"]]);
  assert.equal(parseRanking('[["a"],["a"]]'), null);
  assert.equal(parseRanking("not json"), null);
  assert.equal(parseRanking(null), null);
});

test("places: tied rows share the shown rank, but each view has exactly one gold, silver and bronze", () => {
  // A run of ties at the very top and another across places 3 to 6, the way
  // the AI and People boards look when many sites share a score.
  const rows = [
    { rank: 1, mu: 30, tiedWithNext: true },
    { rank: 2, mu: 30, tiedWithNext: true },
    { rank: 3, mu: 30, tiedWithNext: false },
    { rank: 4, mu: 28, tiedWithNext: true },
    { rank: 5, mu: 28, tiedWithNext: true },
    { rank: 6, mu: 28, tiedWithNext: false },
    { rank: 7, mu: 27, tiedWithNext: false },
  ];
  const shown = shownPlaces(rows);
  assert.deepEqual(
    shown.map((s) => [s.rank, s.tied]),
    [[1, true], [1, true], [1, true], [4, true], [4, true], [4, true], [7, false]]
  );
  const medals = shown.map((s) => medalFor(s.place));
  assert.deepEqual(medals, ["gold", "silver", "bronze", null, null, null, null]);
  for (const m of ["gold", "silver", "bronze"]) assert.equal(medals.filter((x) => x === m).length, 1);
  // Tied by the flag but not by the score as shown: not shared.
  assert.deepEqual(shownPlaces([{ rank: 1, mu: 30.04, tiedWithNext: true }, { rank: 2, mu: 29.8, tiedWithNext: false }]).map((s) => s.rank), [1, 2]);
});
