// What would happen if new measurements moved places (./reseed.mjs), worked
// out from what is stored today, with the same code the daily step uses
// (./reseed-run.mjs readSite, ./reseed.mjs reseedPlan). Three groups, told
// apart:
//   guess    placed before some of its checks had been made (they counted as the library's median) and measured since.
//            Applies at once
//   changed  a check that had been made gives another result now. A rise applies at once; a drop waits for a second
//            measurement and is shown as if that one agreed
//   look     the change is above the limit: somebody looks first. Shown as if it was approved
// and what the first runs would do to the board and its top 100: every guess
// and every rise, no drop and nothing that waits. scripts/reseed-preview.mjs
// prints it.
//
// It only reads. Every statement goes through readOnly() below, which refuses
// anything but a SELECT or a table_info lookup before it reaches the database,
// so it also works with a read-only key, and on a database from before the
// basis column. It never calls ensureTierSchema or readTierMeta, which create
// tables.
import { CHECK_ITEMS, CHECK_POINTS } from "../check-points.mjs";
import { storedMs } from "../stored-time.mjs";
import { COLS, peekTierMeta, rowOf } from "../tiers-db.mjs";
import { checkSources, loadFaceoffs } from "../tiers-store.mjs";
import { PROVISIONAL_VOTES, entryOf, orderLibrary, rankLibrary } from "../tiers.mjs";
import { WHOLE, rowsTotal } from "./basis.mjs";
import { RESEED_HOLD_ABOVE, RESEED_MIN_CHANGE } from "./config.mjs";
import { reseedPlan, reseedRows } from "./reseed.mjs";
import { readSite } from "./reseed-run.mjs";

/** The limits "waits for a look" is counted for, in points of code score. */
export const HOLD_POINTS = [5, 10, 15, 20, 25, 30];
/** The bands the wobble is counted for, in points. */
export const WOBBLE_BANDS = [1, 2, 3, 4, 5];
/** The part of the board shown site by site. */
export const TOP = 100;
const EXAMPLES = 10;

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
const NAMES = new Map(CHECK_ITEMS.map((i) => [i.id, i.name]));
const signed = (x) => `${x > 0 ? "+" : ""}${round(x)}`;

/**
 * Why a score differs, in words, the biggest differences first; empty when no check that was made differs.
 * @param {[string, number, 0 | 1][] | null} was the breakdown the place came from; null when only the score is known
 * @param {[string, number, 0 | 1][]} is the breakdown now
 */
export function explain(was, is) {
  if (!was) return "the score is different; which check it was is not known for this site";
  const old = new Map(was.map((r) => [r[0], r]));
  return is
    .filter(([id, , made]) => made && old.has(id))
    .map(([id, points]) => ({ id, first: !old.get(id)[2], d: round(points - old.get(id)[1]) }))
    .filter((x) => x.d !== 0)
    .sort((a, b) => Math.abs(b.d) - Math.abs(a.d))
    .slice(0, 3)
    .map((x) => (x.first ? `${NAMES.get(x.id)} was not measured yet (${signed(x.d)})` : `${WORDS[x.id][x.d > 0 ? 0 : 1]} (${signed(x.d)})`))
    .join(", ");
}

/** The points a site's score differs by between two measurements of an unchanged page (one standard deviation), from its stored runs; null with fewer than two good runs. */
export function wobbleOf({ psi = null, psiDesktop = null } = {}) {
  let variance = 0;
  let known = false;
  for (const [id, r] of [["perfMobile", psi], ["perfDesktop", psiDesktop]]) {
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

const count = (xs, f) => xs.reduce((n, x) => n + (f(x) ? 1 : 0), 0);

/** The numbers of one group. */
function groupOf(xs) {
  const points = xs.map((x) => Math.abs(x.change));
  const far = xs.map((x) => Math.abs(x.places)).filter((n) => n > 0);
  const letters = xs.filter((x) => x.tierFrom !== x.tierTo);
  return {
    sites: xs.length,
    up: count(xs, (x) => x.change > 0),
    down: count(xs, (x) => x.change < 0),
    same: count(xs, (x) => x.change === 0),
    waits: count(xs, (x) => x.waits),
    points: { median: quantile(points, 0.5), max: quantile(points, 1) },
    places: { median: quantile(far, 0.5), p90: quantile(far, 0.9), max: quantile(far, 1) },
    letters: { up: count(letters, (x) => x.places > 0), down: count(letters, (x) => x.places < 0) },
    examples: [...xs].sort((a, b) => Math.abs(b.places) - Math.abs(a.places) || (a.url < b.url ? -1 : 1)).slice(0, EXAMPLES),
  };
}

/** The preview's numbers. `db` may be any client: it is wrapped by readOnly. */
export async function reseedPreview(client, { now = new Date(), minChange = RESEED_MIN_CHANGE, holdAbove = RESEED_HOLD_ABOVE } = {}) {
  const db = readOnly(client);
  // First, so a refused key or a wrong address says so (peekTierMeta answers null for any error).
  await db.execute("SELECT 1");
  const meta = await peekTierMeta(db);
  if (!meta?.scoreRange || !meta?.medians) throw new Error("no tier data with a score range and medians in this database: run the full rebuild first (scripts/refresh-tiers.mjs)");
  const hasBasis = (await db.execute("PRAGMA table_info(tier_ratings)")).rows.some((r) => r.name === "basis");
  const [tierRows, grades, cached, sources, faceoffs] = await Promise.all([
    db.execute(`SELECT ${COLS}${hasBasis ? ", basis" : ""} FROM tier_ratings`),
    db.execute("SELECT p.url, p.ai_rubric, p.captured_at, p.facts_at FROM portfolios p JOIN tier_ratings t ON t.url = p.url WHERE t.member = 1"),
    db.execute({ sql: "SELECT k, at FROM cache WHERE (k >= ? AND k < ?) OR (k >= ? AND k < ?) OR (k >= ? AND k < ?)", args: ["psi", "psi-desktop", "inspect"].flatMap((k) => [`${k}:`, `${k};`]) }),
    checkSources(db),
    loadFaceoffs(db),
  ]);
  const rows = new Map(tierRows.rows.map((r) => [String(r.url), rowOf(r)]));
  const basis = new Map(tierRows.rows.map((r) => [String(r.url), r.basis ?? null]));
  const cachedAt = new Map(cached.rows.map((r) => [String(r.k), Number(r.at)]));
  const members = grades.rows.filter((r) => rows.get(String(r.url))?.member === 1);

  const sites = [];
  for (const r of members) {
    const url = String(r.url);
    const row = rows.get(url);
    const at = (k) => cachedAt.get(`${k}:${url}`) ?? 0;
    const times = { psi: at("psi"), psiDesktop: at("psi-desktop"), inspect: at("inspect"), capture: storedMs(r.captured_at) ?? 0, facts: storedMs(r.facts_at) ?? 0 };
    const src = sources.get(url) ?? {};
    const x = readSite({ row, basis: basis.get(url), grade: parse(r.ai_rubric), sources: src, times }, { medians: meta.medians, now });
    if (row.seeded === 1 && row.points != null) sites.push({ ...x, wobble: wobbleOf(src) });
  }

  // What the first runs do; then as if every drop had been measured twice; then as if every look had ended in a yes.
  const plan = (xs) => reseedPlan({ sites: xs, rows, faceoffs, range: meta.scoreRange, now: now.getTime(), minChange, holdAbove });
  const twice = (x) => Object.fromEntries((x.was ? x.is : [[WHOLE, rowsTotal(x.is)]]).map(([id, points]) => [id, [points, -Infinity]]));
  const due = sites.filter((x) => x.due);
  const first = plan(due);
  const sure = plan(due.map((x) => ({ ...x, lower: twice(x) })));
  const approved = new Map([...sure.decisions].filter(([, d]) => d.look).map(([url, d]) => [url, d.look.points]));
  const held = reseedRows({ rows: new Map([...rows, ...sure.moves]), faceoffs, scores: approved, range: meta.scoreRange });
  const board = (changes) => rankLibrary(orderLibrary([...new Map([...rows, ...changes]).values()].filter((r) => r.member === 1).map((r) => entryOf({ ...r, seeded: r.seeded === 1 }))));
  const today = board([]);
  const soon = board(first.moves);
  const later = board(sure.moves);
  const looked = board([...sure.moves, ...held]);
  // The first runs also write the sites a moved one met in a vote; those have no new score.
  const scored = (url) => first.moves.has(url) && first.moves.get(url).points !== rows.get(url).points;
  const met = [...first.moves].filter(([url, r]) => !scored(url) && Math.abs(r.mu - rows.get(url).mu) > 1e-9).map(([url]) => url);

  const steps = [];
  for (const x of due) {
    const d = first.decisions.get(x.url);
    const s = sure.decisions.get(x.url);
    const group = s.action === "hold" ? "look" : d.firsts.length ? "guess" : s.action === "move" ? "changed" : null;
    if (!group) continue;
    const waits = group === "changed" && d.action === "confirm";
    const to = group === "look" ? s.look.points : waits ? s.points : d.points;
    const a = today.get(x.url);
    const b = (group === "look" ? looked : waits ? later : soon).get(x.url);
    steps.push({ url: x.url, group, waits, from: a.place, to: b.place, places: a.place - b.place, tierFrom: a.tier, tierTo: b.tier, scoreFrom: x.row.points, scoreTo: to, change: round(to - x.row.points), votes: x.row.votes, reason: explain(x.was, x.is) });
  }
  const group = (name) => groupOf(steps.filter((x) => x.group === name));

  // The top of the board after the first runs, by position in the list: sites with the same score share a place, so
  // more than 100 can have one of the first 100. A site can also leave only because others passed it.
  const inTop = (m) => [...m].filter(([, p]) => p.position <= TOP).map(([url]) => url);
  const reasons = new Map(steps.map((x) => [x.url, x.reason]));
  const line = (url) => ({ url, from: today.get(url).position, to: soon.get(url).position, reason: scored(url) ? reasons.get(url) || null : null });
  const topToday = inTop(today);
  const leaves = topToday.filter((url) => soon.get(url).position > TOP).map(line).sort((a, b) => a.from - b.from);
  const enters = inTop(soon).filter((url) => !topToday.includes(url)).map(line).sort((a, b) => a.to - b.to);
  const passed = [...today].filter(([url, p]) => p.place != null && !scored(url)).map(([url, p]) => ({ places: Math.abs(p.place - soon.get(url).place), letter: p.tier !== soon.get(url).tier }));

  // A check that had been made and can not be made now keeps its points. Counted apart: with the library's median
  // instead, which is what a site's Code checks score shows then, some of them would seem to have changed.
  const failing = due.filter((x) => x.was?.some(([id, , made]) => made && x.is.some((r) => r[0] === id && !r[2])));
  const seeming = failing.filter((x) => ["same", "noise"].includes(sure.decisions.get(x.url).action) && !sure.decisions.get(x.url).firsts.length).map((x) => round(rowsTotal(x.is) - x.row.points));

  const decisions = [...sure.decisions.values()];
  const sds = sites.map((x) => x.wobble).filter((x) => x != null);
  return {
    at: now.toISOString(),
    settings: { minChange, holdAbove },
    library: { members: members.length, ranked: count([...today.values()], (p) => p.place != null), withoutStart: { sites: count(sites, (x) => x.row.seed == null), changed: count(steps, (x) => rows.get(x.url).seed == null) }, faceoffs: faceoffs.length },
    /** Where the breakdown behind each place was found (./basis.mjs findBasis; kept: the column). */
    basis: Object.fromEntries(["kept", "stored", "now", "guess", "unknown"].map((how) => [how, count(sites, (x) => x.how === how)])),
    /** Places that still rest on a guess: a check nobody could make yet. */
    stillGuess: count(sites, (x) => (first.decisions.get(x.url)?.rows ?? x.was)?.some((r) => !r[2])),
    stay: { nothingNew: sites.length - due.length, same: count(decisions, (d) => !d.firsts.length && d.action === "same"), noise: count(decisions, (d) => !d.firsts.length && d.action === "noise") },
    keptResult: { sites: failing.length, seemUp: count(seeming, (d) => d >= minChange), seemDown: count(seeming, (d) => d <= -minChange) },
    guess: group("guess"),
    changed: group("changed"),
    look: { ...group("look"), byPoints: HOLD_POINTS.map((limit) => ({ limit, up: count(decisions, (d) => d.change > limit), down: count(decisions, (d) => d.change < -limit) })) },
    top: { size: TOP, leave: leaves.length, leaveByOwnScore: count(leaves, (x) => scored(x.url)), leaves, enters },
    others: { sites: passed.length, medianPlaces: quantile(passed.map((o) => o.places), 0.5), maxPlaces: quantile(passed.map((o) => o.places), 1), letters: count(passed, (o) => o.letter), met: met.length },
    votes: { sites: count(steps, (x) => x.votes > 0), placedByVotes: count(steps, (x) => x.votes >= PROVISIONAL_VOTES) },
    wobble: {
      sites: sds.length,
      medianPoints: sds.length ? round(quantile(sds, 0.5), 2) : null,
      p90Points: sds.length ? round(quantile(sds, 0.9), 2) : null,
      // How many of those sites a second measurement of an unchanged page would carry past each band.
      falseMoves: WOBBLE_BANDS.map((band) => ({ band, sites: round(sds.reduce((s, sd) => s + beyond(band, sd), 0)) })),
    },
  };
}

const fmt = (x) => (x == null ? "none" : x.toLocaleString("en-US"));

/** The preview as short plain text. */
export function previewText(r) {
  const s = [];
  const numbers = (g) => {
    if (!g.sites) return;
    s.push(`  ${fmt(g.up)} up, ${fmt(g.down)} down${g.same ? `, ${fmt(g.same)} with the same score` : ""}. Points: median ${fmt(g.points.median)}, most ${fmt(g.points.max)}.`);
    s.push(`  Places: median ${fmt(g.places.median)}, 90% of them at most ${fmt(g.places.p90)}, most ${fmt(g.places.max)}. Letters that change: ${fmt(g.letters.up + g.letters.down)} (${fmt(g.letters.up)} up, ${fmt(g.letters.down)} down).`);
    s.push(`  The ${g.examples.length} that move most:`);
    for (const b of g.examples)
      s.push(
        `    ${b.from} -> ${b.to} (${b.tierFrom} -> ${b.tierTo}, score ${b.scoreFrom} -> ${b.scoreTo}${b.votes ? `, ${b.votes} vote${b.votes === 1 ? "" : "s"}` : ""})${b.waits ? " [after a second measurement]" : ""} ${b.url}`,
        `        ${b.reason || "the same result as the guess"}`
      );
  };
  const top = (x) => `    ${x.from} -> ${x.to} ${x.url}${x.reason ? ` (${x.reason})` : ""}`;
  s.push("PREVIEW ONLY. Nothing was changed, and the switch (RESEED_ON) is off.", "");
  s.push(`${fmt(r.library.ranked)} ranked sites, ${fmt(r.library.faceoffs)} people's votes. Every vote is kept; of the sites below ${fmt(r.votes.sites)} have votes, ${fmt(r.votes.placedByVotes)} the ${PROVISIONAL_VOTES} or more that place them.`);
  const { sites: without, changed } = r.library.withoutStart;
  if (without) s.push(`${fmt(without)} members came back to the library without a stored starting rating. A new score gives them one: ${fmt(changed)} of them are in the groups below.`);
  s.push(`Not moving: ${r.stay.nothingNew ? `${fmt(r.stay.nothingNew)} with nothing new, ` : ""}${fmt(r.stay.same)} with the same result, ${fmt(r.stay.noise)} less than ${r.settings.minChange} points apart. ${fmt(r.stillGuess)} places still rest on a guess for a check nobody could make yet; it stays.`);
  if (r.keptResult.sites) s.push(`${fmt(r.keptResult.sites)} have a check that worked before and can not be made now; it keeps its points. With the median instead, ${fmt(r.keptResult.seemUp)} would seem better and ${fmt(r.keptResult.seemDown)} worse.`);
  if (r.basis.unknown) s.push(`For ${fmt(r.basis.unknown)} the checks behind the place are not known, so only the whole score is compared.`);
  s.push("", `1. PLACED ON A GUESS AND MEASURED SINCE: ${fmt(r.guess.sites)}. Corrected in the first runs.`);
  numbers(r.guess);
  s.push("", `2. REALLY CHANGED: ${fmt(r.changed.sites)}. A better score counts at once; ${fmt(r.changed.waits)} lower ${r.changed.waits === 1 ? "one waits" : "ones wait"} for a second measurement (shown as if it agreed).`);
  numbers(r.changed);
  s.push("", `3. WAITING FOR A LOOK, changed by more than ${r.settings.holdAbove} points: ${fmt(r.look.sites)}${r.look.sites ? " (shown as if approved)" : ""}.`);
  numbers(r.look);
  s.push(`  With another limit: ${r.look.byPoints.map((h) => `${fmt(h.up + h.down)} above ${h.limit}`).join(", ")}.`);
  s.push("", `THE TOP ${r.top.size} after the first runs: ${fmt(r.top.leave)} of today's leave it, ${fmt(r.top.leaveByOwnScore)} by their own new score and ${fmt(r.top.leave - r.top.leaveByOwnScore)} because others pass them.`);
  if (r.top.leaves.length) s.push("  Leave:", ...r.top.leaves.map(top));
  if (r.top.enters.length) s.push("  Come in:", ...r.top.enters.map(top));
  s.push("", `Everyone else makes room: median ${fmt(r.others.medianPlaces)} places, most ${fmt(r.others.maxPlaces)}; ${fmt(r.others.letters)} letters change that way.${r.others.met ? ` ${fmt(r.others.met)} of them met one of the sites above in a vote, so their own rating follows a little.` : ""}`);
  s.push("", r.wobble.sites ? `Wobble (from the stored Lighthouse runs of ${fmt(r.wobble.sites)} sites): two measurements of an unchanged page differ by about ${r.wobble.medianPoints} points (median), ${r.wobble.p90Points} for the shakiest tenth.` : "Wobble: no stored Lighthouse runs to work it out from.");
  if (r.wobble.sites) s.push(`  Sites that would seem to change without changing: ${r.wobble.falseMoves.map((f) => `${fmt(f.sites)} at ${f.band} point${f.band === 1 ? "" : "s"}`).join(", ")}.`, "  The runs were made minutes apart, so the wobble between days is larger.");
  return s.join("\n");
}
