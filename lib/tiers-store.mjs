// The full rebuild of tiers by ELO (lib/tiers.mjs), and placing one site:
//
//   refreshTiers   the whole library, from scratch: points from automated
//                  checks (lib/check-points.mjs, saved data only), a starting
//                  rating from each member's place by points, every
//                  real face-off replayed on top (lib/tiers-rating.mjs), all
//                  written into tier_ratings (lib/tiers-db.mjs), then the
//                  cutoffs and each Gemini grade's `rank` = { tier, elo, faceoffs,
//                  votes, top, place, of, provisional, seeded, points, check }.
//                  By hand, and by itself only with no tier data yet (worker/tiers.ts)
//                  (scripts/refresh-tiers.mjs); day to day, votes and the daily
//                  run (dailyRun) keep it current without it.
//   rankFromCode   one site as soon as it is measured (pipeline/capture.mjs, after
//                  a stored capture): its Starting rank from the Code checks
//                  score, from a few reads by key. No Gemini grade needed.
//   dailyRun       once a day (worker/tiers.ts): members measured since that have
//                  no Starting rank yet get one (seedNewcomers), then the
//                  cutoffs and the letters that changed (lib/tiers-db.mjs dailyTiers).
//   rankForWrite   one new Gemini grade, as it is written (the nightly grader, the
//                  judge script): its site's row and rank, from a few reads by key.
//                  A site that already has a Starting rank keeps it; "not a
//                  portfolio" takes it out of the order.
//   placeGrade     a visitor's report: its rank from its site's row or its points.
//
// The library (owner, 2026-11-22: "the starting rank you get is based off of
// clear verifiable code measurements"; libraryMember): a listed site that is
// not hidden and not graded "not a portfolio", which Gemini graded "a
// portfolio", or which has a good capture with measured facts and at least
// STRONG_SIGNALS of the six portfolio signals (or the owner kept it). Gemini's
// grade never sets the order: the starting rating comes from the Code checks
// score alone (lib/tiers.mjs seedFromScore).
//
// No AI request anywhere.
import { LISTED_NOT_DOWN, NOT_PORTFOLIO } from "../pipeline/roster.mjs";
import { hostNotPortfolio } from "../pipeline/junk-rules.mjs";
import { hiddenWhereOf } from "./hidden.mjs";
import { GEMINI_SAYS_PORTFOLIO_SQL, geminiAnswered } from "../pipeline/rubric.mjs";
import { SIGNAL_NAMES, STRONG_SIGNALS } from "../pipeline/portfolio-guard.mjs";
import { readVoteComparisons } from "./ranking/vote-log.mjs";
import { LADDER_VERSION, SEED_FROM_CHECKS, TIERS, entryOf, placingRating, scoreRange, seedFromScore, storedRank } from "./tiers.mjs";
import { COLS, bucketOf, computeCutoffs, dailyTiers, ensureTierSchema, readSiteRow, readTierMeta, rowOf, standingOf, writeTierMeta } from "./tiers-db.mjs";
import { rateFaceoffs } from "./tiers-rating.mjs";
import { gradeKey } from "./grade-score.mjs";
import { basisRows, packBasis, parseBasis } from "./ranking/basis.mjs";
import { checkPoints, checkShares, libraryMedians } from "./check-points.mjs";
import { checksReading } from "./fresh-facts.mjs";
import { CAPTURED_BEFORE_CHECK_SQL, storedCaptureBlocked } from "./reviews/stored-capture.mjs";
import { KEEP_ROW_SQL } from "./reviews/keep.mjs";
import { storedMs } from "./stored-time.mjs";
import { ownerMarks } from "./ownership/same-site.mjs";

/** Reports of "Grade my portfolio" given a rank per refresh (the backlog clears over a few hours). */
export const JOBS_PER_REFRESH = 500;

const parse = (v) => {
  if (v == null || v === "") return null;
  if (typeof v === "object") return v;
  try {
    const o = JSON.parse(String(v));
    return o && typeof o === "object" ? o : null;
  } catch {
    return null;
  }
};
const noTable = (e) => /no such table/i.test(String(e?.message ?? e));

const RANK_FIELDS = ["tier", "elo", "faceoffs", "votes", "top", "place", "of", "provisional", "seeded", "points"];
const sameRank = (a, b) =>
  (a == null && b == null) ||
  (a != null && b != null && RANK_FIELDS.every((f) => (a[f] ?? null) === (b[f] ?? null)) && JSON.stringify(a.check ?? null) === JSON.stringify(b.check ?? null));

/** The points breakdown as stored with a rank: [item, points, measured (1/0)] rows, in CHECK_ITEMS order. */
const packCheck = (pts) => (pts ? pts.items.map((i) => [i.id, i.points, i.measured ? 1 : 0]) : null);

/**
 * Gemini answered (any rubric version, pipeline/rubric.mjs geminiAnswered: the letter of an older grade is never
 * read, only whether one is stored), and its answer (or a verdict on top of it) is "a portfolio".
 */
export const geminiYes = (g) => geminiAnswered(g) && g.is_portfolio !== false;
/** The stored grade says "not a portfolio": Gemini's answer as the Removal rule acted on it, or the owner's verdict. */
export const saysNotPortfolio = (g) => Boolean(g && typeof g === "object" && !g.error && g.is_portfolio === false);
const usable = geminiYes;

/**
 * The site waits for its one fresh Gemini grade (lib/reviews/store.mjs FRESH_GRADE_DUE: the owner undid a
 * removal whose grade was made on an unchecked capture, or kept a site for a fresh grade): out of the tiers
 * until that grade, as before this rule. Spelled here, not imported, as the review queue imports this module.
 */
const freshGradeWaits = (g) => Boolean(g && typeof g === "object" && (g.error === "fresh_grade_due" || g.fresh_grade === "due"));

/** SQL (never NULL): the portfolios row aliased `p` has a Gemini grade that says "a portfolio" (geminiYes). */
export const GEMINI_YES_SQL = (p) =>
  GEMINI_SAYS_PORTFOLIO_SQL(`${p}.ai_rubric`);
/**
 * SQL (never NULL) for the portfolios row aliased `p`: its profile is a real one, for search engines
 * (lib/profile-seo.ts indexable), the sitemap (lib/sitemap-profiles.mjs), the printable report and the
 * blog's fact sheets. With no model running (all Gemini budgets at zero), this is a code test: listed and
 * not down, shown on PortfolioRank (lib/hidden.mjs HIDDEN_WHERE: a failed recapture, a rate-limited one
 * included, counts only while the health check is not "live", so a site that is shown stays indexed), a
 * stored screenshot and a ranked library member (tier_ratings.member, kept by the daily run with
 * libraryMember). A Gemini "yes" still counts as before, and a Gemini "not a portfolio" on record still
 * excludes the site. `tiers` false: the tier table does not exist yet. Every reader also applies
 * addressNotPortfolio (the address rule's hosts), which SQL does not.
 */
export const IN_LIBRARY_SQL = (p, { tiers = true } = {}) =>
  `(NOT ${NOT_PORTFOLIO(p)} AND (${GEMINI_YES_SQL(p)} OR (${LISTED_NOT_DOWN(p)} AND NOT (${hiddenWhereOf(p)}) AND ${p}.shot_key IS NOT NULL AND ${
    tiers ? `EXISTS (SELECT 1 FROM tier_ratings lm WHERE lm.url = ${p}.url AND lm.member = 1)` : "0"
  })))`;

/** Whether the tier table exists (it is made by the tier runs, not by lib/schema.mjs). */
export async function hasTierTable(db) {
  return (await db.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'tier_ratings'")).rows.length > 0;
}

/** IN_LIBRARY_SQL for one address: whether its profile is indexable, listed in the sitemap and has a printable report. */
export async function inLibrary(db, url) {
  const tiers = await hasTierTable(db);
  const r = await db.execute({ sql: `SELECT ${IN_LIBRARY_SQL("p", { tiers })} AS ok, p.url, p.final_url FROM portfolios p WHERE p.url = ?`, args: [url] });
  const row = r.rows[0];
  return Number(row?.ok ?? 0) === 1 && !addressNotPortfolio(row);
}

/**
 * The address rule's hosts (pipeline/junk-rules.mjs hostNotPortfolio: a code host, Substack, Medium,
 * Linktree or another link-in-bio page) on the listed address or the stored final one: never a profile
 * search engines see, whether its removal is held for the owner or not. A site on its own subdomain of a
 * hosting place (name.github.io) is not caught.
 */
export const addressNotPortfolio = (row) =>
  hostNotPortfolio(String(row?.url ?? "")) || (row?.final_url != null && hostNotPortfolio(String(row.final_url)));

/** SQL: the row's portfolio signals count, the capture's facts first, else the health check's (signalScore). */
export const SIGNALS_SQL = (p) =>
  `COALESCE(CASE WHEN json_valid(${p}.facts) THEN CAST(json_extract(${p}.facts, '$.signals.score') AS INTEGER) END,
    CASE WHEN json_valid(${p}.signals) THEN CAST(json_extract(${p}.signals, '$.score') AS INTEGER) END, 0)`;

/**
 * How many of the six code-measured portfolio signals a site has
 * (pipeline/signals.mjs): the capture's facts, else the health check's
 * (as lib/reviews/door.mjs signalsOf reads them). Null when never measured.
 */
export function signalScore(facts, rowSignals) {
  const s = parse(facts)?.signals ?? parse(rowSignals);
  if (!s || typeof s !== "object") return null;
  const n = Number(s.score ?? SIGNAL_NAMES.filter((k) => s[k] === true).length);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Whether a site is a library member, and why (owner, 2026-11-22): "gemini"
 * (Gemini said it is a portfolio: every member before this rule), "signals"
 * (a good capture with measured facts and at least STRONG_SIGNALS of the six
 * portfolio signals), "owner" (a good measured capture the owner decided to
 * keep), or null. Never a member: a site off the list or hidden (`listed`
 * false), or one graded "not a portfolio". A measured site with fewer signals
 * and no Gemini answer is not ranked yet: Gemini's "yes" or the owner's
 * verdict ranks it later. Pure.
 * @param {{ listed: boolean, grade?: any, goodCapture?: boolean, measured?: boolean, signals?: number | null, ownerKeeps?: boolean }} site
 * @returns {"gemini" | "signals" | "owner" | null}
 */
export function libraryMember({ listed, grade = null, goodCapture = false, measured = false, signals = null, ownerKeeps = false }) {
  if (!listed || saysNotPortfolio(grade) || freshGradeWaits(grade)) return null;
  if (geminiYes(grade)) return "gemini";
  if (!goodCapture || !measured) return null;
  if ((signals ?? 0) >= STRONG_SIGNALS) return "signals";
  return ownerKeeps ? "owner" : null;
}

/**
 * Whether a portfolios row (status, shot_key, captured_at, facts, and
 * page_text and gate_meta for a capture from before the capture checked its
 * screen) holds a good capture: stored live with its screenshot, and showing
 * the site (lib/reviews/stored-capture.mjs storedCaptureBlocked).
 */
export function goodCapture(row) {
  if (String(row?.status ?? "") !== "live" || row?.shot_key == null) return false;
  return !storedCaptureBlocked({ page_text: row.page_text ?? null, facts: row.facts, meta: row.gate_meta ?? null, captured_at: row.captured_at });
}

/**
 * What the owner decided, for the row aliased `p`: `keeps`, SQL for his decision to keep the site
 * (lib/reviews/keep.mjs), "0" before the review table exists; `isRemoved(url)`, a verified owner removed the
 * site under any spelling of its address (lib/ownership/same-site.mjs, as #268), which counts at once,
 * before the site leaves the list.
 */
async function ownerSql(db) {
  const [have, marks] = await Promise.all([
    rowsOf(db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'status_reviews'"),
    ownerMarks(db, { fresh: true }),
  ]);
  return {
    keeps: have.length ? `EXISTS (SELECT 1 FROM status_reviews k WHERE k.url = p.url AND ${KEEP_ROW_SQL("k")})` : "0",
    isRemoved: marks.isRemoved,
  };
}

/**
 * The portfolios columns libraryMember reads, for the row aliased `p`; the page text only where
 * storedCaptureBlocked needs it. `listed`: on the list and not down (an owner's removal is checked in
 * memberOfRow).
 */
const MEMBER_COLS = (o) => {
  const gate = `(${CAPTURED_BEFORE_CHECK_SQL("p")} AND NOT ${GEMINI_YES_SQL("p")})`;
  return `p.url, p.ai_rubric, p.facts, p.signals, p.status, p.shot_key, p.captured_at,
    CASE WHEN ${gate} THEN p.page_text END AS page_text, CASE WHEN ${gate} THEN p.meta END AS gate_meta,
    (${LISTED_NOT_DOWN("p")}) AS listed, ${o.keeps} AS owner_keeps`;
};

/** A row read with MEMBER_COLS, as libraryMember's answer; `o` is ownerSql's. */
function memberOfRow(r, grade, o) {
  const facts = parse(r.facts);
  return libraryMember({
    listed: Number(r.listed) === 1 && !o.isRemoved(String(r.url)),
    grade,
    goodCapture: goodCapture(r),
    measured: Boolean(facts),
    signals: signalScore(facts, r.signals),
    ownerKeeps: Number(r.owner_keeps) === 1,
  });
}

/** Rows of a query, or none when its table doesn't exist yet. */
async function rowsOf(db, stmt) {
  try {
    return (await db.execute(stmt)).rows;
  } catch (e) {
    if (noTable(e)) return [];
    throw e;
  }
}

/**
 * Every face-off that counts (lib/tiers-rating.mjs): people's votes from the
 * vote log, read as it is. Never a practice vote, never a vote of the retired
 * AI judge, and no other table (lib/ranking/vote-log.mjs).
 */
export async function loadFaceoffs(db) {
  const votes = await readVoteComparisons(db).catch((e) => {
    if (noTable(e)) return [];
    throw e;
  });
  return votes ?? [];
}

/** When each site was first graded (the oldest grade in rubric_history), ms. */
async function firstGraded(db) {
  const out = new Map();
  for (const r of await rowsOf(db, "SELECT url, MIN(judged_at) AS at FROM rubric_history GROUP BY url")) {
    const at = Date.parse(String(r.at ?? ""));
    if (Number.isFinite(at)) out.set(String(r.url), at);
  }
  return out;
}

/**
 * The saved check data of every site, or of one (`only`): Lighthouse on
 * mobile and desktop and the polish fetch (cache rows), the capture's
 * diagnostics (portfolios.meta) and the newest measured facts
 * (portfolios.facts). url -> { psi, psiDesktop, inspect, meta, facts }.
 * With `urls`, only those sites (reads by key, in chunks).
 * @param {any} db
 * @param {{ only?: string | null, urls?: string[] | null }} [opts]
 * @returns {Promise<Map<string, { psi: any, psiDesktop: any, inspect: any, meta: any, facts: any }>>}
 */
export async function checkSources(db, { only = null, urls = null } = {}) {
  const out = new Map();
  const of = (url) => {
    if (!out.has(url)) out.set(url, { psi: null, psiDesktop: null, inspect: null, meta: null, facts: null });
    return out.get(url);
  };
  const captured = "(meta IS NOT NULL OR facts IS NOT NULL)";
  const kinds = ["psi", "psi-desktop", "inspect"];
  let cache;
  let metas;
  if (urls) {
    cache = [];
    metas = [];
    for (const part of chunk([...new Set(urls)], 100)) {
      const keys = part.flatMap((u) => kinds.map((k) => `${k}:${u}`));
      const marks = (n) => Array.from({ length: n }, () => "?").join(",");
      const [c, m] = await Promise.all([
        rowsOf(db, { sql: `SELECT k, v FROM cache WHERE k IN (${marks(keys.length)})`, args: keys }),
        rowsOf(db, { sql: `SELECT url, meta, facts FROM portfolios WHERE url IN (${marks(part.length)}) AND ${captured}`, args: part }),
      ]);
      cache.push(...c);
      metas.push(...m);
    }
  } else {
    const range = (p) => (only ? { sql: "k = ?", args: [`${p}:${only}`] } : { sql: "(k >= ? AND k < ?)", args: [`${p}:`, `${p};`] });
    const parts = kinds.map(range);
    [cache, metas] = await Promise.all([
      rowsOf(db, { sql: `SELECT k, v FROM cache WHERE ${parts.map((p) => p.sql).join(" OR ")}`, args: parts.flatMap((p) => p.args) }),
      rowsOf(db, only ? { sql: `SELECT url, meta, facts FROM portfolios WHERE url = ? AND ${captured}`, args: [only] } : `SELECT url, meta, facts FROM portfolios WHERE ${captured}`),
    ]);
  }
  for (const r of cache) {
    const k = String(r.k);
    const v = parse(r.v);
    if (k.startsWith("psi-desktop:")) of(k.slice(12)).psiDesktop = v;
    else if (k.startsWith("psi:")) of(k.slice(4)).psi = v;
    else if (k.startsWith("inspect:")) of(k.slice(8)).inspect = v;
  }
  for (const r of metas) {
    const s = of(String(r.url));
    s.meta = parse(r.meta);
    s.facts = parse(r.facts);
  }
  return out;
}

/**
 * A site's Code checks score, from its saved check data and what the checks
 * read (lib/fresh-facts.mjs checksReading: its Gemini grade with the newest
 * measured facts, or, ungraded, its measured facts alone). `grade` is the
 * stored grade as it is, or null; `sources.facts` the newest measured facts;
 * `medians` the library's (tier meta).
 * @param {any} grade
 * @param {any} [sources]
 * @param {any} [medians]
 * @param {Date} [now]
 */
export function pointsOf(grade, sources = {}, medians = null, now = new Date()) {
  const { facts, ...rest } = sources;
  const read = checksReading(grade, facts, { now }) ?? grade;
  return checkPoints(checkShares({ ...rest, grade: read, year: now.getUTCFullYear() }), medians ?? libraryMedians([]));
}

/**
 * When a site entered the library, ms: what equal points and equal ratings
 * are split by (earliest first). The oldest of its first grade (history and
 * the current one) and the date already stored with its rank; for a site
 * that has neither, the date of its capture (it is measured at capture time).
 */
function firstOf(url, grade, first, stored = new Map(), capturedAt = null) {
  const judged = Date.parse(String(grade?.judged_at ?? ""));
  const at = [first.get(url), Number.isFinite(judged) ? judged : null, stored.get(url)].filter((x) => typeof x === "number" && Number.isFinite(x));
  return at.length ? Math.min(...at) : storedMs(capturedAt);
}

/** The date each site entered the library, as stored with its rank (tier_ratings.first), ms. */
async function storedFirst(db) {
  const out = new Map();
  for (const r of await rowsOf(db, "SELECT url, first FROM tier_ratings WHERE first IS NOT NULL")) out.set(String(r.url), Number(r.first));
  return out;
}

/**
 * Every site with a grade or measured facts, with whether it is a library
 * member (libraryMember) and its entry in the order: { rows: [{ url, grade,
 * raw, member, why, entry, points }], ratings, medians }. Members get points
 * from automated checks and a starting rating from their place by points;
 * then every real face-off is replayed.
 */
export async function loadGrades(db, { now = new Date() } = {}) {
  const o = await ownerSql(db);
  const [res, faceoffs, first, stored, sources] = await Promise.all([
    db.execute(
      `SELECT ${MEMBER_COLS(o)} FROM portfolios p
       WHERE (p.ai_rubric IS NOT NULL AND json_valid(p.ai_rubric)) OR (p.facts IS NOT NULL AND json_valid(p.facts))`
    ),
    loadFaceoffs(db),
    firstGraded(db),
    storedFirst(db),
    checkSources(db),
  ]);
  const year = now.getUTCFullYear();
  const rows = res.rows.map((r) => {
    const raw = r.ai_rubric == null ? null : String(r.ai_rubric);
    const grade = parse(raw);
    const url = String(r.url);
    const why = memberOfRow(r, grade, o);
    const member = why != null;
    // The code items (resume, GitHub, contact, own domain, project links, footer year) from the newest measured facts.
    const { facts, ...src } = sources.get(url) ?? {};
    const read = member ? (checksReading(grade, facts ?? r.facts, { now }) ?? grade) : grade;
    const shares = member ? checkShares({ ...src, grade: read, year }) : null;
    return { url, grade, raw, member, why, shares, key: gradeKey(read), first: firstOf(url, grade, first, stored, r.captured_at) };
  });
  const members = rows.filter((r) => r.member);
  const medians = libraryMedians(members.map((r) => r.shares));
  for (const r of members) r.points = checkPoints(r.shares, medians);
  // Starting ratings straight from the code score, between the library's lowest and highest (never Gemini): equal scores start equal.
  const range = scoreRange(members.map((r) => r.points.total));
  const seeds = new Map();
  if (SEED_FROM_CHECKS) for (const r of members) seeds.set(r.url, seedFromScore(r.points.total, range));
  const ratings = rateFaceoffs(faceoffs, { seeds });
  for (const r of rows) {
    const x = ratings.get(r.url);
    r.entry = entryOf({ url: r.url, mu: x?.mu, sigma: x?.sigma, faceoffs: x?.faceoffs, wins: x?.won ?? 0, votes: x ? x.wins + x.losses : 0, first: r.first, key: r.key, seeded: seeds.has(r.url), points: r.points?.total ?? null, seed: seeds.get(r.url)?.mu ?? null });
  }
  return { rows, ratings, medians, seeded: seeds, range };
}

/**
 * A newcomer's starting rating from its code score, on the scale of the last
 * rebuild (meta.scoreRange, the library's lowest and highest score; before
 * this rule, the ends of meta.pointsHist).
 */
function seedFromPoints(points, meta) {
  const hist = meta?.pointsHist ?? [];
  const range = meta?.scoreRange ?? (hist.length ? { lo: hist[hist.length - 1][0], hi: hist[0][0] + 1 } : null);
  return seedFromScore(points, range);
}

/**
 * A newcomer's row (a site measured or graded, not yet in the library, or a
 * visitor's site): a listed site's own row when it has a starting rank
 * already; otherwise a starting rank from its Code checks score (pointsOf:
 * its grade or, ungraded, its measured facts; the library's medians for what
 * is not measured), keeping any face-offs it has. The caller has decided it
 * may join (libraryMember, or a usable visitor grade).
 */
function newcomer(meta, row, grade, sources = {}, now = new Date()) {
  if (row?.seeded === 1 || !SEED_FROM_CHECKS) return { row, points: null };
  const points = pointsOf(grade, sources, meta?.medians, now);
  const seed = seedFromPoints(points.total, meta);
  const base = row ?? rowOf(null, "");
  // With face-offs already (a site voted on before it joined): its own rating, from a fresh start.
  const rated = base.votes > 0 ? { mu: base.mu, sigma: base.sigma } : seed;
  return { row: { ...base, ...rated, seed: seed.mu, member: 1, seeded: 1, points: points.total, basis: packBasis(points, now.getTime()), gkey: gradeKey(checksReading(grade, sources.facts, { now })), first: base.first ?? now.getTime() }, points };
}

/** The stored rank of a standing (lib/tiers-db.mjs standingOf), with the points breakdown when there is one. */
const rankFrom = (s, points) => ({ ...storedRank({ ...s, ranked: s.of }), ...(points ? { check: packCheck(points) } : {}) });

/**
 * A Gemini grade about to be written for `url`, with its rank (and the
 * site's row in tier_ratings): a few reads by primary key and the daily meta,
 * no scan. A site that already has a Starting rank (from the code checks, at
 * capture) keeps it: a grade never moves the order. A site without one gets
 * it now from its Code checks score; one taken out before comes back as it
 * was. It is a member only when the membership rule accepts the site
 * (libraryMember: not delisted, down or removed by its owner); otherwise its
 * row is kept for the day it is accepted. A grade that is not Gemini's "yes"
 * is returned without a rank: "not a portfolio" and the marker waiting for a
 * fresh grade take the site out of the order; an error answer takes out only
 * a site the code checks alone do not make a member (the Removal rule decides
 * the rest, lib/reviews/door.mjs).
 */
export async function rankForWrite(db, rubric, { url = "", now = Date.now() } = {}) {
  if (!rubric || typeof rubric !== "object") return rubric;
  const { rank: _old, ...grade } = rubric;
  void _old;
  await ensureTierSchema(db);
  if (!usable(grade)) {
    const keep = url && grade.error && !freshGradeWaits(grade) ? await memberNow(db, url, grade) : null;
    if (url && !keep) await db.execute({ sql: "UPDATE tier_ratings SET member = 0, dirty = 1 WHERE url = ? AND member = 1", args: [url] });
    return grade;
  }
  const [meta, current, sources, accepted] = await Promise.all([
    readTierMeta(db),
    url ? readSiteRow(db, url) : null,
    url ? checkSources(db, { only: url }).then((m) => m.get(url) ?? {}) : {},
    url ? memberNow(db, url, grade) : "gemini",
  ]);
  const { row, points } = newcomer(meta, current?.fresh ? null : current, grade, sources, new Date(now));
  const me = row ?? current;
  // A member when the rule accepts it (a site taken out before comes back with its rating); else its row waits.
  const member = accepted ? 1 : 0;
  if (url && me) await upsertMember(db, { ...me, url, member }, new Date(now).toISOString(), { dirty: points || me.member !== member ? 1 : 0 });
  return { ...grade, rank: rankFrom(standingOf({ ...me, url: url || me.url, member }, meta), points) };
}

/**
 * Writes a member's whole row (the rebuild, a new member); the rating's
 * bucket and the histogram follow. `dirty` marks a new member for the next
 * daily run, which writes its letter (lib/tiers-db.mjs dailyTiers). `r.basis`
 * is what the place came from, given when it is set now; without it the
 * stored one stays.
 */
function memberStmt(r, at, { dirty = 0 } = {}) {
  const rating = placingRating(r);
  return {
    sql: `INSERT INTO tier_ratings (url, mu, sigma, rating, bucket, faceoffs, votes, wins, member, seeded, points, gkey, first, seed, tier, dirty, updated_at, basis)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(url) DO UPDATE SET mu = excluded.mu, sigma = excluded.sigma, rating = excluded.rating, bucket = excluded.bucket,
            faceoffs = excluded.faceoffs, votes = excluded.votes, wins = excluded.wins, member = excluded.member, seeded = excluded.seeded,
            points = excluded.points, gkey = excluded.gkey, first = excluded.first, seed = excluded.seed, tier = excluded.tier, dirty = MAX(tier_ratings.dirty, excluded.dirty),
            updated_at = excluded.updated_at, basis = COALESCE(excluded.basis, tier_ratings.basis)`,
    args: [r.url, r.mu, r.sigma, rating, bucketOf(rating), r.faceoffs ?? 0, r.votes ?? 0, r.wins ?? 0, r.member ? 1 : 0, r.seeded ? 1 : 0, r.points ?? null, r.gkey ?? null, r.first ?? null, r.seed ?? null, r.tier ?? null, dirty ? 1 : 0, at, r.basis ?? null],
  };
}
const upsertMember = (db, r, at, opts) => db.execute(memberStmt(r, at, opts));

/** Sites a daily run gives a Starting rank at most (the first run after this rule takes the backlog of about 160). */
export const NEWCOMERS_PER_RUN = 300;

/**
 * Listed sites that may be library members and are not: never ranked, or
 * ranked once and taken out since (delisted, down, a grade that was not an
 * answer). Not removed by their owner, not graded "not a portfolio", not
 * waiting for a fresh grade, and with a Gemini "yes", or a live capture with
 * facts and STRONG_SIGNALS or more signals or the owner's decision to keep
 * them. One indexed read for `only`; otherwise one pass over the list (the
 * daily run, never a visitor's request). libraryMember decides each one
 * first, then at most `limit` of the accepted rows are returned, so rows the
 * rule turns down (a blocked stored capture, an owner's removal) never take
 * the newcomers' places. Each returned row carries ownerSql's `o`.
 */
async function joinable(db, { only = null, limit = NEWCOMERS_PER_RUN } = {}) {
  const o = await ownerSql(db);
  const rows = await rowsOf(db, {
    sql: `SELECT ${MEMBER_COLS(o)} FROM portfolios p
          WHERE ${LISTED_NOT_DOWN("p")} AND NOT ${NOT_PORTFOLIO("p")}
            AND NOT (CASE WHEN json_valid(p.ai_rubric) THEN COALESCE(json_extract(p.ai_rubric, '$.error') = 'fresh_grade_due' OR json_extract(p.ai_rubric, '$.fresh_grade') = 'due', 0) ELSE 0 END)
            AND NOT EXISTS (SELECT 1 FROM tier_ratings t WHERE t.url = p.url AND t.seeded = 1 AND t.member = 1)
            AND (${GEMINI_YES_SQL("p")}
              OR (p.status = 'live' AND p.shot_key IS NOT NULL AND (CASE WHEN json_valid(p.facts) THEN ${SIGNALS_SQL("p")} >= ${STRONG_SIGNALS} OR ${o.keeps} ELSE 0 END)))
            ${only ? "AND p.url = ?" : ""}
          ORDER BY p.url`,
    args: only ? [only] : [],
  });
  const accepted = [];
  for (const r of rows) {
    if (accepted.length >= limit) break;
    if (memberOfRow(r, parse(r.ai_rubric), o)) accepted.push(r);
  }
  return accepted;
}

/**
 * Whether the site at `url` is a library member by the membership rule with
 * `grade` as its grade (libraryMember on its row now). A site with no row
 * (a grade written before its row, in a test or a tool) is a member on a
 * Gemini "yes" alone, as before this rule.
 */
async function memberNow(db, url, grade) {
  const o = await ownerSql(db);
  const r = (await rowsOf(db, { sql: `SELECT ${MEMBER_COLS(o)} FROM portfolios p WHERE p.url = ?`, args: [url] }))[0];
  if (!r) return geminiYes(grade) && !o.isRemoved(url) ? "gemini" : null;
  return memberOfRow(r, grade, o);
}

/**
 * Gives each joinable row (joinable) that libraryMember accepts its place:
 * a site never ranked gets its Starting rank from its Code checks score (the
 * library's score range and medians from the last rebuild, meta.scoreRange),
 * as a new grade got it before; a site ranked
 * before comes back with the rating, votes, face-offs and starting points it
 * had. No other row's rating or votes move. Each row is marked for the daily
 * run (its letter). Returns the urls placed.
 */
async function seedRows(db, rows, meta, now) {
  if (!rows.length) return [];
  const at = new Date(now);
  const urls = rows.map((r) => String(r.url));
  const [sources, existing] = await Promise.all([
    checkSources(db, { urls }),
    (async () => {
      const m = new Map();
      for (const part of chunk(urls, 100)) {
        const res = await db.execute({ sql: `SELECT ${COLS} FROM tier_ratings WHERE url IN (${part.map(() => "?").join(",")})`, args: part });
        for (const r of res.rows) m.set(String(r.url), rowOf(r));
      }
      return m;
    })(),
  ]);
  const writes = [];
  const ranked = [];
  for (const r of rows) {
    const url = String(r.url);
    const grade = parse(r.ai_rubric);
    const current = existing.get(url) ?? null;
    if (current?.seeded === 1) {
      // Back in the library, as it was: its rating, votes and starting points are kept.
      if (current.member === 1) continue;
      const back = { ...current, url, member: 1 };
      writes.push(memberStmt({ ...back, tier: standingOf(back, meta).tier }, at.toISOString(), { dirty: 1 }));
      ranked.push(url);
      continue;
    }
    const { row, points } = newcomer(meta, current, grade, sources.get(url) ?? { facts: r.facts }, at);
    if (!row || !points) continue;
    const s = standingOf({ ...row, url, member: 1 }, meta);
    writes.push(memberStmt({ ...row, url, tier: s.tier }, at.toISOString(), { dirty: 1 }));
    ranked.push(url);
  }
  for (const part of chunk(writes, 100)) await db.batch(part, "write");
  return ranked;
}

/**
 * A site's Starting rank as soon as it is measured (pipeline/capture.mjs,
 * after a stored capture with facts): when it may join the library
 * (libraryMember) and has none yet, its place by its Code checks score, no
 * Gemini grade needed. A few reads by key. Before the first rebuild (no
 * library yet) nothing is done: the rebuild places it. Returns true when the
 * site was ranked.
 */
export async function rankFromCode(db, url, { now = Date.now() } = {}) {
  if (!url) return false;
  await ensureTierSchema(db);
  const meta = await readTierMeta(db);
  if (!meta) return false;
  return (await seedRows(db, await joinable(db, { only: url, limit: 1 }), meta, now)).length > 0;
}

/**
 * The daily run's first step: every listed site measured since that may join
 * the library and has no Starting rank (the capture's own step can fail, and
 * sites measured before this rule have none) gets one, as rankFromCode
 * would. At most NEWCOMERS_PER_RUN a day. Returns the urls ranked.
 */
export async function seedNewcomers(db, { now = Date.now(), limit = NEWCOMERS_PER_RUN, log = () => {} } = {}) {
  await ensureTierSchema(db);
  const meta = await readTierMeta(db);
  if (!meta) return [];
  const ranked = await seedRows(db, await joinable(db, { limit }), meta, now);
  if (ranked.length) log(`tiers: ${ranked.length} measured site(s) given a Starting rank`);
  return ranked;
}

/**
 * The daily run (worker/tiers.ts, scripts/refresh-tiers.mjs --daily): newly
 * measured members get their Starting rank (seedNewcomers), then the cutoffs
 * and the letters that changed (lib/tiers-db.mjs dailyTiers), the newcomers'
 * included. Between the two, `reseed` (lib/ranking/reseed-run.mjs reseedRun,
 * null while its switch is off) lets sites with new measurements move; when it
 * fails, the letters are still brought up to date. Returns dailyTiers' counts,
 * `joined`, how many were ranked, and `reseed`, that step's counts.
 * @param {any} db
 * @param {{ now?: number, purge?: ((urls: string[]) => Promise<unknown>) | null, log?: (line: string) => void,
 *   reseed?: ((db: any, o: { now: number, log: (line: string) => void }) => Promise<any>) | null }} [options]
 */
export async function dailyRun(db, { now = Date.now(), purge = null, log = () => {}, reseed = null } = {}) {
  const joined = await seedNewcomers(db, { now, log });
  let step = null;
  if (reseed) {
    try {
      const r = await reseed(db, { now, log });
      if (r) {
        const { urls, ...counts } = r;
        step = counts;
        if (purge && urls.length) await purge(urls);
      }
    } catch (e) {
      step = { failed: String(e?.message ?? e).slice(0, 200) };
    }
  }
  const r = await dailyTiers(db, { now, purge, log });
  return { ...r, joined: joined.length, ...(step ? { reseed: step } : {}) };
}

/**
 * The rank of a visitor's grade ("Grade my portfolio"): a listed site's own
 * row when it has one, otherwise a starting rank from the points its grade
 * shows; its letter from the daily cutoffs. `library` is { meta, row }.
 * Null for "not a portfolio" or an unusable grade.
 */
export function placeGrade(grade, library, { now = new Date() } = {}) {
  if (!usable(grade)) return null;
  const meta = library?.meta ?? null;
  const own = library?.row && !library.row.fresh ? library.row : null;
  const { row } = newcomer(meta, own, grade, {}, now);
  const me = row ?? own ?? rowOf(null, "");
  return { ...storedRank({ ...standingOf({ ...me, member: 1 }, meta), ranked: meta?.n ?? null }), v: LADDER_VERSION };
}

const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));

/**
 * The full rebuild (by hand, and by itself only with no tier data yet): points from
 * automated checks, starting ranks, a replay of every face-off, written into
 * tier_ratings (only rows that changed), then the cutoffs, then every
 * member's letter and each Gemini grade's copy of its rank where it changed.
 * Members graded by Gemini or measured by code alike (loadGrades). The daily
 * run (dailyRun) keeps it current after that. Returns { library, ranked, updated, cleared, jobs, distribution, rows }.
 */
export async function refreshTiers(db, { now = Date.now(), log = () => {} } = {}) {
  await ensureTierSchema(db);
  const at = new Date(now).toISOString();
  const loaded = await loadGrades(db, { now: new Date(now) });
  const members = loaded.rows.filter((r) => r.member);
  const memberSet = new Set(members.map((r) => r.url));
  // Every row as it should be: the members, and every other site with face-offs.
  const want = new Map();
  for (const r of members) {
    const e = r.entry;
    want.set(r.url, { url: r.url, mu: e.mu, sigma: e.sigma, faceoffs: e.faceoffs, votes: e.votes, wins: e.wins, member: 1, seeded: e.seeded ? 1 : 0, points: e.points, gkey: e.key, seed: e.seed, first: Number.isFinite(e.first) && e.first < Number.MAX_SAFE_INTEGER ? e.first : null, basis: packBasis(r.points, now) });
  }
  for (const [url, x] of loaded.ratings) {
    if (memberSet.has(url)) continue;
    want.set(url, { url, mu: x.mu, sigma: x.sigma, faceoffs: x.faceoffs, votes: x.wins + x.losses, wins: x.won ?? 0, member: 0, seeded: 0, points: null, gkey: null, first: null, seed: null });
  }
  const stored = (await db.execute("SELECT url, mu, sigma, faceoffs, votes, wins, member, seeded, points, gkey, first, seed, tier, basis FROM tier_ratings")).rows;
  const have = new Map(stored.map((r) => [String(r.url), rowOf(r)]));
  const basisOf = new Map(stored.map((r) => [String(r.url), parseBasis(r.basis)]));
  const close = (a, b) => (a == null && b == null) || (a != null && b != null && Math.abs(Number(a) - Number(b)) < 1e-9);
  const same = (a, b) => ["mu", "sigma", "faceoffs", "votes", "wins", "member", "seeded", "points", "gkey", "first", "seed"].every((k) => close(a[k], b[k]));
  // The checks a member's place comes from, stored as a rebuild leaves them (nothing waiting from before it).
  const checks = new Map(members.map((r) => [r.url, JSON.stringify(basisRows(r.points))]));
  const sameBasis = (url) => {
    const b = basisOf.get(url);
    return !checks.has(url) || (b != null && JSON.stringify(b.rows) === checks.get(url) && !b.lower && !b.look && !b.was);
  };
  const rowWrites = [];
  for (const [url, w] of want) {
    const h = have.get(url);
    if (!h || !same(w, h) || !sameBasis(url)) rowWrites.push(memberStmt({ ...w, tier: h?.tier ?? null }, at));
  }
  // Rows that no longer belong: out of the library, no face-offs.
  for (const [url, h] of have) if (!want.has(url) && (h.member || h.votes)) rowWrites.push({ sql: "UPDATE tier_ratings SET member = 0, votes = 0, faceoffs = 0, wins = 0, updated_at = ? WHERE url = ?", args: [at, url] });
  for (const part of chunk(rowWrites, 200)) await db.batch(part, "write");
  // A site that is out of the library keeps its row, but there is nothing to take back or to wait for from before a rebuild.
  await db.execute("UPDATE tier_ratings SET basis = json_remove(basis, '$.was', '$.lower', '$.look') WHERE member = 0 AND json_valid(basis)");

  // The cutoffs, and the library facts a newcomer is placed with.
  const cut = await computeCutoffs(db);
  const meta = { ...cut, medians: loaded.medians, scoreRange: loaded.range, at };

  const writes = [];
  let updated = 0;
  let cleared = 0;
  const tiers = Object.fromEntries(TIERS.map((t) => [t, 0]));
  const tierCol = [];
  for (const r of loaded.rows) {
    const standing = () => {
      const row = want.get(r.url) ?? { ...rowOf(null, r.url) };
      return standingOf({ ...row, member: r.member ? 1 : 0, seeded: row.seeded ?? 0 }, meta);
    };
    // Every member's letter in tier_ratings, graded by Gemini or not.
    if (r.member) {
      const s = standing();
      tiers[s.tier] = (tiers[s.tier] ?? 0) + 1;
      if ((have.get(r.url)?.tier ?? null) !== s.tier) tierCol.push({ sql: "UPDATE tier_ratings SET tier = ? WHERE url = ?", args: [s.tier, r.url] });
    }
    // The copy of the rank kept in a Gemini grade (portfolios.ai_rubric.rank), for the sites that have one.
    const g = r.grade;
    if (!g || g.error || r.raw == null) continue;
    let wantRank = null;
    if (usable(g)) {
      const s = standing();
      wantRank = { ...storedRank({ ...s, ranked: s.of }), ...(r.points ? { check: packCheck(r.points) } : {}) };
    }
    const haveRank = g.rank && typeof g.rank === "object" ? g.rank : null;
    if (sameRank(wantRank, haveRank)) continue;
    if (wantRank) updated++;
    else cleared++;
    writes.push(
      wantRank
        ? { sql: "UPDATE portfolios SET ai_rubric = json_set(ai_rubric, '$.rank', json(?)) WHERE url = ? AND ai_rubric = ?", args: [JSON.stringify(wantRank), r.url, r.raw] }
        : { sql: "UPDATE portfolios SET ai_rubric = json_remove(ai_rubric, '$.rank') WHERE url = ? AND ai_rubric = ?", args: [r.url, r.raw] }
    );
  }
  for (const part of chunk([...writes, ...tierCol], 200)) await db.batch(part, "write");
  await db.execute("UPDATE tier_ratings SET dirty = 0 WHERE dirty = 1");
  await writeTierMeta(db, meta, now);
  const jobs = await rankOldReports(db, meta);
  log(`tiers rebuild: library ${meta.n}, ${rowWrites.length} rating row(s) written, ${updated} rank(s) written, ${cleared} cleared, ${jobs} report(s) placed; ${Object.entries(tiers).map(([t, n]) => `${t} ${n}`).join(", ")}`);
  return { library: members.length, ranked: meta.n, updated, cleared, jobs, distribution: tiers, rows: rowWrites.length };
}

/**
 * Reports of "Grade my portfolio" placed on an older ladder (LADDER_VERSION),
 * or before tiers by ELO: each gets its rank as it is now (its site's row,
 * one read by key). Their "top N%" by grade (report.percentile) stays.
 */
async function rankOldReports(db, meta) {
  let rows;
  try {
    rows = (
      await db.execute({
        sql: `SELECT id, url, result, report FROM grade_jobs
              WHERE status = 'done' AND result IS NOT NULL AND json_valid(result) AND json_valid(report)
                AND COALESCE(json_extract(report, '$.rank.v'), 0) != ? AND COALESCE(json_extract(report, '$.unranked'), 0) != ?
              LIMIT ?`,
        args: [LADDER_VERSION, LADDER_VERSION, JOBS_PER_REFRESH],
      })
    ).rows;
  } catch (e) {
    if (noTable(e)) return 0;
    throw e;
  }
  const writes = [];
  for (const r of rows) {
    const row = await readSiteRow(db, String(r.url));
    const rank = placeGrade(parse(r.result), { meta, row });
    const report = parse(r.report) ?? {};
    // "Not a portfolio" and unusable grades are marked, so they are not read again.
    const next = rank ? { ...report, unranked: undefined, rank } : { ...report, rank: undefined, unranked: LADDER_VERSION };
    writes.push({ sql: "UPDATE grade_jobs SET report = ? WHERE id = ? AND report = ?", args: [JSON.stringify(next), String(r.id), String(r.report)] });
  }
  for (const part of chunk(writes, 100)) await db.batch(part, "write");
  return writes.length;
}
