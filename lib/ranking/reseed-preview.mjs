// What would happen if new measurements moved places (./reseed.mjs), worked
// out from what is stored today: how many sites were measured again since
// their place was set, how many would move and how far, which letters change,
// and how much of it is only Lighthouse's wobble. scripts/reseed-preview.mjs
// prints it.
//
// It only reads. Every statement goes through readOnly() below, which refuses
// anything but a SELECT or a table_info lookup before it reaches the database,
// so it also works with a read-only key. It never calls ensureTierSchema or
// readTierMeta, which create tables.
//
// What the database does not keep, and how the preview gets around it:
//   when a place was set   only a site that joined after the last full rebuild has its own date (tier_ratings.first).
//                          The rebuild's date is overwritten every day, so it is estimated from the oldest
//                          updated_at that many rows share, or given with `seededAt`.
//   which checks it came from   kept for sites with a stored rank breakdown (ai_rubric.rank.check), else only the
//                          total. For those the preview tests whether the total is the one the site would have had
//                          with Lighthouse not measured yet.
//   earlier measurements   not kept, so a lower score can not be confirmed by a second one here. The preview shows
//                          every drop as if the second measurement agreed, and counts them apart.
import { CHECK_POINTS, checkPoints, checkShares, unpackCheck } from "../check-points.mjs";
import { checksReading } from "../fresh-facts.mjs";
import { storedMs } from "../stored-time.mjs";
import { peekTierMeta, rowOf, COLS } from "../tiers-db.mjs";
import { checkSources, loadFaceoffs } from "../tiers-store.mjs";
import { rateFaceoffs } from "../tiers-rating.mjs";
import { PROVISIONAL_VOTES, entryOf, orderLibrary, rankLibrary } from "../tiers.mjs";
import { RESEED_HOLD_ABOVE, RESEED_MIN_CHANGE, SIGMA_UNSURE } from "./config.mjs";
import { carryMissing, reseedDecision, reseedRows } from "./reseed.mjs";

/** The limits "waits for a look" is counted for: points of code score, and places as a share of the ranked sites (percent). */
export const HOLD_POINTS = [5, 10, 15, 20, 25, 30];
export const HOLD_PLACES_PCT = [5, 10, 20, 30, 50];
/** The bands the wobble is counted for, in points. */
export const WOBBLE_BANDS = [1, 2, 3, 4, 5];
/** Rows that must share one updated_at before it counts as the last rebuild's. */
const REBUILD_ROWS = 10;
const BIGGEST = 20;

const READS = /^\s*(SELECT\b|PRAGMA\s+table_info\s*\()/i;

/** A client that can only read: anything but a SELECT or PRAGMA table_info is refused here, before it is sent. */
export function readOnly(db) {
  return {
    async execute(stmt) {
      const sql = typeof stmt === "string" ? stmt : stmt?.sql;
      if (!READS.test(String(sql ?? "")) || /;\s*\S/.test(String(sql))) throw new Error(`read-only preview: refused "${String(sql).trim().slice(0, 60)}"`);
      return db.execute(stmt);
    },
    async batch() {
      throw new Error("read-only preview: refused a batch");
    },
    async transaction() {
      throw new Error("read-only preview: refused a transaction");
    },
  };
}

const parse = (v) => {
  try {
    const o = v == null || v === "" ? null : typeof v === "object" ? v : JSON.parse(String(v));
    return o && typeof o === "object" ? o : null;
  } catch {
    return null;
  }
};
const round = (x, d = 1) => Math.round(x * 10 ** d) / 10 ** d;

/** The value at a share (0 to 1) of a list, nearest rank; null for an empty one. */
export function quantile(xs, q) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))];
}

/**
 * When the last full rebuild set the places, as near as the rows tell: a
 * rebuild writes every row with one time, and a row nobody voted on and whose
 * letter never changed still has it. The oldest time that REBUILD_ROWS rows
 * share, else the oldest there is; null without any.
 * @param {(number | null)[]} times updated_at of the seeded members, ms
 */
export function rebuildTime(times) {
  const n = new Map();
  for (const t of times) if (t != null) n.set(t, (n.get(t) ?? 0) + 1);
  const all = [...n.keys()].sort((a, b) => a - b);
  return all.find((t) => n.get(t) >= REBUILD_ROWS) ?? all[0] ?? null;
}

const SPEED = ["perfMobile", "perfDesktop"];
const LIGHTHOUSE = ["perfMobile", "perfDesktop", "accessibility", "seoBest"];

/** An item's change in plain words: [better, worse]. */
const WORDS = {
  perfMobile: ["faster on phones", "slower on phones"],
  perfDesktop: ["faster on desktop", "slower on desktop"],
  accessibility: ["better accessibility", "worse accessibility"],
  seoBest: ["better SEO and best practices", "worse SEO and best practices"],
  shareText: ["share title or description added", "share title or description gone"],
  shareImage: ["share image works", "share image missing or broken"],
  projects: ["more project links that load", "fewer project links that load"],
  resume: ["resume linked", "resume link gone"],
  github: ["GitHub linked", "GitHub link gone"],
  contact: ["a way to reach them added", "no way to reach them any more"],
  domain: ["own domain or HTTPS added", "own domain or HTTPS gone"],
  phone: ["fits a phone or has no console errors", "does not fit a phone or has console errors"],
  footer: ["footer year is current", "footer year is old"],
};
const signed = (x) => `${x > 0 ? "+" : ""}${round(x)}`;

/**
 * Why a score differs, and of what kind the difference mostly is:
 *   first    a check that had not been made when the place was set (it counted the library's median) has been made since
 *   changed  a check that had been made gives another result now
 *   unknown  the breakdown was not kept and the total does not tell
 * @param {{ total: number, items: any[] }} now the new breakdown
 * @param {{ total: number, items: any[] } | null} was the breakdown the place came from
 * @param {number} from the score the place came from
 * @param {(missing: string[]) => number} without the new score with these items not measured
 */
export function explain(now, was, from, without) {
  if (was) {
    const old = new Map(was.items.map((i) => [i.id, i]));
    const diffs = now.items
      .map((i) => ({ i, o: old.get(i.id), d: round(i.points - (old.get(i.id)?.points ?? i.points)) }))
      .filter((x) => x.d !== 0)
      .sort((a, b) => Math.abs(b.d) - Math.abs(a.d));
    const first = diffs.filter((x) => x.i.measured && !x.o.measured);
    const sum = (xs) => xs.reduce((s, x) => s + Math.abs(x.d), 0);
    const text = diffs.slice(0, 3).map((x) => (first.includes(x) ? `${x.i.name} was not measured yet (${signed(x.d)})` : `${WORDS[x.i.id][x.d > 0 ? 0 : 1]} (${signed(x.d)})`));
    return { kind: sum(first) > sum(diffs) / 2 ? "first" : "changed", reason: text.join(", ") };
  }
  for (const missing of [LIGHTHOUSE, ["perfDesktop"], ["perfMobile", "accessibility", "seoBest"]])
    if (Math.abs(without(missing) - from) < 0.051) return { kind: "first", reason: `Lighthouse was not measured yet when it joined (${signed(now.total - from)})` };
  return { kind: "unknown", reason: "score changed; which check it was is not stored for this site" };
}

/** The points a site's score differs by between two measurements of an unchanged page (one standard deviation), from its stored runs; null with fewer than two good runs. */
export function wobbleOf({ psi = null, psiDesktop = null } = {}) {
  let variance = 0;
  let known = false;
  for (const [id, r] of [[SPEED[0], psi], [SPEED[1], psiDesktop]]) {
    const xs = (Array.isArray(r?.runScores) ? r.runScores : []).filter((x) => typeof x === "number");
    if (r?.ok !== true || xs.length < 2) continue;
    const mean = xs.reduce((s, x) => s + x, 0) / xs.length;
    const one = xs.reduce((s, x) => s + (x - mean) ** 2, 0) / (xs.length - 1);
    // An average of n runs, twice (two measurements), as points of this item.
    variance += (2 * one * (CHECK_POINTS[id] / 100) ** 2) / xs.length;
    known = true;
  }
  return known ? Math.sqrt(variance) : null;
}

/** The chance that a normal value with this standard deviation is at least `x` away from 0 (Abramowitz and Stegun 7.1.26). */
export function beyond(x, sd) {
  if (!(sd > 0)) return 0;
  const z = x / sd / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * z);
  return Math.min(1, t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429)))) * Math.exp(-z * z));
}

/** The preview's numbers. `db` may be any client: it is wrapped by readOnly. */
export async function reseedPreview(client, { now = new Date(), minChange = RESEED_MIN_CHANGE, holdAbove = RESEED_HOLD_ABOVE, seededAt = null } = {}) {
  const db = readOnly(client);
  // First, so a refused key or a wrong address says so (peekTierMeta answers null for any error).
  await db.execute("SELECT 1");
  const meta = await peekTierMeta(db);
  if (!meta?.scoreRange || !meta?.medians) throw new Error("no tier data with a score range and medians in this database: run the full rebuild first (scripts/refresh-tiers.mjs)");
  const [tierRows, sites, times, sources, faceoffs] = await Promise.all([
    db.execute(`SELECT ${COLS}, updated_at FROM tier_ratings`),
    db.execute("SELECT p.url, p.ai_rubric, p.captured_at, p.facts_at FROM portfolios p JOIN tier_ratings t ON t.url = p.url WHERE t.member = 1"),
    db.execute({ sql: "SELECT k, at FROM cache WHERE (k >= ? AND k < ?) OR (k >= ? AND k < ?) OR (k >= ? AND k < ?)", args: ["psi", "psi-desktop", "inspect"].flatMap((k) => [`${k}:`, `${k};`]) }),
    checkSources(db),
    loadFaceoffs(db),
  ]);
  const rows = new Map(tierRows.rows.map((r) => [String(r.url), rowOf(r)]));
  const updated = new Map(tierRows.rows.map((r) => [String(r.url), storedMs(r.updated_at)]));
  const cachedAt = new Map(times.rows.map((r) => [String(r.k), Number(r.at)]));
  const members = sites.rows.filter((r) => rows.get(String(r.url))?.member === 1);
  const rebuiltAt = seededAt ?? rebuildTime(members.map((r) => (rows.get(String(r.url)).seeded === 1 ? updated.get(String(r.url)) : null)));

  // Each member's score now, on the scale the places were set with.
  const list = [];
  for (const r of members) {
    const url = String(r.url);
    const row = rows.get(url);
    const { facts = null, ...src } = sources.get(url) ?? {};
    const grade = parse(r.ai_rubric);
    const read = checksReading(grade, facts, { now }) ?? grade;
    const shares = checkShares({ ...src, grade: read, year: now.getUTCFullYear() });
    const stored = unpackCheck(grade?.rank?.check);
    // Only a breakdown that adds up to the score the place came from tells what changed since.
    const was = stored && row.points != null && Math.abs(stored.total - row.points) < 0.051 ? stored : null;
    const points = carryMissing(checkPoints(shares, meta.medians), was);
    const without = (missing) => checkPoints({ ...shares, ...Object.fromEntries(missing.map((id) => [id, null])) }, meta.medians).total;
    const start = Math.max(rebuiltAt ?? 0, row.first ?? 0);
    const at = { lighthouse: Math.max(cachedAt.get(`psi:${url}`) ?? 0, cachedAt.get(`psi-desktop:${url}`) ?? 0), polish: cachedAt.get(`inspect:${url}`) ?? 0, capture: storedMs(r.captured_at) ?? 0, facts: storedMs(r.facts_at) ?? 0 };
    const newer = Object.keys(at).filter((k) => at[k] > start);
    const seeded = row.seeded === 1 && row.seed != null && row.points != null;
    list.push({ url, row, points, was, without, newer, seeded, change: seeded ? round(points.total - row.points) : null, wobble: wobbleOf(src) });
  }
  const known = list.filter((x) => x.seeded);
  const measured = known.filter((x) => x.newer.length);

  // The decision for each one, as if a second measurement agreed with every drop.
  const nowMs = now.getTime();
  const decide = (x, hold) => reseedDecision({ from: x.row.points, to: x.points.total, lower: { points: x.points.total, at: 0 } }, { now: nowMs, minChange, holdAbove: hold });
  for (const x of measured) x.action = decide(x, holdAbove).action;
  const moving = measured.filter((x) => x.action === "move" || x.action === "hold");

  // The places before and after, with every one of them applied.
  const place = (m) => rankLibrary(orderLibrary([...m.values()].filter((r) => r.member === 1).map((r) => entryOf({ ...r, seeded: r.seeded === 1 }))));
  const after = reseedRows({ rows, faceoffs, scores: new Map(moving.map((x) => [x.url, x.points.total])), range: meta.scoreRange });
  const before = place(rows);
  const later = place(new Map([...rows, ...after]));
  const ranked = [...before.values()].filter((p) => p.place != null).length;
  const steps = moving.map((x) => {
    const [a, b] = [before.get(x.url), later.get(x.url)];
    const why = explain(x.points, x.was, x.row.points, x.without);
    return { url: x.url, from: a.place, to: b.place, places: a.place - b.place, tierFrom: a.tier, tierTo: b.tier, scoreFrom: x.row.points, scoreTo: x.points.total, change: x.change, votes: x.row.votes, held: x.action === "hold", ...why };
  });
  const moved = steps.filter((s) => s.places !== 0);
  const movers = new Set(steps.map((s) => s.url));
  const others = [...before].filter(([url, p]) => !movers.has(url) && p.place != null).map(([url, p]) => ({ places: Math.abs(p.place - later.get(url).place), letter: p.tier !== later.get(url).tier }));
  const abs = moved.map((s) => Math.abs(s.places));

  // What the votes do to it: how much of the new start is left under them, and what is not passed on to opponents.
  const seedsOf = (m) => new Map([...m.values()].filter((r) => r.seed != null).map((r) => [r.url, { mu: r.seed, sigma: SIGMA_UNSURE }]));
  const oldReplay = rateFaceoffs(faceoffs, { seeds: seedsOf(rows) });
  const newReplay = rateFaceoffs(faceoffs, { seeds: seedsOf(new Map([...rows, ...after])) });
  const voted = moving.filter((x) => x.row.votes > 0);
  const kept = voted.map((x) => (after.get(x.url).mu - x.row.mu) / (after.get(x.url).seed - x.row.seed)).filter(Number.isFinite);
  let opponents = 0;
  for (const [url, r] of oldReplay) if (!movers.has(url) && (rows.get(url)?.votes ?? 0) >= PROVISIONAL_VOTES) opponents = Math.max(opponents, Math.abs((newReplay.get(url)?.mu ?? r.mu) - r.mu));

  const sds = known.map((x) => x.wobble).filter((x) => x != null);
  const count = (xs, f) => xs.reduce((n, x) => n + (f(x) ? 1 : 0), 0);
  const kinds = (xs) => ({ first: count(xs, (s) => s.kind === "first"), changed: count(xs, (s) => s.kind === "changed"), unknown: count(xs, (s) => s.kind === "unknown") });
  return {
    at: now.toISOString(),
    settings: { minChange, holdAbove },
    library: { members: members.length, ranked, withoutStart: members.length - known.length, faceoffs: faceoffs.length },
    placesSetAt: { at: rebuiltAt ? new Date(rebuiltAt).toISOString() : null, estimated: seededAt == null, joinedLater: count(known, (x) => rebuiltAt != null && (x.row.first ?? 0) > rebuiltAt) },
    newer: {
      sites: measured.length,
      by: Object.fromEntries(["lighthouse", "polish", "capture", "facts"].map((k) => [k, count(measured, (x) => x.newer.includes(k))])),
      same: count(measured, (x) => x.action === "same"),
      noise: count(measured, (x) => x.action === "noise"),
    },
    notNewer: { sites: known.length - measured.length, otherScore: count(known, (x) => !x.newer.length && Math.abs(x.change) >= minChange) },
    scores: { up: count(steps, (s) => s.change > 0), down: count(steps, (s) => s.change < 0), why: { all: kinds(steps), up: kinds(steps.filter((s) => s.change > 0)), down: kinds(steps.filter((s) => s.change < 0)) } },
    places: { moved: moved.length, up: count(moved, (s) => s.places > 0), down: count(moved, (s) => s.places < 0), median: quantile(abs, 0.5), p90: quantile(abs, 0.9), max: abs.length ? Math.max(...abs) : null },
    letters: { changed: count(steps, (s) => s.tierFrom !== s.tierTo), up: count(steps, (s) => s.tierFrom !== s.tierTo && s.places > 0), down: count(steps, (s) => s.tierFrom !== s.tierTo && s.places < 0) },
    others: { sites: others.length, medianPlaces: quantile(others.map((o) => o.places), 0.5), maxPlaces: others.length ? Math.max(...others.map((o) => o.places)) : null, letters: count(others, (o) => o.letter) },
    held: {
      now: count(steps, (s) => s.held),
      byPoints: HOLD_POINTS.map((limit) => ({ limit, up: count(steps, (s) => s.change > limit), down: count(steps, (s) => s.change < -limit) })),
      byPlaces: HOLD_PLACES_PCT.map((pct) => ({ pct, limit: Math.round((ranked * pct) / 100), up: count(steps, (s) => s.places > (ranked * pct) / 100), down: count(steps, (s) => -s.places > (ranked * pct) / 100) })),
    },
    votes: { sites: voted.length, placedByVotes: count(voted, (x) => x.row.votes >= PROVISIONAL_VOTES), startKeptMedian: kept.length ? round(quantile(kept, 0.5), 3) : null, notPassedOn: round(opponents, 4) },
    wobble: {
      sites: sds.length,
      medianPoints: sds.length ? round(quantile(sds, 0.5), 2) : null,
      p90Points: sds.length ? round(quantile(sds, 0.9), 2) : null,
      // How many of those sites a second measurement of an unchanged page would carry past each band.
      falseMoves: WOBBLE_BANDS.map((band) => ({ band, sites: round(sds.reduce((s, sd) => s + beyond(band, sd), 0)) })),
    },
    biggest: [...moved].sort((a, b) => Math.abs(b.places) - Math.abs(a.places) || (a.url < b.url ? -1 : 1)).slice(0, BIGGEST),
  };
}

const fmt = (x) => (x == null ? "none" : x.toLocaleString("en-US"));

/** The preview as short plain text. */
export function previewText(r) {
  const s = [];
  s.push("PREVIEW ONLY. Nothing was changed, and the switch (RESEED_ON) is off.", "");
  s.push(`${fmt(r.library.ranked)} ranked sites, ${fmt(r.library.faceoffs)} people's votes.`);
  s.push(`Places were set ${r.placesSetAt.at ? r.placesSetAt.at.slice(0, 10) : "at an unknown date"}${r.placesSetAt.estimated ? " (estimated from the rows; give --seeded-at if you know it)" : ""}; ${fmt(r.placesSetAt.joinedLater)} sites joined after that.`);
  if (r.library.withoutStart) s.push(`${fmt(r.library.withoutStart)} members have no stored starting score and are left out.`);
  s.push("", `Measured again since their place was set: ${fmt(r.newer.sites)} (Lighthouse ${fmt(r.newer.by.lighthouse)}, share card ${fmt(r.newer.by.polish)}, screenshot and text ${fmt(r.newer.by.capture)}, links ${fmt(r.newer.by.facts)}).`);
  s.push(`  same score: ${fmt(r.newer.same)}; less than ${r.settings.minChange} points apart, so nothing happens: ${fmt(r.newer.noise)}.`);
  s.push(`  better score: ${fmt(r.scores.up)}; worse score: ${fmt(r.scores.down)} (a worse score waits for a second measurement; shown here as if it agreed).`);
  s.push(`  why: ${fmt(r.scores.why.all.first)} had a check that was not made yet when the place was set, ${fmt(r.scores.why.all.changed)} have a check with another result, ${fmt(r.scores.why.all.unknown)} are not known.`);
  if (r.notNewer.otherScore) s.push(`  ${fmt(r.notNewer.otherScore)} more score differently without a new measurement (the rules or the year changed); they stay where they are.`);
  s.push("", `Would move: ${fmt(r.places.moved)} (${fmt(r.places.up)} up, ${fmt(r.places.down)} down). Places moved: median ${fmt(r.places.median)}, 90% of them at most ${fmt(r.places.p90)}, most ${fmt(r.places.max)}.`);
  s.push(`Letters that change: ${fmt(r.letters.changed)} of theirs (${fmt(r.letters.up)} up, ${fmt(r.letters.down)} down), and ${fmt(r.others.letters)} of sites that were only passed.`);
  s.push(`Sites that did not change make room: median ${fmt(r.others.medianPlaces)} places, most ${fmt(r.others.maxPlaces)}.`);
  s.push("", "Would wait for a look, by limit:");
  for (const h of r.held.byPoints) s.push(`  more than ${h.limit} points: ${fmt(h.up + h.down)} (${fmt(h.up)} up, ${fmt(h.down)} down)${h.limit === r.settings.holdAbove ? "   <- the limit used here" : ""}`);
  for (const h of r.held.byPlaces) s.push(`  more than ${h.pct}% of the board (${fmt(h.limit)} places): ${fmt(h.up + h.down)} (${fmt(h.up)} up, ${fmt(h.down)} down)`);
  s.push("", `Votes: every one is kept. Of these sites, with votes: ${fmt(r.votes.sites)}; with the ${PROVISIONAL_VOTES} or more that place them: ${fmt(r.votes.placedByVotes)}.${r.votes.startKeptMedian == null ? "" : ` Under their votes, ${Math.round(100 * r.votes.startKeptMedian)}% of the new start is left (median).`}`);
  s.push("", r.wobble.sites ? `Wobble (from the stored Lighthouse runs of ${fmt(r.wobble.sites)} sites): two measurements of an unchanged page differ by about ${r.wobble.medianPoints} points (median), ${r.wobble.p90Points} for the shakiest tenth.` : "Wobble: no stored Lighthouse runs to work it out from.");
  if (r.wobble.sites) s.push(`  Sites that would seem to change without changing: ${r.wobble.falseMoves.map((f) => `${fmt(f.sites)} at ${f.band} point${f.band === 1 ? "" : "s"}`).join(", ")}.`, "  The runs were made minutes apart, so the wobble between days is larger.");
  s.push("", `The ${r.biggest.length} biggest moves:`);
  for (const b of r.biggest) s.push(`  ${b.from} -> ${b.to} (${b.tierFrom} -> ${b.tierTo}, score ${b.scoreFrom} -> ${b.scoreTo}, ${b.votes} vote${b.votes === 1 ? "" : "s"})${b.held ? " [would wait for a look]" : ""} ${b.url}`, `      ${b.reason}`);
  return s.join("\n");
}
