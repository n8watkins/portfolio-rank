// A fixed site climbs (lib/ranking/reseed.mjs), switched off: a new
// measurement changes the start of a site's rating and nothing else. Every
// vote stays, a site fixed later stands where it would have stood from the
// start, noise moves nobody, a drop waits for a second measurement and a big
// jump for a look.
import { test } from "node:test";
import assert from "node:assert/strict";
import { RESEED_EVERY_MS, RESEED_HOLD_ABOVE, RESEED_MIN_CHANGE, RESEED_ON, SIGMA_UNSURE } from "../lib/ranking/config.mjs";
import { carryMissing, reseedDecision, reseedPlan, reseedRows } from "../lib/ranking/reseed.mjs";
import { CHECK_ITEMS, checkPoints } from "../lib/check-points.mjs";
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

test("the switch is off, and off means an empty plan", () => {
  assert.equal(RESEED_ON, false);
  const { rows, faceoffs } = library({ own: 3 });
  const o = { sites: [{ url: url(0), points: 80 }], rows, faceoffs, range, now: NOW };
  const off = reseedPlan(o);
  assert.equal(off.decisions.size, 0);
  assert.equal(off.moves.size, 0);
  assert.equal(reseedPlan({ ...o, enabled: true }).moves.size, 1);
});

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

test("only the measured site is written, and going back gives the old rating again", () => {
  const { rows, faceoffs } = library({ own: 12, votes: 30 });
  const kept = structuredClone([...rows]);
  const up = reseedRows({ rows, faceoffs, scores: new Map([[url(0), 80]]), range });
  assert.deepEqual([...up.keys()], [url(0)]);
  assert.deepEqual([...rows], kept);
  const back = reseedRows({ rows: new Map([...rows, ...up]), faceoffs, scores: new Map([[url(0), 65]]), range }).get(url(0));
  close(back.mu, rows.get(url(0)).mu);
  close(back.sigma, rows.get(url(0)).sigma);
});

test("a stored rating that is not its own replay keeps that difference", () => {
  const { rows, faceoffs } = library({ own: 8, votes: 10 });
  const plain = reseedRows({ rows, faceoffs, scores: new Map([[url(0), 80]]), range }).get(url(0));
  const drifted = new Map([...rows, [url(0), { ...rows.get(url(0)), mu: rows.get(url(0)).mu + 0.7 }]]);
  close(reseedRows({ rows: drifted, faceoffs, scores: new Map([[url(0), 80]]), range }).get(url(0)).mu, plain.mu + 0.7);
});

test("a site without a stored starting rating is left alone", () => {
  const { rows, faceoffs } = library({ own: 2 });
  rows.set(url(0), { ...rows.get(url(0)), seed: null });
  const plan = reseedPlan({ sites: [{ url: url(0), points: 90 }, { url: "https://nobody.dev/", points: 90 }], rows, faceoffs, range, now: NOW, enabled: true });
  assert.equal(plan.decisions.get(url(0)).action, "unknown");
  assert.equal(plan.decisions.get("https://nobody.dev/").action, "unknown");
  assert.equal(plan.moves.size, 0);
  assert.equal(reseedRows({ rows, faceoffs, scores: new Map([[url(0), 90]]), range }).size, 0);
});

test("less than the band is noise, and small fixes add up", () => {
  const act = (to) => reseedDecision({ from: 70, to }, { now: NOW }).action;
  assert.equal(act(70), "same");
  assert.equal(act(70 + RESEED_MIN_CHANGE - 0.1), "noise");
  assert.equal(act(70 - RESEED_MIN_CHANGE + 0.1), "noise");
  // Compared with the score the place came from, so a second small fix carries both.
  assert.equal(act(70 + RESEED_MIN_CHANGE), "move");
  assert.equal(reseedDecision({ from: null, to: 70 }).action, "unknown");
  assert.equal(reseedDecision({ from: 70, to: null }).action, "unknown");
});

test("one move a day", () => {
  const at = (ago) => reseedDecision({ from: 70, to: 78, movedAt: NOW - ago }, { now: NOW }).action;
  assert.equal(at(60 * 60 * 1000), "today");
  assert.equal(at(RESEED_EVERY_MS - 1), "today");
  assert.equal(at(DAY), "move");
});

test("a fix counts the next day, a drop only when a second measurement agrees", () => {
  assert.equal(reseedDecision({ from: 70, to: 75 }, { now: NOW }).action, "move");
  assert.equal(reseedDecision({ from: 70, to: 62 }, { now: NOW }).action, "confirm");
  // Too soon after the first one.
  assert.equal(reseedDecision({ from: 70, to: 62, lower: { points: 60, at: NOW - 1000 } }, { now: NOW }).action, "confirm");
  // The first one was only noise.
  assert.equal(reseedDecision({ from: 70, to: 62, lower: { points: 69, at: NOW - DAY } }, { now: NOW }).action, "confirm");
  // Both agree: the part of the drop both of them saw.
  assert.deepEqual(reseedDecision({ from: 70, to: 60, lower: { points: 65, at: NOW - DAY } }, { now: NOW }), { action: "move", points: 65, change: -5 });
  assert.deepEqual(reseedDecision({ from: 70, to: 65, lower: { points: 60, at: NOW - DAY } }, { now: NOW }), { action: "move", points: 65, change: -5 });
});

test("a jump above the limit waits for a look, in both directions", () => {
  const to = 50 + RESEED_HOLD_ABOVE;
  assert.equal(reseedDecision({ from: 50, to }, { now: NOW }).action, "move");
  assert.equal(reseedDecision({ from: 50, to: to + 0.1 }, { now: NOW }).action, "hold");
  assert.equal(reseedDecision({ from: 50, to: to + 0.1, approved: true }, { now: NOW }).action, "move");
  assert.equal(reseedDecision({ from: 90, to: 60, lower: { points: 60, at: NOW - DAY } }, { now: NOW }).action, "hold");
  const { rows, faceoffs } = library();
  const held = reseedPlan({ sites: [{ url: url(0), points: 95 }], rows, faceoffs, range, now: NOW, enabled: true });
  assert.equal(held.decisions.get(url(0)).action, "hold");
  assert.equal(held.moves.size, 0);
});

test("an unchanged site asked for 90 days in a row hardly ever moves", () => {
  // A wobble of one point a measurement; three points is the band.
  const moves = (rules) => {
    const rnd = random(99);
    const normal = () => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
    let total = 0;
    for (let site = 0; site < 400; site++) {
      let [from, movedAt, lower] = [70, null, null];
      for (let day = 1; day <= 90; day++) {
        const now = NOW + day * DAY;
        const to = Math.round((70 + normal()) * 10) / 10;
        const d = reseedDecision({ from, to, movedAt, lower: rules ? lower : { points: to, at: 0 } }, { now, ...(rules ? {} : { minChange: 0.1 }) });
        if (d.action === "move") [from, movedAt, lower, total] = [d.points, now, null, total + 1];
        else lower = d.action === "confirm" ? (lower ?? { points: to, at: now }) : null;
      }
    }
    return total / 400;
  };
  assert.ok(moves(false) > 60, "without the rules it moves most days");
  assert.ok(moves(true) < 1, `with them ${moves(true)} times in 90 days`);
});

test("blocking a check does not win the library's median", () => {
  const full = Object.fromEntries(CHECK_ITEMS.map((i) => [i.id, 1]));
  const medians = Object.fromEntries(CHECK_ITEMS.map((i) => [i.id, 0.8]));
  const was = checkPoints({ ...full, perfMobile: 0.2, projects: 0 }, medians);
  const now = checkPoints({ ...full, perfMobile: null, projects: null }, medians);
  assert.ok(now.total > was.total, "the median alone would raise it");
  const kept = carryMissing(now, was);
  assert.equal(kept.total, was.total);
  assert.equal(kept.items.find((i) => i.id === "projects").carried, true);
  // Nothing to carry: the same object, and an item never measured keeps the median.
  assert.equal(carryMissing(now, null), now);
  assert.equal(carryMissing(now, now), now);
});
