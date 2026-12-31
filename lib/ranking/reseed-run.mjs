// The daily step that lets a fixed site climb: it reads the measurements that
// are newer than the ones a place was judged by, asks ./reseed.mjs what they
// change, and writes that. SWITCHED OFF (RESEED_ON in ./config.mjs): while it is
// off worker/tiers.ts does not call it, and called anyway it returns before its
// first read.
//
//   reseedRun      one run: at most RESEED_PER_RUN sites, the newest measurements first. lib/tiers-store.mjs dailyRun
//                  runs it after the newcomers and before the letters, so the letters follow in the same run
//   reseedState    what the last run did, and how many sites wait for a look (one row: the owner's alerts page)
//   waitingForLook, approveReseed, undoReseeds   for scripts/reseed.mjs, by hand
//
// A vote is never lost. A vote reads and writes its two rows inside one write
// transaction (app/api/rank/route.ts), so it comes entirely before or after an
// UPDATE of this step. Before: the UPDATE only applies to the row as it was
// read (same votes, same time of the last write, same mean), so it changes
// nothing and the site is looked at again in the next run. After: the vote
// builds on the new rating.
//
// A run can stop anywhere and be repeated. Each site's score, rating and basis
// are one UPDATE, so a site is either done or untouched, and a site that is
// done has nothing newer to look at.
import { checksReading } from "../fresh-facts.mjs";
import { checkPoints, checkShares } from "../check-points.mjs";
import { storedMs } from "../stored-time.mjs";
import { COLS, bucketOf, readTierMeta, rowOf } from "../tiers-db.mjs";
import { checkSources, loadFaceoffs } from "../tiers-store.mjs";
import { placingRating } from "../tiers.mjs";
import { basisRows, findBasis, parseBasis, rowsTotal } from "./basis.mjs";
import { RESEED_ON, RESEED_PER_RUN } from "./config.mjs";
import { reseedPlan, reseedRows } from "./reseed.mjs";

/** The row of tier_meta that says what the last run did. */
const STATE_KEY = "reseed";
/** Sites read at a time, and updates written in one transaction. */
const READ_PART = 100;
const WRITE_PART = 50;

const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));
const marks = (xs) => xs.map(() => "?").join(",");
const parse = (v) => {
  try {
    const o = v == null || v === "" ? null : JSON.parse(String(v));
    return o && typeof o === "object" ? o : null;
  } catch {
    return null;
  }
};

/** Which measurement each check comes from. */
const SOURCE = {
  perfMobile: "psi",
  accessibility: "psi",
  seoBest: "psi",
  perfDesktop: "psiDesktop",
  shareText: "inspect",
  shareImage: "inspect",
  domain: "inspect",
  phone: "capture",
  projects: "facts",
  resume: "facts",
  github: "facts",
  contact: "facts",
  footer: "facts",
};

/**
 * One number for a set of measurement times: any new measurement changes it,
 * also one that is stored late, with a time before the newest.
 */
const markOf = (times) => Object.values(times).reduce((s, t) => s + t, 0);

/**
 * True when a site has something to look at: a measurement that was not judged
 * yet, an approval, or no basis. A place that was only just set (no `seen`)
 * has judged everything from before it.
 * @param {{ at?: any, seen?: any, ok?: any }} basis these three of the stored basis, nulls without one
 * @param {Record<string, number>} times
 */
function isDue({ at = null, seen = null, ok = null }, times) {
  const judged = seen != null ? Number(seen) === markOf(times) : at != null && Math.max(...Object.values(times)) <= Number(at);
  return !judged || Number(ok ?? 0) === 1;
}

/**
 * One site as the rules read it: the score and breakdown its place came from,
 * the breakdown now, and when each check was last made. The stored basis is
 * used while it adds up to the stored score; otherwise (a place from before
 * the column, a row written back by something else) it is worked out
 * (findBasis). `basis` null means only the score is known.
 * @param {{ row: any, basis?: any, grade: any, sources?: any, times: Record<string, number> }} site `basis`: the stored column; `times`: psi, psiDesktop, inspect, capture, facts, ms (0 without)
 * @param {{ medians: any, now: Date }} o
 */
export function readSite({ row, basis = null, grade, sources = {}, times }, { medians, now }) {
  const { facts = null, ...rest } = sources;
  const src = { ...rest, grade: checksReading(grade, facts, { now }) ?? grade };
  const year = now.getUTCFullYear();
  const kept = parseBasis(basis);
  const fits = kept !== null && (kept.rows === null || Math.abs(rowsTotal(kept.rows) - row.points) < 0.051);
  const found = fits ? { how: kept.rows ? "kept" : "unknown", rows: kept.rows, missing: [] } : findBasis(row.points, { sources: src, medians, stored: grade?.rank?.check, year });
  const at = { ...times, facts: times.facts || times.inspect };
  return {
    url: row.url,
    row,
    old: fits ? kept : null,
    how: found.how,
    missing: found.missing,
    was: found.rows,
    is: basisRows(checkPoints(checkShares({ ...src, year }), medians)),
    times: Object.fromEntries(Object.entries(SOURCE).map(([id, k]) => [id, at[k] ?? 0])),
    mark: markOf(times),
    due: !fits || isDue({ at: kept.at, seen: kept.seen, ok: kept.look?.ok }, times),
    movedAt: fits ? (kept.moved ?? null) : null,
    lower: fits ? (kept.lower ?? null) : null,
    look: fits ? (kept.look ?? null) : null,
  };
}

const TIMES = `COALESCE(a.at, 0) AS psi, COALESCE(b.at, 0) AS psi_desktop, COALESCE(c.at, 0) AS inspect, p.captured_at, p.facts_at`;
const FROM = `FROM tier_ratings t JOIN portfolios p ON p.url = t.url
  LEFT JOIN cache a ON a.k = 'psi:' || t.url LEFT JOIN cache b ON b.k = 'psi-desktop:' || t.url LEFT JOIN cache c ON c.k = 'inspect:' || t.url`;
const RANKED = "t.member = 1 AND t.seeded = 1 AND t.points IS NOT NULL";
const timesOf = (r) => ({ psi: Number(r.psi), psiDesktop: Number(r.psi_desktop), inspect: Number(r.inspect), capture: storedMs(r.captured_at) ?? 0, facts: storedMs(r.facts_at) ?? 0 });

/** The ranked sites with something to look at, the newest measurement first. */
async function dueSites(db) {
  const res = await db.execute(`SELECT t.url, ${TIMES}, json_extract(CASE WHEN json_valid(t.basis) THEN t.basis END, '$.at') AS set_at,
      json_extract(CASE WHEN json_valid(t.basis) THEN t.basis END, '$.seen') AS seen, json_extract(CASE WHEN json_valid(t.basis) THEN t.basis END, '$.look.ok') AS ok
    ${FROM} WHERE ${RANKED}`);
  return res.rows
    .filter((r) => isDue({ at: r.set_at, seen: r.seen, ok: r.ok }, timesOf(r)))
    .map((r) => ({ url: String(r.url), newest: Math.max(...Object.values(timesOf(r))) }))
    .sort((a, b) => b.newest - a.newest || (a.url < b.url ? -1 : 1))
    .map((r) => r.url);
}

/** The due sites read in full. The times come before the results, so a result stored in between is only looked at once more. */
async function readSites(db, urls, o) {
  const rows = (await db.execute({ sql: `SELECT ${COLS.split(", ").map((c) => `t.${c}`).join(", ")}, t.basis, t.updated_at, p.ai_rubric, ${TIMES} ${FROM} WHERE ${RANKED} AND t.url IN (${marks(urls)})`, args: urls })).rows;
  const sources = await checkSources(db, { urls });
  return rows.map((r) => ({
    ...readSite({ row: rowOf(r), basis: r.basis, grade: parse(r.ai_rubric), sources: sources.get(String(r.url)) ?? {}, times: timesOf(r) }, o),
    raw: { basis: r.basis ?? null, updated_at: r.updated_at ?? null },
  }));
}

/** Every row with votes: what a replay needs besides the sites' own. */
const votedRows = async (db) => new Map((await db.execute(`SELECT ${COLS} FROM tier_ratings WHERE votes > 0 OR faceoffs > 0`)).rows.map((r) => [String(r.url), rowOf(r)]));

/** What is stored after a decision. */
export function nextBasis({ old, was, row, mark }, d, at) {
  const placed = d.points !== null && d.points !== row.points;
  const before = old?.was ?? (placed ? { at: old?.at ?? null, points: row.points, rows: was } : null);
  const moved = d.action === "move" ? at : old?.moved;
  return {
    at: placed ? at : (old?.at ?? null),
    rows: d.rows,
    // A change that waits for tomorrow is looked at again without a newer measurement.
    seen: d.action === "today" ? 0 : mark,
    ...(moved ? { moved } : {}),
    ...(d.lower ? { lower: d.lower } : {}),
    ...(d.look ? { look: d.look } : {}),
    ...(before ? { was: before } : {}),
  };
}

/** Writes a site's new score and rating, only over the row that was read. The daily run rewrites its letter (dirty). */
function moveStmt({ row, raw }, next, basis, at) {
  const rating = placingRating(next);
  return {
    sql: `UPDATE tier_ratings SET points = ?, seed = ?, mu = ?, sigma = ?, rating = ?, bucket = ?, basis = ?, dirty = 1, updated_at = ?
          WHERE url = ? AND member = 1 AND votes = ? AND updated_at IS ? AND ABS(mu - ?) < 1e-9 AND basis IS ?`,
    args: [next.points, next.seed, next.mu, next.sigma, rating, bucketOf(rating), JSON.stringify(basis), at, row.url, row.votes, raw.updated_at, row.mu, raw.basis],
  };
}
/** Writes only what was looked at: the place stays. */
const seenStmt = ({ row, raw }, basis) => ({ sql: "UPDATE tier_ratings SET basis = ? WHERE url = ? AND basis IS ? AND ABS(points - ?) < 1e-9", args: [JSON.stringify(basis), row.url, raw.basis, row.points] });

/** Runs the statements in small transactions; the urls whose row was still as read. */
async function writeAll(db, writes) {
  const done = new Set();
  for (const part of chunk(writes, WRITE_PART)) {
    const res = await db.batch(part.map((w) => w.stmt), "write");
    res.forEach((r, i) => r.rowsAffected > 0 && done.add(part[i].url));
  }
  return done;
}

const LOOKING = "member = 1 AND json_valid(basis) AND json_extract(basis, '$.look.at') IS NOT NULL AND json_extract(basis, '$.look.ok') IS NULL";

/** What the last run did ({ at, looked, left, corrected, up, down, confirm, look, skipped }), or null when none ever ran. */
export async function reseedState(db) {
  try {
    return parse((await db.execute({ sql: "SELECT v FROM tier_meta WHERE k = ?", args: [STATE_KEY] })).rows[0]?.v);
  } catch (e) {
    if (/no such table/i.test(String(e?.message ?? e))) return null;
    throw e;
  }
}

/**
 * One run. Returns null while the switch is off, before any read; otherwise
 * the counts reseedState keeps, and `urls`, the sites whose score changed:
 *   corrected  got the first real result of a check that was a guess
 *   up, down   got a change of a check that had been made
 *   confirm    a lower score that waits for a second measurement
 *   look       sites that wait for somebody, in all
 *   skipped    a vote came in between: the next run looks again
 *   left       still to look at, more than one run takes
 * @param {any} db
 * @param {{ now?: number, enabled?: boolean, limit?: number, log?: (line: string) => void }} [o]
 */
export async function reseedRun(db, { now = Date.now(), enabled = RESEED_ON, limit = RESEED_PER_RUN, log = () => {} } = {}) {
  if (!enabled) return null;
  const meta = await readTierMeta(db);
  if (!meta?.scoreRange || !meta?.medians) return null;
  const due = await dueSites(db);
  const sites = [];
  for (const urls of chunk(due.slice(0, limit), READ_PART)) sites.push(...(await readSites(db, urls, { medians: meta.medians, now: new Date(now) })));
  // The rows before the vote log, and a site's own row as it was read above: that is the one the write is checked against.
  const rows = new Map([...(await votedRows(db)), ...sites.map((s) => [s.url, s.row])]);
  const { decisions, moves } = reseedPlan({ sites, rows, faceoffs: sites.length ? await loadFaceoffs(db) : [], range: meta.scoreRange, now, enabled });

  const at = new Date(now).toISOString();
  const writes = sites.map((s) => {
    const basis = nextBasis(s, decisions.get(s.url), now);
    return { url: s.url, stmt: moves.has(s.url) ? moveStmt(s, moves.get(s.url), basis, at) : seenStmt(s, basis) };
  });
  const done = await writeAll(db, writes);
  const count = (f) => sites.reduce((n, s) => n + (done.has(s.url) && f(decisions.get(s.url), s) ? 1 : 0), 0);
  const state = {
    at,
    looked: sites.length,
    left: Math.max(0, due.length - limit),
    corrected: count((d) => d.firsts.length > 0),
    up: count((d) => d.action === "move" && d.change > 0),
    down: count((d) => d.action === "move" && d.change < 0),
    confirm: count((d) => d.action === "confirm"),
    look: Number((await db.execute(`SELECT COUNT(*) AS n FROM tier_ratings WHERE ${LOOKING}`)).rows[0].n),
    skipped: sites.length - done.size,
  };
  await db.execute({ sql: "INSERT OR REPLACE INTO tier_meta (k, v, at) VALUES (?, ?, ?)", args: [STATE_KEY, JSON.stringify(state), now] });
  log(
    `fixed sites: ${state.looked} looked at (${state.left} left), ${state.corrected} got a first result, ${state.up} up, ${state.down} down, ${state.confirm} wait for a second measurement, ${state.look} for a look, ${state.skipped} skipped for a vote`
  );
  return { ...state, urls: [...moves.keys()].filter((u) => done.has(u)) };
}

/** The sites whose new score waits for somebody: { url, from, to, since }, the longest wait first. */
export async function waitingForLook(db, { limit = 50 } = {}) {
  const res = await db.execute({ sql: `SELECT url, points, basis FROM tier_ratings WHERE ${LOOKING} ORDER BY json_extract(basis, '$.look.at'), url LIMIT ?`, args: [limit] });
  return res.rows.map((r) => ({ r, look: parseBasis(r.basis)?.look })).filter((x) => x.look).map(({ r, look }) => ({ url: String(r.url), from: Number(r.points), to: Number(look.points), since: new Date(look.at).toISOString() }));
}

/** Somebody looked and said yes: the next run applies that score, if the site still has it. True when the site was waiting. */
export async function approveReseed(db, url) {
  const r = await db.execute({ sql: `UPDATE tier_ratings SET basis = json_set(basis, '$.look.ok', 1) WHERE url = ? AND ${LOOKING}`, args: [url] });
  return r.rowsAffected > 0;
}

/**
 * Takes back everything the step ever did (since the last full rebuild): each
 * site gets the score its place came from before the step first touched it,
 * under all the votes it has now (one that had no stored start keeps a start,
 * from that score). The same guard as a run, so it can be
 * repeated until `skipped` is 0. Only makes sense with the switch off: the next
 * run would do it all again. Letters follow with the next daily run.
 * @param {any} db
 * @param {{ now?: number, apply?: boolean }} [o] without `apply` it only counts
 * @returns {Promise<{ sites: number, undone: number, skipped: number }>}
 */
export async function undoReseeds(db, { now = Date.now(), apply = false } = {}) {
  const meta = await readTierMeta(db);
  const found = (await db.execute(`SELECT ${COLS}, basis, updated_at FROM tier_ratings WHERE json_valid(basis) AND json_extract(basis, '$.was.points') IS NOT NULL`)).rows;
  const sites = found.map((r) => ({ url: String(r.url), row: rowOf(r), raw: { basis: r.basis, updated_at: r.updated_at ?? null }, before: parseBasis(r.basis)?.was })).filter((s) => s.before && s.row.member === 1);
  if (!apply || !sites.length || !meta?.scoreRange) return { sites: sites.length, undone: 0, skipped: 0 };
  const rows = new Map([...(await votedRows(db)), ...sites.map((s) => [s.url, s.row])]);
  const back = reseedRows({ rows, faceoffs: await loadFaceoffs(db), scores: new Map(sites.map((s) => [s.url, s.before.points])), range: meta.scoreRange });
  const at = new Date(now).toISOString();
  const writes = sites.filter((s) => back.has(s.url)).map((s) => ({ url: s.url, stmt: moveStmt(s, back.get(s.url), { at: s.before.at, rows: s.before.rows, seen: 0 }, at) }));
  const done = await writeAll(db, writes);
  return { sites: sites.length, undone: done.size, skipped: writes.length - done.size };
}
