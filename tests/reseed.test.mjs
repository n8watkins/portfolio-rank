// A fixed site climbs (lib/ranking/reseed.mjs), switched off: a new
// measurement changes the start of a site's rating and nothing else. Every
// vote stays, a site fixed later stands where it would have stood from the
// start, a first result corrects a guess at once, noise moves nobody, a drop
// waits for a second measurement and a big jump for a look. In whatever order
// it all happens: reseed-exact.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { RESEED_EVERY_MS, RESEED_HOLD_ABOVE, RESEED_MIN_CHANGE, SIGMA_UNSURE } from "../lib/ranking/config.mjs";
import { basisRows, findBasis, packBasis, parseBasis, rowsTotal } from "../lib/ranking/basis.mjs";
import { reseedDecision, reseedPlan, reseedRows } from "../lib/ranking/reseed.mjs";
import { CHECK_ITEMS, checkPoints, checkShares } from "../lib/check-points.mjs";
import { rateFaceoffs } from "../lib/tiers-rating.mjs";
import { rowOf } from "../lib/tiers-db.mjs";
import { PROVISIONAL_VOTES, entryOf, orderLibrary, placingRating, rankLibrary, seedFromScore } from "../lib/tiers.mjs";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-12-30T09:00:00Z");
const range = { lo: 40, hi: 97 };
const url = (i) => `https://s${String(i).padStart(3, "0")}.dev/`;
const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} is not ${b}`);

/** The same numbers every run. */
function random(seed) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** `n` sites with scores spread over the range, and `votes` votes between them; url(0) takes part in the first `own`. */
function library({ n = 60, own = 0, votes = 0, winShare = 0.5, seed = 7 } = {}) {
  const rnd = random(seed);
  const points = new Map(Array.from({ length: n }, (_, i) => [url(i), i === 0 ? 65 : Math.round((45 + 50 * rnd()) * 10) / 10]));
  const faceoffs = Array.from({ length: own + votes }, (_, k) => {
    const a = k < own ? 0 : 1 + Math.floor(rnd() * (n - 1));
    let b = 1 + Math.floor(rnd() * (n - 1));
    if (b === a) b = b === n - 1 ? 1 : b + 1;
    const wins = rnd() < winShare;
    return { id: k + 1, created_at: new Date(NOW - (own + votes - k) * 60000).toISOString(), rater_type: "human", ranking: wins ? [[url(a)], [url(b)]] : [[url(b)], [url(a)]], starred: k % 9 === 0 ? 1 : 0 };
  });
  return { points, faceoffs, rows: rowsFor(points, faceoffs) };
}

/** tier_ratings as a full rebuild writes it from these scores and votes. */
function rowsFor(points, faceoffs) {
  const seeds = new Map([...points].map(([u, p]) => [u, seedFromScore(p, range)]));
  const rated = rateFaceoffs(faceoffs, { seeds });
  return new Map([...rated].map(([u, r]) => [u, rowOf({ url: u, mu: r.mu, sigma: r.sigma, faceoffs: r.faceoffs, votes: r.wins + r.losses, wins: r.won, member: 1, seeded: 1, points: points.get(u), seed: seeds.get(u).mu })]));
}
const placeOf = (rows, u) => rankLibrary(orderLibrary([...rows.values()].map((r) => entryOf({ ...r, seeded: true })))).get(u).place;

test("a site without votes climbs to exactly where its new score belongs", () => {
  const { rows, faceoffs, points } = library({ votes: 40 });
  const after = new Map([...rows, ...reseedRows({ rows, faceoffs, scores: new Map([[url(0), 85]]), range })]);
  assert.deepEqual(after.get(url(0)), { ...rows.get(url(0)), points: 85, seed: seedFromScore(85, range).mu, mu: seedFromScore(85, range).mu, sigma: SIGMA_UNSURE });
  assert.ok(placeOf(after, url(0)) < placeOf(rows, url(0)));
  assert.equal(placeOf(after, url(0)), placeOf(rowsFor(new Map([...points, [url(0), 85]]), faceoffs), url(0)));
});

test("votes are kept: a site fixed later stands exactly where it would have from the start", () => {
  for (const own of [1, 4, 5, 12, 60]) {
    const { rows, faceoffs, points } = library({ own, votes: own * 2 });
    const next = reseedRows({ rows, faceoffs, scores: new Map([[url(0), 80]]), range }).get(url(0));
    const truth = rowsFor(new Map([...points, [url(0), 80]]), faceoffs).get(url(0));
    close(next.mu, truth.mu);
    close(next.sigma, truth.sigma);
    for (const k of ["votes", "wins", "faceoffs", "member", "seeded", "first"]) assert.equal(next[k], rows.get(url(0))[k], k);
    assert.equal(next.votes, own);
  }
});

test("the new start fades under votes; a shift would keep all of it for ever", () => {
  const delta = seedFromScore(80, range).mu - seedFromScore(65, range).mu;
  const left = [0, 5, 20, 100].map((own) => {
    const { rows, faceoffs } = library({ own, votes: own * 2 });
    return (reseedRows({ rows, faceoffs, scores: new Map([[url(0), 80]]), range }).get(url(0)).mu - rows.get(url(0)).mu) / delta;
  });
  close(left[0], 1);
  assert.ok(left[1] > 0.5 && left[1] < 0.75, `5 votes: ${left[1]}`);
  assert.ok(left[2] > 0.1 && left[2] < 0.4, `20 votes: ${left[2]}`);
  assert.ok(left[3] >= 0 && left[3] < 0.06, `100 votes: ${left[3]}`);
});

test("under five votes the place comes from the new score; from the fifth on, from the votes over it", () => {
  for (const own of [PROVISIONAL_VOTES - 1, PROVISIONAL_VOTES]) {
    const { rows, faceoffs } = library({ own, votes: 10, winShare: 0.2 });
    const next = reseedRows({ rows, faceoffs, scores: new Map([[url(0), 80]]), range }).get(url(0));
    const byScore = placingRating({ mu: seedFromScore(80, range).mu, sigma: SIGMA_UNSURE });
    if (own < PROVISIONAL_VOTES) assert.equal(placingRating(next), byScore);
    else assert.notEqual(placingRating(next), byScore);
    assert.ok(placingRating(next) > placingRating(rows.get(url(0))));
  }
});

test("a new start also reaches the sites it met in a vote, nobody else, and going back gives every old rating again", () => {
  const { rows, faceoffs, points } = library({ own: 12, votes: 10 });
  const kept = structuredClone([...rows]);
  const up = reseedRows({ rows, faceoffs, scores: new Map([[url(0), 80]]), range });
  assert.deepEqual([...rows], kept, "the rows it was given are not touched");
  const met = new Set(faceoffs.slice(0, 12).flatMap((f) => f.ranking.flat()));
  assert.ok(up.size > 1 && [...up.keys()].every((u) => rows.get(u).votes > 0), "only sites with votes");
  assert.ok([...met].every((u) => up.has(u)));
  const truth = rowsFor(new Map([...points, [url(0), 80]]), faceoffs);
  const after = new Map([...rows, ...up]);
  for (const [u, r] of after) {
    close(r.mu, truth.get(u).mu);
    for (const k of ["votes", "wins", "faceoffs"]) assert.equal(r[k], rows.get(u)[k], k);
    if (u !== url(0)) assert.deepEqual([r.points, r.seed], [rows.get(u).points, rows.get(u).seed]);
  }
  const back = new Map([...after, ...reseedRows({ rows: after, faceoffs, scores: new Map([[url(0), 65]]), range })]);
  for (const [u, r] of back) {
    close(r.mu, rows.get(u).mu);
    close(r.sigma, rows.get(u).sigma);
  }
});

test("a rating that is not the replay of its votes is put right, and nothing else is written", () => {
  const { rows, faceoffs } = library({ own: 8, votes: 10 });
  assert.equal(reseedRows({ rows, faceoffs, range }).size, 0);
  const drifted = new Map([...rows, [url(0), { ...rows.get(url(0)), mu: rows.get(url(0)).mu + 0.7, votes: 9 }]]);
  const out = reseedRows({ rows: drifted, faceoffs, range });
  assert.deepEqual([...out.keys()], [url(0)]);
  assert.equal(out.get(url(0)).votes, 8);
  close(out.get(url(0)).mu, rows.get(url(0)).mu);
});

test("a site without a stored start gets one: with votes its score's, without votes the rating it has", () => {
  const { rows, faceoffs } = library({ own: 6 });
  const proper = reseedRows({ rows, faceoffs, scores: new Map([[url(0), 80]]), range }).get(url(0));
  // Its rating is from another time: nothing of it can be kept.
  const lost = new Map([...rows, [url(0), { ...rows.get(url(0)), seed: null, mu: 31, sigma: 4 }]]);
  const got = reseedRows({ rows: lost, faceoffs, scores: new Map([[url(0), 80]]), range }).get(url(0));
  for (const k of ["seed", "mu", "sigma", "votes"]) close(got[k], proper[k]);
  // The same score, and a site nobody ranked.
  const plan = reseedPlan({ sites: [url(0), "https://nobody.dev/"].map((u) => ({ url: u, was: null, is: [["x", rows.get(url(0)).points, 1]] })), rows: lost, faceoffs, range, now: NOW });
  assert.equal(plan.decisions.get(url(0)).action, "same");
  assert.equal(plan.decisions.get("https://nobody.dev/").action, "unknown");
  assert.deepEqual([...plan.moves.keys()], [url(0)]);
  for (const k of ["seed", "mu", "sigma"]) close(plan.moves.get(url(0))[k], rows.get(url(0))[k]);
  // Without votes it stays where it is until its score changes.
  const quiet = [...rows.keys()].find((u) => !rows.get(u).votes);
  const still = reseedRows({ rows: new Map([...rows, [quiet, { ...rows.get(quiet), seed: null, mu: 21.5 }]]), faceoffs, range });
  assert.deepEqual([...still.keys()], [quiet]);
  assert.deepEqual([still.get(quiet).seed, still.get(quiet).mu, still.get(quiet).sigma], [21.5, 21.5, SIGMA_UNSURE]);
});

/** Two checks that had been made (30 and 40 points) and two that counted as the median then (10 each): 90 points. */
const WAS = [["speed", 30, 1], ["links", 40, 1], ["card", 10, 0], ["desktop", 10, 0]];
/** The breakdown now: the checks named here have been made and give these points; the others are not made, or as before. */
const isNow = (made, was = WAS) => was.map(([id, points, ok]) => [id, made[id] === undefined ? points : (made[id] ?? 99), made[id] === undefined ? ok : made[id] === null ? 0 : 1]);
const decide = (made, site = {}, o = {}) => reseedDecision({ points: rowsTotal(site.was ?? WAS), was: WAS, is: isNow(made, site.was), times: { speed: NOW, links: NOW, card: NOW, desktop: NOW }, ...site }, { now: NOW, ...o });

test("a first result is no change: it applies at once, whatever its size and however recently the site moved", () => {
  const down = decide({ card: 0 }, { movedAt: NOW - 1000 });
  assert.equal(down.points, 80);
  assert.equal(down.first, -10);
  assert.deepEqual(down.firsts, ["card"]);
  assert.equal(down.action, "same");
  assert.equal(down.lower, null);
  assert.deepEqual(down.rows, [["speed", 30, 1], ["links", 40, 1], ["card", 0, 1], ["desktop", 10, 0]]);
  // Below the band, and above the limit for a look.
  assert.equal(decide({ card: 10.4 }).points, 90.4);
  const big = decide({ card: 50 });
  assert.equal(big.points, 90 + 40);
  assert.equal(big.look, null);
  // A first result equal to the guess: the same score, and from now on a check that has been made.
  assert.deepEqual(decide({ card: 10 }).rows[2], ["card", 10, 1]);
});

test("one measurement with a first result and a change is split check by check", () => {
  // The first result applies; the drop of the other check waits for a second measurement.
  const mixed = decide({ card: 2, links: 30 });
  assert.equal(mixed.action, "confirm");
  assert.equal(mixed.points, 82);
  assert.deepEqual(mixed.rows, [["speed", 30, 1], ["links", 40, 1], ["card", 2, 1], ["desktop", 10, 0]]);
  assert.deepEqual(mixed.lower, { links: [30, NOW] });
  // The first result applies; the change is inside the band.
  const noise = decide({ card: 2, links: 41 });
  assert.equal(noise.action, "noise");
  assert.equal(noise.points, 82);
  // Both apply: a rise needs no second measurement.
  const both = decide({ card: 2, links: 50 });
  assert.equal(both.action, "move");
  assert.equal(both.points, 92);
  assert.equal(both.change, 10);
  assert.equal(both.first, -8);
  // A first result does not lend its size to a change: neither to pass the band nor to hide in it.
  assert.equal(decide({ card: 20, links: 42 }).points, 100);
  assert.equal(decide({ card: 5, links: 45 }).points, 90);
  // The first result applies; the jump of the other check waits for a look.
  const held = decide({ card: 0, links: 40 + RESEED_HOLD_ABOVE + 1 });
  assert.equal(held.action, "hold");
  assert.equal(held.points, 80);
  assert.deepEqual(held.look, { at: NOW, points: 80 + RESEED_HOLD_ABOVE + 1 });
});

test("a check that keeps failing leaves the site where it is, also when the medians move", () => {
  // `null` is a check that could not be made: it comes with today's median (99 here), not the old guess.
  const failing = decide({ card: null, desktop: null });
  assert.equal(failing.action, "same");
  assert.equal(failing.points, 90);
  assert.deepEqual(failing.rows, WAS);
  // One that had been made and can not be made now keeps its result: blocking a check wins nothing.
  const blocked = decide({ speed: null });
  assert.equal(blocked.points, 90);
  assert.deepEqual(blocked.rows, WAS);
});

test("less than the band is noise, and small fixes add up", () => {
  const act = (to) => decide({ links: 40 + to }).action;
  assert.equal(act(0), "same");
  assert.equal(act(RESEED_MIN_CHANGE - 0.1), "noise");
  assert.equal(act(-RESEED_MIN_CHANGE + 0.1), "noise");
  assert.equal(decide({ links: 41 }).points, 90);
  // Compared with the breakdown the place came from, so a second small fix carries both.
  assert.equal(act(RESEED_MIN_CHANGE), "move");
  assert.equal(decide({ links: 42, speed: 31 }).points, 93);
  assert.equal(reseedDecision({ points: null, was: WAS, is: WAS }).action, "unknown");
  assert.equal(reseedDecision({ points: 90, was: WAS, is: null }).action, "unknown");
});

test("one move a day", () => {
  const at = (ago) => decide({ links: 48 }, { movedAt: NOW - ago });
  assert.equal(at(60 * 60 * 1000).action, "today");
  assert.equal(at(60 * 60 * 1000).points, 90);
  assert.equal(at(RESEED_EVERY_MS - 1).action, "today");
  assert.equal(at(DAY).action, "move");
});

test("a fix counts the next day, a drop only when a second measurement of that check agrees", () => {
  assert.equal(decide({ links: 45 }).points, 95);
  const first = decide({ links: 32 });
  assert.equal(first.action, "confirm");
  assert.equal(first.points, 90);
  // Asked again without a new measurement of that check: it goes on waiting, also a day later.
  const later = { lower: first.lower, times: { speed: NOW + DAY, links: NOW, card: 0, desktop: 0 } };
  assert.equal(decide({ links: 32 }, later, { now: NOW + DAY }).action, "confirm");
  assert.deepEqual(decide({ links: 32 }, later, { now: NOW + DAY }).lower, first.lower);
  // Measured again a day later: the better of the two results.
  const again = { lower: first.lower, times: { links: NOW + DAY } };
  assert.equal(decide({ links: 30 }, again, { now: NOW + DAY }).points, 82);
  assert.equal(decide({ links: 35 }, again, { now: NOW + DAY }).points, 85);
  assert.equal(decide({ links: 35 }, again, { now: NOW + DAY }).lower, null);
  // Measured again too soon, or fine again.
  assert.equal(decide({ links: 32 }, { lower: first.lower, times: { links: NOW + 1000 } }, { now: NOW + DAY }).action, "confirm");
  assert.equal(decide({ links: 40 }, again, { now: NOW + DAY }).lower, null);
  // When the second one was asked for is kept while it waits, also when another check falls.
  const asked = { links: [...first.lower.links, NOW + DAY] };
  assert.deepEqual(decide({ links: 32 }, { lower: asked, times: { links: NOW } }, { now: NOW + DAY }).lower, asked);
  assert.deepEqual(decide({ links: 32, speed: 20 }, { lower: asked, times: { links: NOW, speed: NOW + DAY } }, { now: NOW + DAY }).lower, { ...asked, speed: [20, NOW + DAY] });
  // Another check that falls for the first time does not ride on it.
  const other = decide({ links: 32, speed: 20 }, { lower: first.lower, times: { links: NOW + DAY, speed: NOW + DAY } }, { now: NOW + DAY });
  assert.equal(other.points, 82);
  assert.deepEqual(other.lower, { speed: [20, NOW + DAY] });
});

test("a jump above the limit waits for a look, in both directions, and an approval is for that score", () => {
  const to = 40 + RESEED_HOLD_ABOVE;
  assert.equal(decide({ links: to }).action, "move");
  const held = decide({ links: to + 1 });
  assert.equal(held.action, "hold");
  assert.equal(held.points, 90);
  assert.equal(decide({ links: to + 1 }, { look: { ...held.look, ok: 1 } }).points, 90 + RESEED_HOLD_ABOVE + 1);
  // Seen again: the wait counts from the first day. Another score: a new look, also after an approval.
  assert.equal(decide({ links: to + 1 }, { look: { at: 5, points: held.look.points } }).look.at, 5);
  assert.equal(decide({ links: to + 15 }, { look: { ...held.look, ok: 1 } }).action, "hold");
  const fallen = decide({ links: 40 - RESEED_HOLD_ABOVE - 1 }, { lower: { links: [40 - RESEED_HOLD_ABOVE - 1, NOW - DAY] } });
  assert.equal(fallen.action, "hold");
  // Its second measurement is kept while it waits.
  assert.ok(fallen.lower.links);
  const { rows, faceoffs } = library();
  const plan = reseedPlan({ sites: [{ url: url(0), was: null, is: [["x", 95, 1]] }], rows, faceoffs, range, now: NOW });
  assert.equal(plan.decisions.get(url(0)).action, "hold");
  assert.equal(plan.moves.size, 0);
});

test("an unchanged site asked for 90 days in a row hardly ever moves", () => {
  // A wobble of one point a measurement; three points is the band.
  const moves = (rules) => {
    const rnd = random(99);
    const normal = () => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
    let total = 0;
    for (let site = 0; site < 400; site++) {
      let [was, movedAt, lower] = [[["speed", 70, 1]], null, null];
      for (let day = 1; day <= 90; day++) {
        const now = NOW + day * DAY;
        const to = Math.round((70 + normal()) * 10) / 10;
        const d = reseedDecision({ points: was[0][1], was, is: [["speed", to, 1]], times: { speed: now }, movedAt, lower: rules ? lower : { speed: [to, 0] } }, { now, ...(rules ? {} : { minChange: 0.1 }) });
        if (d.action === "move") [movedAt, total] = [now, total + 1];
        [was, lower] = [d.rows, d.lower];
      }
    }
    return total / 400;
  };
  assert.ok(moves(false) > 60, "without the rules it moves most days");
  assert.ok(moves(true) < 1, `with them ${moves(true)} times in 90 days`);
});

test("a place whose breakdown is not known is compared as a whole", () => {
  const whole = (is, extra = {}) => reseedDecision({ points: 90, was: null, is, times: { links: NOW }, ...extra }, { now: NOW });
  assert.equal(whole([["links", 91, 1]]).action, "noise");
  const up = whole([["links", 96, 1]]);
  assert.equal(up.points, 96);
  assert.deepEqual(up.rows, [["links", 96, 1]], "from now on its breakdown is known");
  const down = whole([["links", 80, 1]]);
  assert.equal(down.action, "confirm");
  assert.equal(whole([["links", 80, 1]], { lower: down.lower, times: { links: NOW + DAY } }).points, 80);
});

// The breakdown a place came from (lib/ranking/basis.mjs).
const YEAR = 2026;
const medians = Object.fromEntries(CHECK_ITEMS.map((i) => [i.id, 0.8]));
const psi = (performance) => ({ ok: true, scores: { performance, accessibility: 70, seo: 80, "best-practices": 60 } });
const sources = { psi: psi(35), psiDesktop: psi(60), inspect: { ok: true, ogTitle: "x", ogDescription: "x", ogImageLoads: false, customDomain: false, https: true, copyrightYear: YEAR }, meta: { overflow390: false, consoleErrors: 0 }, grade: null };
const scored = (missing = []) => checkPoints(checkShares({ ...sources, ...Object.fromEntries(missing.map((k) => [k, null])), year: YEAR }), medians);

test("a place set before Lighthouse and the share card were read is recognised by its score", () => {
  const all = ["psi", "psiDesktop", "inspect"];
  const found = findBasis(scored(all).total, { sources, medians, year: YEAR });
  assert.equal(found.how, "guess");
  assert.deepEqual(found.missing, all);
  assert.deepEqual(found.rows.filter((r) => ["perfMobile", "perfDesktop", "shareImage", "domain"].includes(r[0])).map((r) => r[2]), [0, 0, 0, 0]);
  assert.equal(rowsTotal(found.rows), scored(all).total);
  assert.deepEqual(findBasis(scored(["psiDesktop"]).total, { sources, medians, year: YEAR }).missing, ["psiDesktop"]);
  assert.equal(findBasis(scored().total, { sources, medians, year: YEAR }).how, "now");
  assert.deepEqual(findBasis(12.3, { sources, medians, year: YEAR }), { how: "unknown", rows: null, missing: [] });
  // A breakdown kept with the grade comes first, as long as it adds up to the score.
  const kept = scored(all).items.map((i) => [i.id, i.points, i.measured]);
  assert.equal(findBasis(scored(all).total, { sources, medians, stored: kept, year: YEAR }).how, "stored");
  assert.equal(findBasis(scored().total, { sources, medians, stored: kept, year: YEAR }).how, "now");
});

test("the stored basis reads back, and anything else is no basis", () => {
  const points = scored(["inspect"]);
  assert.deepEqual(parseBasis(packBasis(points, NOW)), { at: NOW, rows: basisRows(points) });
  // The address alone decides the domain check until the page was read: a guess too.
  assert.equal(basisRows(points).find((r) => r[0] === "domain")[2], 0);
  for (const raw of [null, "", "{", "[]", "7", '{"at":1}', '{"rows":3}']) assert.equal(parseBasis(raw), null, String(raw));
});
