// Tiers by ELO (lib/tiers.mjs, lib/tiers-rating.mjs, lib/tiers-store.mjs),
// offline: the ladder, the replay of face-offs, the starting tier, the
// cautious order, small libraries, the report card's standing
// (lib/grade-score.mjs), Play's draw, and the refresh on a throwaway database.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createClient } from "@libsql/client";
import { migrate } from "../lib/schema.mjs";
import {
  ELO_START,
  MIN_FACEOFFS,
  PUBLIC_TIERS,
  SETTLED_FACEOFFS,
  STARTING_TIER,
  S_MIN_WINS,
  S_TOP_PCT,
  TIERS,
  TIER_LADDER,
  atLeast,
  distribution,
  entryOf,
  eloOf,
  failsMustHaves,
  familyOf,
  isPublicTier,
  isRanked,
  isSettled,
  modifierOf,
  orderLibrary,
  placeNew,
  rankLibrary,
  sTierFor,
  tierAt,
  tierCounts,
  tierForRating,
  tierLabel,
  tierOf,
  tierOfValue,
  tierValue,
} from "../lib/tiers.mjs";
import { rateFaceoffs } from "../lib/tiers-rating.mjs";
import { CHECKS_WHEN_UNKNOWN, gradeKey, gradeScore, standing } from "../lib/grade-score.mjs";
import { placeGrade, rankForWrite, refreshTiers } from "../lib/tiers-store.mjs";
import { readSiteRow, readTierMeta } from "../lib/tiers-db.mjs";
import { drawCandidates } from "../lib/play/draw.mjs";
import { CHECK_POINTS, checkPoints, checkShares, libraryMedians, phoneShare, pointFixes, unpackCheck } from "../lib/check-points.mjs";
import { PROVISIONAL_VOTES, SEED_SPREAD, compareEntries, placingRating, scoreRange, seedFromScore, sharedPlaces } from "../lib/tiers.mjs";

test("points from automated checks: 100 in all, measured from saved data, the median where nothing was measured", () => {
  const max = Object.values(CHECK_POINTS).filter((v) => v > 0).reduce((a, b) => a + b, 0);
  assert.equal(max, 100);
  assert.equal("template" in CHECK_POINTS, false, "a template is not a fault (owner, 2026-11-13)");
  const full = checkShares({
    psi: { ok: true, scores: { performance: 100, accessibility: 100, seo: 100, "best-practices": 100 } },
    psiDesktop: { ok: true, scores: { performance: 100 } },
    inspect: { ok: true, https: true, customDomain: true, ogTitle: "x", ogDescription: "y", ogImageLoads: true, githubUrl: "g", hasResume: true, hasContact: true, copyrightYear: 2026 },
    grade: { checks: { original: true }, facts: { project_links: { checked: 4, ok: 4, broken: 0 } } },
    meta: { overflow390: false, consoleErrors: 0 },
    year: 2026,
  });
  const medians = libraryMedians([full]);
  const all = checkPoints(full, medians);
  assert.equal(all.total, 100);
  assert.ok(all.items.every((i) => i.measured));
  assert.deepEqual(pointFixes(all), []);
  // A known template costs nothing; one working link of the minimum two earns half of the project points.
  const template = checkShares({ grade: { checks: { original: false }, facts: { template: "Some theme", project_links: { checked: 1, ok: 1 } } } });
  const t = checkPoints(template, medians);
  assert.equal(t.items.find((i) => i.id === "template"), undefined);
  assert.equal(t.items.every((i) => i.points >= 0), true);
  const same = checkPoints(checkShares({ grade: { checks: { original: true }, facts: { project_links: { checked: 1, ok: 1 } } } }), medians);
  assert.equal(t.total, same.total, "with or without a template, the same points");
  assert.equal(t.items.find((i) => i.id === "projects").points, 7.5);
  // Nothing measured: never a zero, the library median, marked.
  const none = checkPoints(checkShares({}), libraryMedians([full, checkShares({ psi: { ok: true, scores: { performance: 0 } } })]));
  const perf = none.items.find((i) => i.id === "perfMobile");
  assert.equal(perf.measured, false);
  assert.equal(perf.points, 7.5);
  // Nobody measured it: the same neutral value for everyone (half).
  assert.equal(libraryMedians([checkShares({})]).phone, 0.5);
  assert.equal(libraryMedians([checkShares({})]).template, undefined);
  // A breakdown stored before the change: its template row is left out of the items and the total.
  const old = unpackCheck([["perfMobile", 15, 1], ["template", -15, 1]]);
  assert.deepEqual(old.items.map((i) => i.id), ["perfMobile"]);
  assert.equal(old.total, 15);
  // The fix list names the gain: "+5 if you add a share image".
  const noImage = checkPoints({ ...full, shareImage: 0 }, medians);
  assert.deepEqual(pointFixes(noImage), [{ id: "shareImage", gain: 5, text: "+5 if you add a share image" }]);
  // Stored as [item, points, measured] rows and read back the same.
  const rows = noImage.items.map((i) => [i.id, i.points, i.measured ? 1 : 0]);
  assert.equal(unpackCheck(rows).total, noImage.total);
  assert.deepEqual(pointFixes(unpackCheck(rows)), pointFixes(noImage));
});

test("the phone item: a capture that could not tell whether the page fits a phone costs nothing", () => {
  assert.equal(phoneShare({ overflow390: false, consoleErrors: 0 }), 1);
  assert.equal(phoneShare({ overflow390: true, consoleErrors: 0 }), 0.5);
  assert.equal(phoneShare({ overflow390: true, consoleErrors: 3 }), 0);
  // No phone view (meta.phoneMissing) or a width set once at load: overflow390 null, the console half alone.
  assert.equal(phoneShare({ overflow390: null, consoleErrors: 0, phoneMissing: "a bot or security check stood in for the site" }), 1);
  assert.equal(phoneShare({ overflow390: null, consoleErrors: 2 }), 0);
  assert.equal(phoneShare({ consoleErrors: 0 }), 1);
  assert.equal(phoneShare({ overflow390: false }), 1);
  assert.equal(phoneShare({}), null);
  assert.equal(phoneShare(null), null);
  // In points: the same as a site that fits, never less.
  const fits = checkShares({ meta: { overflow390: false, consoleErrors: 0 } });
  const unknown = checkShares({ meta: { overflow390: null, consoleErrors: 0, phoneMissing: "HTTP 503" } });
  const medians = libraryMedians([fits]);
  assert.equal(checkPoints(unknown, medians).total, checkPoints(fits, medians).total);
});

test("starting ranks: straight from the code score (never Gemini or the date measured), MU ± SEED_SPREAD across the library, held loosely", () => {
  assert.equal(SEED_SPREAD, 12);
  const range = scoreRange([34, 50, 72.5]);
  assert.deepEqual(range, { lo: 34, hi: 72.5 });
  assert.deepEqual(seedFromScore(72.5, range), { mu: 37, sigma: 25 / 3 });
  assert.deepEqual(seedFromScore(34, range), { mu: 13, sigma: 25 / 3 });
  assert.equal(seedFromScore((34 + 72.5) / 2, range).mu, 25);
  // In a straight line: equal steps of score are equal steps of rating, and equal scores start equal.
  const a = seedFromScore(50, range).mu - seedFromScore(40, range).mu;
  const b = seedFromScore(70, range).mu - seedFromScore(60, range).mu;
  assert.ok(Math.abs(a - b) < 1e-3);
  assert.deepEqual(seedFromScore(61, range), seedFromScore(61, range));
  // Outside the library's range (a newcomer): clamped to the ends.
  assert.equal(seedFromScore(90, range).mu, 37);
  assert.equal(seedFromScore(10, range).mu, 13);
  assert.equal(seedFromScore(60, null).mu, 25, "no range yet: the middle");
  // A seeded portfolio has its letter at once, with no votes at all: A to C by place, never S (not earned) or D (reserved).
  const lib = Array.from({ length: 200 }, (_, i) => {
    const s = seedFromScore(100 - i * 0.25, { lo: 50.25, hi: 100 });
    return { url: `s${i}`, ...s, seed: s.mu, points: 100 - i * 0.25, seeded: true };
  });
  const ranks = rankLibrary(orderLibrary(lib));
  assert.equal(ranks.get("s0").tier, "A+");
  assert.equal(ranks.get("s199").tier, "C-");
  assert.equal(ranks.get("s0").votes, 0);
  assert.equal(ranks.get("s0").settled, false, "no face-offs yet: not settled, still lettered");
  assert.equal(ranks.get("s0").provisional, false);
  assert.ok(ranks.get("s0").elo > ELO_START && ranks.get("s199").elo < ELO_START);
  // Real votes move a seed: the last one beating the best a few times climbs.
  const seeds = new Map([["low", seedFromScore(50.25, { lo: 50.25, hi: 100 })], ["high", seedFromScore(100, { lo: 50.25, hi: 100 })]]);
  const after = rateFaceoffs([faceoff("low", "high"), faceoff("low", "high"), faceoff("low", "high")], { seeds });
  assert.ok(after.get("low").mu > seeds.get("low").mu + 3);
  assert.equal(after.get("low").wins, 3);
});

test("the place comes from the code score until PROVISIONAL_VOTES people's votes, then from the rating with every vote", () => {
  assert.equal(PROVISIONAL_VOTES, 5);
  const seed = 30;
  const voted = { mu: 36, sigma: 7, seed };
  // Under five votes the rating the votes moved is kept, but the place, letter and ELO come from the starting rating.
  for (let votes = 0; votes < PROVISIONAL_VOTES; votes++) assert.equal(placingRating({ ...voted, votes }), seed - 2 * (25 / 3));
  assert.equal(eloOf({ ...voted, votes: 4 }), eloOf({ mu: seed, sigma: 25 / 3 }));
  // From the fifth on, the rating with all of them.
  assert.equal(placingRating({ ...voted, votes: 5 }), 36 - 14);
  // A site with no starting rating (not ranked from code) is placed by its rating from the first vote.
  assert.equal(placingRating({ mu: 36, sigma: 7, votes: 1, seed: null }), 22);
});

test("ties (owner, 2026-12-13): a shared place only for the same rating and the same code score; never by who was measured first", () => {
  const e = (url, mu, points, first, votes = 0) => entryOf({ url, mu, sigma: 25 / 3, points, first, seed: mu, votes, seeded: true });
  // The same rating and score: a shared place, listed by address; the date measured changes nothing.
  const tied = [e("b", 30, 70, 1), e("a", 30, 70, 2), e("c", 30, 70, 0)].sort(compareEntries);
  assert.deepEqual(tied.map((x) => x.url), ["a", "b", "c"]);
  assert.deepEqual(sharedPlaces(tied).map((p) => p.place), [1, 1, 1]);
  assert.ok(sharedPlaces(tied).every((p) => p.tied));
  // A different rating: no tie, the higher rating first, whatever the score or date.
  const apart = [e("x", 29.9, 90, 0), e("y", 30, 60, 9)].sort(compareEntries);
  assert.deepEqual(apart.map((x) => x.url), ["y", "x"]);
  assert.deepEqual(sharedPlaces(apart).map((p) => p.place), [1, 2]);
  // An equal rating but a different score: no tie, the higher score first.
  const scored = [e("p", 30, 60, 0), e("q", 30, 61, 9)].sort(compareEntries);
  assert.deepEqual(scored.map((x) => x.url), ["q", "p"]);
  assert.deepEqual(sharedPlaces(scored).map((p) => ({ place: p.place, tied: p.tied })), [{ place: 1, tied: false }, { place: 2, tied: false }]);
  // The place after a tie skips the shared ones: =1, =1, 3.
  const three = [e("a", 30, 70, 0), e("b", 30, 70, 0), e("c", 20, 50, 0)].sort(compareEntries);
  assert.deepEqual(sharedPlaces(three).map((p) => p.place), [1, 1, 3]);
  // rankLibrary: a tie shares its place, its letter (its middle place's) and its "top N%" (the whole tie's).
  const lib = [...Array.from({ length: 30 }, (_, i) => e(`t${String(i).padStart(2, "0")}`, 35, 72.5, i)), ...Array.from({ length: 70 }, (_, i) => e(`r${String(i).padStart(2, "0")}`, 34 - i * 0.1, 70 - i * 0.1, 0))];
  const ranks = rankLibrary(orderLibrary(lib));
  const tie = [...ranks.entries()].filter(([u]) => u.startsWith("t")).map(([, r]) => r);
  assert.ok(tie.every((r) => r.place === 1 && r.tier === tie[0].tier && r.top === tie[0].top));
  assert.equal(tie[0].top, 30, "the tie covers places 1 to 30: top 30%, not top 1%");
  assert.equal(tie[0].tier, "A", "its middle place, 15.5, is in A");
  assert.equal(ranks.get("r00").place, 31);
});

/** A rubric v2 grade with every AI axis at `axis` (1-5), a checks score and Gemini's letter. */
const grade = (axis, checks = 80, letter = "B", extra = {}) => ({
  is_portfolio: true,
  tier: letter,
  visual_design: { score: axis, note: "" },
  five_second_test: { score: axis, note: "" },
  storytelling: { score: axis, note: "" },
  writing: { score: axis, note: "" },
  memorability: { score: axis, note: "" },
  quality_score: axis,
  checks_score: checks,
  rubric_version: 2,
  model: "gemini-3.5-flash-lite",
  judged_at: "2026-11-12T00:00:00.000Z",
  ...extra,
});

let clock = Date.parse("2026-11-01T00:00:00Z");
/** One face-off as a comparison: `winner` beat `loser`. */
const faceoff = (winner, loser, extra = {}) => ({
  id: 0,
  created_at: new Date((clock += 1000)).toISOString(),
  rater_type: "human",
  ranking: [[winner], [loser]],
  starred: 0,
  ...extra,
});

test("the ladder: S earned, A the top 30%, B to 70%, C the rest, D reserved; B public, C and D private", () => {
  assert.deepEqual(TIERS, ["SSS", "S+", "S", "S-", "A+", "A", "A-", "B+", "B", "B-", "C+", "C", "C-", "D"]);
  assert.deepEqual(
    TIER_LADDER.map((t) => t.top ?? (t.band ? "earned" : "reserved")),
    ["earned", "earned", "earned", "earned", 10, 20, 30, 43.333, 56.667, 70, 80, 90, 100, "reserved"]
  );
  assert.equal(S_MIN_WINS, 3);
  assert.equal(S_TOP_PCT, 1);
  assert.equal(SETTLED_FACEOFFS, 10);
  assert.equal(failsMustHaves({ name: false, role: false, cta: false }), false, "the D hook is there, unused");
  assert.deepEqual(PUBLIC_TIERS, ["SSS", "S+", "S", "S-", "A+", "A", "A-", "B+", "B", "B-"]);
  assert.equal(isPublicTier("B-"), true);
  assert.equal(isPublicTier("C+"), false);
  assert.equal(isPublicTier(null), false);
  assert.equal(tierValue("SSS"), 14);
  assert.equal(tierValue("D"), 1);
  assert.equal(tierOfValue(6), "B");
  assert.deepEqual(["SSS", "S+", "A-", "B", "D"].map(familyOf), ["S", "S", "A", "B", "D"]);
  assert.deepEqual(["SSS", "S+", "A-", "B"].map(modifierOf), ["", "+", "-", ""]);
  assert.equal(atLeast("A-", "A"), true);
  assert.equal(atLeast("B+", "A"), false);
  assert.equal(tierLabel("A-"), "A−");
  assert.equal(STARTING_TIER, "B");
  assert.equal(MIN_FACEOFFS, 10);
});

test("the replay: only a person's vote counts; a practice vote and a vote of the retired AI judge move nothing", () => {
  const r = rateFaceoffs([
    faceoff("a", "b"),
    faceoff("a", "b", { rater_type: "ai" }),
    faceoff("a", "b", { rater_type: "anon" }),
    faceoff("a", "b", { ranking: "not json" }),
  ]);
  assert.equal(r.get("a").faceoffs, 1);
  assert.equal(r.get("b").faceoffs, 1);
  assert.equal(r.get("a").wins, 1);
  assert.equal(r.get("b").losses, 1);
  assert.ok(r.get("a").mu > 25 && r.get("b").mu < 25);
  // AI judge votes alone rate nobody.
  assert.equal(rateFaceoffs([faceoff("x", "y", { rater_type: "ai" }), faceoff("y", "z", { rater_type: "ai", starred: 1 })]).size, 0);
  // Mixed into people's votes, they change nothing: not a rating, not a face-off count, not a win.
  const people = [faceoff("p", "q"), faceoff("q", "p"), faceoff("q", "r", { starred: 1 })];
  const mixed = [faceoff("r", "p", { rater_type: "ai" }), ...people, faceoff("r", "q", { rater_type: "ai" }), faceoff("s", "p", { rater_type: "ai" })];
  assert.deepEqual([...rateFaceoffs(mixed)].sort(), [...rateFaceoffs(people)].sort());
  assert.equal(rateFaceoffs(mixed).has("s"), false, "a site only the AI judge voted on is not rated");
  // A Superstar vote counts twice in the rating, once as a face-off.
  const plain = rateFaceoffs([faceoff("x", "y")]).get("x");
  const starred = rateFaceoffs([faceoff("x", "y", { starred: 1 })]).get("x");
  assert.ok(starred.mu > plain.mu);
  assert.equal(starred.faceoffs, 1);
  // Replayed in time order, whatever order they come in.
  const votes = [faceoff("p", "q"), faceoff("q", "p"), faceoff("q", "r")];
  assert.deepEqual(rateFaceoffs(votes).get("q"), rateFaceoffs([...votes].reverse()).get("q"));
});

test("without a starting rank, a portfolio starts at ELO 1200 and stays B until 10 face-offs, however lucky", () => {
  assert.equal(eloOf({ mu: 25, sigma: 25 / 3 }), ELO_START);
  assert.equal(entryOf({ url: "x" }).elo, ELO_START);
  // Nine straight wins: still B, with no place.
  const votes = Array.from({ length: 9 }, (_, i) => faceoff("lucky", `o${i}`));
  const r = rateFaceoffs(votes).get("lucky");
  const lucky = entryOf({ url: "lucky", ...r });
  assert.ok(lucky.elo > ELO_START);
  assert.equal(isRanked(lucky), false);
  const order = orderLibrary([lucky, ...Array.from({ length: 200 }, (_, i) => ({ url: `s${i}`, mu: 25, sigma: 6, faceoffs: 12 }))]);
  const placed = rankLibrary(order).get("lucky");
  assert.equal(placed.tier, "B");
  assert.equal(placed.provisional, true);
  assert.equal(placed.top, null);
  // The tenth face-off: its place sets the tier.
  const ten = entryOf({ url: "lucky", ...rateFaceoffs([...votes, faceoff("lucky", "o9")]).get("lucky") });
  assert.equal(isRanked(ten), true);
  assert.notEqual(placeNew(order, ten).tier, "B");
  // AI face-offs count a quarter: 39 of them are not yet 10, 40 are.
  assert.equal(isRanked(entryOf({ url: "z", faceoffs: 39 * 0.25 })), false);
  assert.equal(isRanked(entryOf({ url: "z", faceoffs: 40 * 0.25 })), true);
  // A graded site has a starting rank, so it is ranked from day one; 10 face-offs only make it settled.
  assert.equal(isRanked(entryOf({ url: "g", seeded: true })), true);
  assert.equal(isSettled(9.75), false);
  assert.equal(isSettled(10), true);
});

test("the order is cautious: a short perfect record doesn't jump past a long strong one", () => {
  // 10-0 against fresh opponents, and 40-10.
  const short = rateFaceoffs(Array.from({ length: 10 }, (_, i) => faceoff("short", `a${i}`))).get("short");
  const longVotes = Array.from({ length: 50 }, (_, i) => (i % 5 === 4 ? faceoff(`b${i}`, "long") : faceoff("long", `b${i}`)));
  const long = rateFaceoffs(longVotes).get("long");
  assert.ok(short.mu > long.mu, "the short record looks better on the mean alone");
  const order = orderLibrary([entryOf({ url: "short", ...short }), entryOf({ url: "long", ...long })]);
  assert.equal(order[0].url, "long");
  assert.ok(order[0].elo > order[1].elo, "the ELO shown follows the order");
});

/** A library of `n` ranked portfolios with distinct ratings, best first: urls s00000 (best) on. */
const lib = (n, faceoffs = 12) => orderLibrary(Array.from({ length: n }, (_, i) => ({ url: `https://s${String(i).padStart(5, "0")}.dev`, mu: 40 - i * 0.01, sigma: 6, faceoffs })));

test("letters by place among the ranked: A the top 30%, B to 70%, C the rest, no S and no D at the start", () => {
  const order = lib(1000);
  const ranks = rankLibrary(order);
  const at = (i) => ranks.get(`https://s${String(i).padStart(5, "0")}.dev`).tier;
  assert.deepEqual([0, 99].map(at), ["A+", "A+"]);
  assert.equal(at(100), "A");
  assert.equal(at(299), "A-");
  assert.equal(at(300), "B+");
  assert.equal(at(699), "B-");
  assert.equal(at(700), "C+");
  assert.equal(at(999), "C-");
  const dist = distribution(order);
  assert.equal(dist.A + dist["A+"] + dist["A-"], 300);
  assert.equal(dist["B+"] + dist.B + dist["B-"], 400);
  assert.equal(dist["C+"] + dist.C + dist["C-"], 300);
  assert.equal(dist.SSS + dist["S+"] + dist.S + dist["S-"], 0, "S is earned, never given at the start");
  assert.equal(dist.D, 0, "D is reserved");
  assert.equal(ranks.get("https://s00000.dev").top, 1);
  assert.deepEqual(dist, tierCounts(1000), "the cutoffs' counts are the same ladder");
  // A site outside the library's ranking (not graded, under 10 face-offs) is B with no place.
  const mixed = orderLibrary([...order, ...Array.from({ length: 50 }, (_, i) => ({ url: `https://new${i}.dev`, faceoffs: i % 10 }))]);
  assert.equal(distribution(mixed).B, dist.B + 50);
  assert.equal(rankLibrary(mixed).get("https://new3.dev").provisional, true);
});

/** The library of `lib(n)`, with face-off wins for some: { index: wins }. */
const withWins = (n, wins) => orderLibrary(lib(n).map((e, i) => ({ ...e, wins: wins[i] ?? 0 })));
const name = (i) => `https://s${String(i).padStart(5, "0")}.dev`;

test("S is earned: 3 face-off wins and a place in the top 1%; SSS the first 3 of those", () => {
  // 1000 ranked: the top 1% is the first 10 places. Seven of them have 3 wins, place 0 has 2.9, place 10 has 50.
  const order = withWins(1000, { 0: 2.9, 1: 3, 2: 3, 4: 3, 5: 3, 6: 4, 8: 3, 9: 3.25, 10: 50 });
  const ranks = rankLibrary(order);
  const at = (i) => ranks.get(name(i)).tier;
  assert.deepEqual([1, 2, 4].map(at), ["SSS", "SSS", "SSS"]);
  assert.deepEqual([5, 6, 8, 9].map(at), ["S+", "S+", "S", "S-"]);
  assert.equal(at(0), "A+", "first place with 2.9 wins has not earned S");
  assert.equal(at(3), "A+", "no wins: the share tier");
  assert.equal(at(10), "A+", "50 wins outside the top 1%: no S");
  // An AI win counts a quarter: 11 AI wins are 2.75, 12 are 3.
  assert.equal(rankLibrary(withWins(1000, { 0: 11 * 0.25 })).get(name(0)).tier, "A+");
  assert.equal(rankLibrary(withWins(1000, { 0: 12 * 0.25 })).get(name(0)).tier, "SSS");
  // Under 100 ranked there is no S band at all.
  assert.equal(rankLibrary(withWins(99, { 0: 10 })).get(name(0)).tier, "A+");
  assert.equal(rankLibrary(withWins(100, { 0: 10 })).get(name(0)).tier, "SSS");
});

test("S can be lost: falling out of the top 1% takes it away, and the daily S band says the same", () => {
  const before = withWins(1000, { 0: 5, 1: 5, 2: 5, 3: 5 });
  assert.equal(rankLibrary(before).get(name(3)).tier, "S+");
  // Place 3 loses face-offs and drops to place 20: its letter is its share tier again.
  const dropped = orderLibrary(before.map((e, i) => (i === 3 ? entryOf({ ...e, mu: 40 - 20.5 * 0.01 }) : e)));
  const after = rankLibrary(dropped);
  assert.equal(after.get(name(3)).tier, "A+");
  assert.equal(after.get(name(3)).place, 21);
  assert.deepEqual([0, 1, 2].map((i) => after.get(name(i)).tier), ["SSS", "SSS", "SSS"]);
  // From cutoffs (what the daily run stores): the top 1% cut and the last of each S tier.
  const ranked = [...rankLibrary(before).values()];
  const e = (i) => before[i];
  const sBand = { cut: { min: e(9).rating, points: e(9).points, url: e(9).url }, tiers: [{ tier: "SSS", min: e(2).rating, points: e(2).points, url: e(2).url }, { tier: "S+", min: e(3).rating, points: e(3).points, url: e(3).url }] };
  assert.equal(sTierFor(e(0).rating, 5, e(0).points, sBand), "SSS");
  assert.equal(sTierFor(e(3).rating, 5, e(3).points, sBand), "S+");
  assert.equal(sTierFor(e(3).rating, 2, e(3).points, sBand), null, "not enough wins");
  assert.equal(sTierFor(e(20).rating, 5, e(20).points, sBand), null, "outside the top 1%");
  assert.equal(ranked.length, 1000);
});

test("equal ratings: the higher code score first; the same rating and score share a place and a letter, whatever the date added", () => {
  const tied = orderLibrary(Array.from({ length: 10 }, (_, i) => ({ url: `t${i}`, mu: 30, sigma: 6, faceoffs: 10, points: 70, first: 1000 - i })));
  assert.deepEqual(tied.map((e) => e.url), ["t0", "t1", "t2", "t3", "t4", "t5", "t6", "t7", "t8", "t9"], "listed by address, never by date");
  const ranks = rankLibrary(tied);
  assert.ok(tied.every((e) => ranks.get(e.url).place === 1 && ranks.get(e.url).tier === ranks.get("t0").tier));
  // The same rating, a different score: the higher score first, no tie.
  const scored = orderLibrary([{ url: "a", mu: 30, sigma: 6, faceoffs: 10, points: 60 }, { url: "b", mu: 30, sigma: 6, faceoffs: 10, points: 61 }]);
  assert.deepEqual(scored.map((e) => e.url), ["b", "a"]);
  assert.deepEqual(scored.map((e) => rankLibrary(scored).get(e.url).place), [1, 2]);
  // Against a cutoff held by a site with the same rating: a score at least as high reaches it, a lower one does not.
  const cut = [{ tier: "A-", min: 5, points: 70, url: "m" }, { tier: "B", min: null }];
  assert.equal(tierForRating(5, cut, 71), "A-");
  assert.equal(tierForRating(5, cut, 70), "A-", "tied with the cutoff's site: the same letter");
  assert.equal(tierForRating(5, cut, 69.9), "B");
  assert.equal(tierForRating(5.01, cut, 0), "A-");
  // A cutoff that leaves the tie for the next band (its middle lies past the band): only a site strictly ahead reaches it.
  const none = [{ tier: "A-", min: 5, points: 70, url: "m", none: true }, { tier: "B", min: null }];
  assert.equal(tierForRating(5, none, 70), "B");
  assert.equal(tierForRating(5, none, 70.1), "A-");
  // Cutoffs saved before this rule (no points): any equal rating reaches them.
  assert.equal(tierForRating(5, [{ tier: "A-", min: 5, first: 100, url: "m" }, { tier: "B", min: null }], 0), "A-");
});

test("small libraries hand out only the tiers they have room for", () => {
  assert.deepEqual(Object.entries(distribution(lib(3))).filter(([, n]) => n), [["B+", 1], ["B", 1], ["B-", 1]]);
  const twenty = distribution(lib(20));
  assert.equal(twenty.SSS + twenty["S+"] + twenty.S + twenty["S-"], 0, "the S band needs 100 ranked");
  assert.equal(twenty["A+"], 2);
  assert.equal(twenty["C-"], 2);
  assert.equal(twenty.D, 0);
  assert.equal(rankLibrary(lib(100)).get("https://s00000.dev").tier, "A+", "no wins, no S");
  assert.equal(tierAt(1, 1), "B");
});

test("the grade's key is the code checks alone: Gemini's letter and dropped scores never count (rubric v3)", () => {
  assert.equal(gradeScore(grade(5, 100)), 100);
  assert.equal(gradeScore(grade(1, 0)), 0);
  assert.equal(gradeScore(grade(1, 72)), gradeScore(grade(5, 72)), "the old axis scores count for nothing");
  const v1 = { tier: "A", is_portfolio: true, visual_design: 5, five_second_test: 5, storytelling: 5, writing: 5, memorability: 5 };
  assert.equal(gradeScore(v1), CHECKS_WHEN_UNKNOWN);
  assert.equal(gradeScore({ rubric_version: 3, is_portfolio: true, checks_score: 64 }), 64);
  assert.equal(gradeScore(grade(5, 100, "S", { is_portfolio: false })), null);
  assert.equal(gradeKey(grade(4, 80, "S")), gradeKey(grade(4, 80, "D")), "the letter is no tie-break");
  assert.deepEqual(standing([10, 20, 30], 25), { rank: 2, total: 4, topPct: 38, ahead: 50 });
  assert.equal(standing([10], null), null);
});

test("tierOf reads the stored rank, never Gemini's letter", () => {
  assert.equal(tierOf(grade(5, 100, "S")), null);
  assert.equal(tierOf(grade(5, 100, "S", { rank: { tier: "A-", elo: 1400 } })), "A-");
  assert.equal(tierOf(grade(5, 100, "S", { is_portfolio: false, rank: { tier: "S+" } })), null);
});

test("a visitor's grade gets a starting rank from its own points; a listed site keeps its own rank", () => {
  const visitor = placeGrade(grade(5, 100, "S"), { meta: null, row: null });
  assert.equal(visitor.seeded, true);
  assert.equal(visitor.provisional, false);
  assert.ok(visitor.points > 0);
  // A listed site keeps the tier its own rating earns against the daily cutoffs.
  const meta = { n: 200, cutoffs: [{ tier: "SSS", min: 20 }, { tier: "A", min: 10 }, { tier: "D", min: null }], hist: [], perPoint: 4 };
  const row = { url: "https://s00000.dev", mu: 40, sigma: 5, faceoffs: 12, votes: 12, member: 1, seeded: 1, points: 80, gkey: null, first: null, tier: null, fresh: false };
  assert.equal(placeGrade(grade(2, 40, "D"), { meta, row }).tier, "SSS");
  assert.equal(placeGrade(grade(5, 100, "S", { is_portfolio: false }), { meta, row }), null);
});

test("Play draws mostly from portfolios that still need face-offs", () => {
  const pool = Array.from({ length: 100 }, (_, i) => ({ url: `u${i}` }));
  const settled = new Set(pool.slice(0, 90).map((p) => p.url));
  let seed = 7;
  const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  let needy = 0;
  let total = 0;
  for (let k = 0; k < 200; k++) {
    const c = drawCandidates(pool, settled, { random });
    assert.equal(new Set(c.map((p) => p.url)).size, 8);
    needy += c.filter((p) => !settled.has(p.url)).length;
    total += c.length;
  }
  // 10% of the pool, but most of the candidates.
  assert.ok(needy / total > 0.6, `${needy}/${total}`);
  // Nobody needs face-offs: the whole pool.
  assert.equal(drawCandidates(pool, new Set(pool.map((p) => p.url)), { random }).length, 8);
  assert.equal(drawCandidates(pool.slice(0, 3), new Set(), { random }).length, 3);
});

async function db() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tiers-"));
  const client = createClient({ url: `file:${path.join(dir, "db.sqlite")}` });
  await migrate(client);
  return client;
}

test("refreshTiers replays the votes, writes each grade's rank only when it changed, and places old reports", async () => {
  const client = await db();
  const url = (i) => `https://site${i}.example/`;
  await client.batch(
    Array.from({ length: 120 }, (_, i) => ({ sql: "INSERT INTO portfolios (url, status, ai_rubric) VALUES (?, 'live', ?)", args: [url(i), JSON.stringify(grade(1 + (i % 5), 80, "B"))] })),
    "write"
  );
  await client.execute({ sql: "INSERT INTO portfolios (url, status, ai_rubric) VALUES ('https://notone.example/', 'live', ?)", args: [JSON.stringify(grade(5, 100, "S", { is_portfolio: false, rank: { tier: "SSS" } }))] });
  await client.execute({ sql: "INSERT INTO portfolios (url, status, ai_rubric) VALUES ('https://broken.example/', 'live', ?)", args: [JSON.stringify({ error: "no_usable_captures" })] });
  // Sites 0-29 play 12 face-offs each (each against its 6 neighbours on either side, round the circle) in
  // people's votes: the lower number wins, so site 0 goes 12-0.
  const votes = [];
  for (let i = 0; i < 30; i++) for (let k = 1; k <= 6; k++) {
    const j = (i + k) % 30;
    votes.push([url(Math.min(i, j)), url(Math.max(i, j)), "human", `r${i}-${k}`]);
  }
  // Site 40 wins 20 votes of the retired AI judge: none of them counts.
  for (let k = 0; k < 20; k++) votes.push([url(40), url(50 + (k % 10)), "ai", "judge"]);
  // Practice votes never count.
  for (let k = 0; k < 12; k++) votes.push([url(60), url(61), "anon", `anon:${k}`]);
  await client.batch(
    votes.map(([w, l, type, rater], i) => ({
      sql: "INSERT INTO votes (winner, loser, pair_key, rater_type, rater_id, created_at) VALUES (?, ?, ?, ?, ?, datetime('2026-11-01', ?))",
      args: [w, l, `${w}\n${l}\n${i}`, type, rater, `+${i} seconds`],
    })),
    "write"
  );
  await client.execute({
    sql: "INSERT INTO grade_jobs (id, url, site_key, status, result, report, created_at, updated_at) VALUES ('job1', 'https://x.example/', 'x.example', 'done', ?, ?, '2026-11-01', '2026-11-01')",
    args: [JSON.stringify(grade(5, 100, "S")), JSON.stringify({ rank: { tier: "SSS", score: 100, top: 1, v: 4 }, percentile: { rank: 1, total: 10, topPct: 5, ahead: 90, level: 30 } })],
  });

  // Saved check data for two sites: site 5 passes everything, site 6 is slow, has no share card and no links.
  const cache = (k, v) => ({ sql: "INSERT INTO cache (k, v, at) VALUES (?, ?, 0)", args: [k, JSON.stringify(v)] });
  const psi = (p) => ({ ok: true, scores: { performance: p, accessibility: p, "best-practices": p, seo: p } });
  const inspect = (good) => ({
    ok: true,
    https: true,
    customDomain: good,
    title: good ? "Site" : null,
    description: good ? "About" : null,
    ogImageLoads: good,
    githubUrl: good ? "https://github.com/x" : null,
    hasGithubLink: good,
    hasResume: good,
    hasContact: good,
    linkedinUrl: null,
    copyrightYear: good ? 2026 : 2019,
  });
  await client.batch([cache(`psi:${url(5)}`, psi(100)), cache(`psi-desktop:${url(5)}`, psi(100)), cache(`inspect:${url(5)}`, inspect(true))], "write");
  await client.batch([cache(`psi:${url(6)}`, psi(20)), cache(`psi-desktop:${url(6)}`, psi(20)), cache(`inspect:${url(6)}`, inspect(false))], "write");

  const first = await refreshTiers(client, { now: Date.parse("2026-11-12T00:00:00Z") });
  assert.equal(first.library, 120);
  assert.equal(first.ranked, 120, "every graded portfolio has a starting rank from automated checks");
  assert.equal(first.cleared, 1);
  assert.equal(first.jobs, 1);
  assert.equal(Object.values(first.distribution).reduce((a, b) => a + b, 0), 120);
  // 120 ranked: the top 1% is one place. Site 0 went 12-0 in people's votes, so it holds it and earned S.
  assert.equal(first.distribution.SSS, 1);
  assert.equal(first.distribution["S+"] + first.distribution.S + first.distribution["S-"], 0);
  const family = (f) => Object.entries(first.distribution).filter(([t]) => t[0] === f && (f !== "S" || t !== "SSS")).reduce((a, [, n]) => a + n, 0);
  // The 90 sites with no votes and the same code score (nothing measured: the library's medians) are one tie:
  // one place and one letter, their middle place's (owner, 2026-12-13), so the 30/40/30 shares bend around it.
  assert.equal(family("B"), 90, "the tie shares B, the letter of its middle place");
  assert.equal(family("A") + 1 + family("C"), 30, "the 30 voted sites take the letters above and below it");
  assert.ok(family("A") > 0 && family("C") > 0, "letters appear at once, from A to C");
  assert.equal(first.distribution.D, 0, "D is reserved");
  const read = async (u) => JSON.parse(String((await client.execute({ sql: "SELECT ai_rubric FROM portfolios WHERE url = ?", args: [u] })).rows[0].ai_rubric));
  // Points: measured items for site 5 and 6, the library median for everything nobody measured.
  const best = await read(url(5));
  const poor = await read(url(6));
  assert.equal(best.rank.seeded, true);
  assert.ok(best.rank.points > poor.rank.points, `${best.rank.points} > ${poor.rank.points}`);
  assert.equal(best.rank.check.length, 13);
  assert.deepEqual(best.rank.check.find((r) => r[0] === "perfMobile"), ["perfMobile", 15, 1]);
  assert.deepEqual(poor.rank.check.find((r) => r[0] === "shareImage"), ["shareImage", 0, 1]);
  // Not measured for site 7: the median of the two measured (15 and 3), marked.
  assert.deepEqual((await read(url(7))).rank.check.find((r) => r[0] === "perfMobile"), ["perfMobile", 9, 0]);
  assert.ok(best.rank.elo > poor.rank.elo);
  // Real votes refine it; none are invented.
  const top = await read(url(0));
  assert.equal(top.rank.faceoffs, 12);
  assert.equal(top.rank.votes, 12);
  assert.equal(top.rank.provisional, false);
  assert.ok(top.rank.elo > ELO_START);
  // Gemini's own letter stays as it was.
  assert.equal(top.tier, "B");
  const ai = await read(url(40));
  assert.equal(ai.rank.faceoffs, 0, "an AI judge vote is no face-off");
  assert.equal(ai.rank.votes, 0, "an AI judge vote is not counted");
  assert.equal((await read(url(50))).rank.votes, 0, "nor for the site it voted against");
  assert.equal((await read(url(60))).rank.votes, 0, "practice votes never count");
  assert.equal((await read("https://notone.example/")).rank, undefined);
  assert.equal((await read("https://broken.example/")).rank, undefined);
  // A visitor's report: a starting rank from the points its grade can show; the grade's own standing stays.
  const job = JSON.parse(String((await client.execute("SELECT report FROM grade_jobs WHERE id = 'job1'")).rows[0].report));
  assert.equal(job.rank.seeded, true);
  assert.equal(job.rank.provisional, false);
  assert.equal(job.percentile.topPct, 5);

  // Nothing changed: nothing written.
  const second = await refreshTiers(client, { now: Date.parse("2026-11-12T01:00:00Z") });
  assert.equal(second.updated, 0);
  assert.equal(second.cleared, 0);
  assert.equal(second.jobs, 0);

  // The cached library places a new grade at once: its points among the members', or a member's own rank.
  const now = Date.parse("2026-11-12T01:30:00Z");
  assert.equal((await readTierMeta(client)).n, 120);
  const fresh = await rankForWrite(client, grade(5, 100, "S"), { url: "https://brand-new.example/", now });
  assert.equal(fresh.rank.seeded, true);
  assert.equal(fresh.rank.check.length, 13);
  const regraded = await rankForWrite(client, grade(1, 0, "D"), { url: url(0), now });
  assert.equal(regraded.rank.tier, top.rank.tier, "a new grade doesn't change a member's tier until the refresh");
  const not = await rankForWrite(client, grade(5, 100, "S", { is_portfolio: false, rank: { tier: "S" } }));
  assert.equal(not.rank, undefined);
  const meta = await readTierMeta(client);
  assert.ok(meta.medians && typeof meta.medians.perfMobile === "number");
  // The new grade's site joined the library as a member with its starting rank.
  const joined = await readSiteRow(client, "https://brand-new.example/");
  assert.equal(joined.member, 1);
  assert.equal(joined.seeded, 1);
});

test("settling: face-offs short, and how many people's votes that takes", async () => {
  const { settlingPlan, daysAt } = await import("../lib/tiers-settling.mjs");
  // Four members: one settled, one with 2.5, two with none: 7.5 + 10 + 10 short.
  const p = settlingPlan([12, 2.5, 0, 0]);
  assert.deepEqual(p, { members: 4, settled: 1, missing: 27.5, pairs: 6, people: 14 });
  assert.equal(daysAt(p.people, 5), 3);
  assert.equal(daysAt(0, 5), 0);
  assert.equal(settlingPlan([10, 10]).people, 0);
});
