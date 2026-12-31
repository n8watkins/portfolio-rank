// The daily step that lets a fixed site climb: it reads the measurements that
// are newer than the ones a place was judged by, asks ./reseed.mjs what they
// change, and writes that. SWITCHED OFF: while RESEED_ON (./config.mjs) is
// false, reseedRun returns before its first read.
//
//   reseedRun      one run: at most RESEED_PER_RUN sites, the newest measurements first. lib/tiers-store.mjs dailyRun
//                  runs it after the newcomers and before the letters, so the letters follow in the same run
//   reseedState    what the last run did, and how many sites wait for a look (one row: the owner's alerts page)
//   waitingForLook, approveReseed, undoReseeds   for scripts/reseed.mjs, by hand
//
// What a run changes is one write transaction: it reads the ratings and the
// vote log, replays every vote (./reseed.mjs reseedRows) and writes what
// differs. A vote is one write transaction too (app/api/rank/route.ts), so it
// comes before, and is replayed, or after, and builds on the new ratings: none
// is lost and none is counted twice. A run that is cut off leaves nothing half
// done, and can be repeated.
//
// The whole vote log is replayed, as in a full rebuild: about 0.2 seconds for
// 10,000 votes.
import { checksReading } from "../fresh-facts.mjs";
import { checkPoints, checkShares } from "../check-points.mjs";
import { ensureFreshnessSchema, markForced } from "../freshness.mjs";
import { storedMs } from "../stored-time.mjs";
import { COLS, bucketOf, readTierMeta, rowOf } from "../tiers-db.mjs";
import { checkSources, loadFaceoffs } from "../tiers-store.mjs";
import { placingRating } from "../tiers.mjs";
import { basisRows, findBasis, parseBasis, rowsTotal } from "./basis.mjs";
import { RESEED_ASKS_PER_DAY, RESEED_EVERY_MS, RESEED_ON, RESEED_PER_RUN } from "./config.mjs";
import { reseedPlan, reseedRows, startOf } from "./reseed.mjs";

/** The row of tier_meta that says what the last run did. */
const STATE_KEY = "reseed";
/** Sites read, and rows written, in one request. */
const READ_PART = 100;
const WRITE_PART = 200;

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
 * the column) it is worked out (findBasis), once: the run that looks at the
 * site stores it. `basis` null means only the score is known.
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
  const rows = (await db.execute({ sql: `SELECT ${COLS.split(", ").map((c) => `t.${c}`).join(", ")}, t.basis, p.ai_rubric, ${TIMES} ${FROM} WHERE ${RANKED} AND t.url IN (${marks(urls)})`, args: urls })).rows;
  const sources = await checkSources(db, { urls });
  return rows.map((r) => ({
    ...readSite({ row: rowOf(r), basis: r.basis, grade: parse(r.ai_rubric), sources: sources.get(String(r.url)) ?? {}, times: timesOf(r) }, o),
    raw: r.basis ?? null,
  }));
}

/** Runs `work` in one write transaction: all of it lands or nothing does, and nobody writes in between. */
async function allOrNothing(db, work) {
  const tx = await db.transaction("write");
  try {
    const r = await work(tx);
    await tx.commit();
    return r;
  } finally {
    tx.close();
  }
}

/**
 * Every row a replay needs: the ones with votes, or whose only votes were taken back (their rating is not quite their
 * start any more), the members without a stored start (./reseed.mjs startOf), and `these`. url -> { row, basis }
 */
async function placesNow(tx, these, args) {
  const res = await tx.execute({ sql: `SELECT ${COLS}, basis FROM tier_ratings WHERE votes > 0 OR faceoffs > 0 OR mu <> seed OR (member = 1 AND seed IS NULL) OR ${these}`, args });
  return new Map(res.rows.map((r) => [String(r.url), { row: rowOf(r), basis: r.basis ?? null }]));
}
const rowsIn = (places) => new Map([...places].map(([url, p]) => [url, p.row]));

/** Writes a row's score, rating and basis. The daily run rewrites its letter (dirty). */
function rowStmt(r, basis, at) {
  const rating = placingRating(r);
  return {
    sql: `UPDATE tier_ratings SET points = ?, seed = ?, mu = ?, sigma = ?, rating = ?, bucket = ?, faceoffs = ?, votes = ?, wins = ?, basis = ?, dirty = 1, updated_at = ?
          WHERE url = ?`,
    args: [r.points, r.seed, r.mu, r.sigma, rating, bucketOf(rating), r.faceoffs, r.votes, r.wins, basis, at, r.url],
  };
}
async function writeAll(tx, stmts) {
  for (const part of chunk(stmts, WRITE_PART)) await tx.batch(part);
}

/** What is stored after a decision; `start` is the start its rating had until now (./reseed.mjs startOf). */
function nextBasis({ old, was, row, mark }, d, start, at) {
  const placed = d.points !== null && d.points !== row.points;
  const before = old?.was ?? (placed ? { at: old?.at ?? null, points: row.points, seed: start, rows: was } : null);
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

const MOVED = "json_valid(basis) AND json_extract(basis, '$.was.points') IS NOT NULL";
const LOOKING = "member = 1 AND json_valid(basis) AND json_extract(basis, '$.look.at') IS NOT NULL AND json_extract(basis, '$.look.ok') IS NULL";

/** What the last run did ({ at, looked, left, corrected, up, down, confirm, asked, look, skipped }), or null when none ever ran. */
export async function reseedState(db) {
  try {
    return parse((await db.execute({ sql: "SELECT v FROM tier_meta WHERE k = ?", args: [STATE_KEY] })).rows[0]?.v);
  } catch (e) {
    if (/no such table/i.test(String(e?.message ?? e))) return null;
    throw e;
  }
}

/**
 * Asks for the second measurement a drop waits for, as the admin's Re-measure
 * does (lib/freshness.mjs markForced): by itself Lighthouse comes back only
 * after 90 days, and a broken site would keep its place until then. Once for
 * each check that fell, not before a second result would count (so whatever
 * measures it next settles it), and for at most `limit` sites a day, the
 * longest wait first. A drop that waits for a look was measured twice already.
 * Returns how many were asked for.
 */
async function askAgain(db, now, limit) {
  const res = await db.execute("SELECT url, basis FROM tier_ratings WHERE member = 1 AND json_valid(basis) AND json_extract(basis, '$.lower') IS NOT NULL AND json_extract(basis, '$.look') IS NULL");
  const sites = res.rows.map((r) => ({ url: String(r.url), raw: r.basis, basis: JSON.parse(String(r.basis)) }));
  const checks = (x) => Object.values(x.basis.lower);
  const today = sites.filter((x) => checks(x).some(([, , asked]) => now - asked < RESEED_EVERY_MS)).length;
  const due = sites
    .map((x) => ({ ...x, since: Math.max(0, ...checks(x).filter((w) => !w[2]).map((w) => w[1])) }))
    .filter((x) => x.since > 0 && now - x.since >= RESEED_EVERY_MS)
    .sort((a, b) => a.since - b.since || (a.url < b.url ? -1 : 1))
    .slice(0, Math.max(0, limit - today));
  if (due.length) await ensureFreshnessSchema(db);
  for (const { url, raw, basis } of due) {
    const lower = Object.fromEntries(Object.entries(basis.lower).map(([id, w]) => [id, w[2] ? w : [w[0], w[1], now]]));
    await markForced(db, url, { now });
    await db.execute({ sql: "UPDATE tier_ratings SET basis = ? WHERE url = ? AND basis IS ?", args: [JSON.stringify({ ...basis, lower }), url, raw] });
  }
  return due.length;
}

/**
 * One run. Returns null while the switch is off, before any read; otherwise
 * the counts reseedState keeps, and `urls`, the sites whose score changed:
 *   corrected  got the first real result of a check that was a guess
 *   up, down   got a change of a check that had been made
 *   confirm    a lower score that waits for a second measurement
 *   asked      a second measurement asked for now (askAgain)
 *   look       sites that wait for somebody, in all
 *   skipped    something else wrote the site's score in between: the next run looks again
 *   left       still to look at, more than one run takes
 * @param {any} db
 * @param {{ now?: number, enabled?: boolean, limit?: number, asks?: number, log?: (line: string) => void }} [o]
 */
export async function reseedRun(db, { now = Date.now(), enabled = RESEED_ON, limit = RESEED_PER_RUN, asks = RESEED_ASKS_PER_DAY, log = () => {} } = {}) {
  if (!enabled) return null;
  const meta = await readTierMeta(db);
  if (!meta?.scoreRange || !meta?.medians) return null;
  const range = meta.scoreRange;
  const due = await dueSites(db);
  const read = [];
  for (const urls of chunk(due.slice(0, limit), READ_PART)) read.push(...(await readSites(db, urls, { medians: meta.medians, now: new Date(now) })));

  const at = new Date(now).toISOString();
  const { sites, decisions, urls } = await allOrNothing(db, async (tx) => {
    const places = await placesNow(tx, `url IN (${marks(read)})`, read.map((s) => s.url));
    // Judged by what was read a moment ago: a site that got another score or basis since waits for the next run.
    const sites = read.filter((s) => places.get(s.url)?.row.member === 1 && places.get(s.url).basis === s.raw && places.get(s.url).row.points === s.row.points);
    const { decisions, moves } = reseedPlan({ sites, rows: rowsIn(places), faceoffs: await loadFaceoffs(tx), range, now });
    const bases = new Map(sites.map((s) => [s.url, JSON.stringify(nextBasis(s, decisions.get(s.url), startOf(places.get(s.url).row, range), now))]));
    await writeAll(tx, [
      ...[...moves].map(([url, row]) => rowStmt(row, bases.get(url) ?? places.get(url).basis, at)),
      ...sites.filter((s) => !moves.has(s.url)).map((s) => ({ sql: "UPDATE tier_ratings SET basis = ? WHERE url = ?", args: [bases.get(s.url), s.url] })),
    ]);
    return { sites, decisions, urls: sites.filter((s) => moves.has(s.url) && moves.get(s.url).points !== s.row.points).map((s) => s.url) };
  });

  const count = (f) => [...decisions.values()].filter(f).length;
  const state = {
    at,
    looked: read.length,
    left: Math.max(0, due.length - limit),
    corrected: count((d) => d.firsts.length > 0),
    up: count((d) => d.action === "move" && d.change > 0),
    down: count((d) => d.action === "move" && d.change < 0),
    confirm: count((d) => d.action === "confirm"),
    asked: await askAgain(db, now, asks),
    look: Number((await db.execute(`SELECT COUNT(*) AS n FROM tier_ratings WHERE ${LOOKING}`)).rows[0].n),
    skipped: read.length - sites.length,
  };
  await db.execute({ sql: "INSERT OR REPLACE INTO tier_meta (k, v, at) VALUES (?, ?, ?)", args: [STATE_KEY, JSON.stringify(state), now] });
  log(
    `fixed sites: ${state.looked} looked at (${state.left} left), ${state.corrected} got a first result, ${state.up} up, ${state.down} down, ${state.confirm} wait for a second measurement (${state.asked} asked for), ${state.look} for a look, ${state.skipped} skipped`
  );
  return { ...state, urls };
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
 * site gets the score and the start its place came from before the step first
 * touched it, also one that is out of the library today, and all votes are
 * replayed over those. So every rating is what it was before the step, plus
 * the votes given since. Only makes sense with the switch off: the next run
 * would do it all again. Letters follow with the next daily run.
 * @param {any} db
 * @param {{ now?: number, apply?: boolean }} [o] without `apply` it only counts
 * @returns {Promise<{ sites: number, undone: number }>}
 */
export async function undoReseeds(db, { now = Date.now(), apply = false } = {}) {
  const meta = await readTierMeta(db);
  const sites = Number((await db.execute(`SELECT COUNT(*) AS n FROM tier_ratings WHERE ${MOVED}`)).rows[0].n);
  if (!apply || !meta?.scoreRange) return { sites, undone: 0 };
  // As many at a time as a run moves. Every part is a full replay, so a cut in between leaves only sites still to undo.
  const part = () =>
    allOrNothing(db, async (tx) => {
      const places = await placesNow(tx, `url IN (SELECT url FROM tier_ratings WHERE ${MOVED} LIMIT ?)`, [RESEED_PER_RUN]);
      const rows = rowsIn(places);
      const back = new Map();
      for (const [url, p] of places) {
        const was = parseBasis(p.basis)?.was;
        if (!was) continue;
        back.set(url, { ...p.row, points: was.points, seed: was.seed ?? null });
        p.basis = JSON.stringify({ at: was.at, rows: was.rows, seen: 0 });
      }
      const replayed = reseedRows({ rows: new Map([...rows, ...back]), faceoffs: await loadFaceoffs(tx), range: meta.scoreRange });
      await writeAll(tx, [...new Map([...back, ...replayed])].map(([url, row]) => rowStmt(row, places.get(url).basis, new Date(now).toISOString())));
      return back.size;
    });
  let undone = 0;
  for (let n = await part(); n > 0; n = await part()) undone += n;
  return { sites, undone };
}
