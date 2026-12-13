// The content engine's fact builders (docs/CONTENT-ENGINE.md, gate 1 and
// gate 4): plain code, no AI. Each one reads PortfolioRank's own tables and
// returns a fact sheet:
//
//   { kind, ready: true, headline, angle, dataAsOf, dataLink,
//     facts:  [{ id, label, value, display, tone, about, query, at }],
//     charts: [{ id, title, unit, categories, series: [{ name, facts }], alt }],
//     names:  [{ name, url, domain, reason }],   the only sites a post may name
//     screenshots: [{ url, name, shotKey }] }     the only screenshots it may show
//
// or { kind, ready: false, reason } when the data isn't there yet.
//
// The naming rule, enforced here and tested: a fact that is about one site
// (`about` is its URL) is always positive and that site is on `names`;
// names are listed, visible, portfolios their owners haven't removed; a
// negative fact (a drop, a low score) is only ever an aggregate. Gemini
// sees the facts' labels and displays and writes {{id}} placeholders; code
// fills the values in (pipeline/content/writer.mjs), and charts read the
// same facts, so a chart can't disagree with the text.
//
// Page text is never read here: trend facts are counts made by code.
import { AI_WORK, NOT_PORTFOLIO } from "../roster.mjs";
import { HIDDEN_WHERE } from "../../lib/hidden.mjs";
import { ownerRemovals } from "../../lib/games/claims.mjs";
import { keptOutputs } from "../rubric.mjs";
import { IN_LIBRARY_SQL, addressNotPortfolio } from "../../lib/tiers-store.mjs";

// The production address (lib/site.ts PRODUCTION_SITE_URL; tests/site-url.test.mjs keeps them equal).
export const SITE_URL = "https://portfoliorank.dev";
/** The smallest group a share or average is computed over. */
export const MIN_GROUP = 20;
/** Places a site must climb to be named as a climber. */
export const MIN_CLIMB = 3;

const nf = new Intl.NumberFormat("en-US");
export const fmt = {
  int: (n) => nf.format(Math.round(n)),
  pct: (x) => `${Math.round(x * 100)}%`,
  dec: (x, d = 1) => x.toFixed(d),
};

export class NamingRuleError extends Error {}

export const domainOf = (url) => {
  try {
    return new URL(String(url)).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return null;
  }
};

const parse = (v) => {
  try {
    return JSON.parse(String(v));
  } catch {
    return null;
  }
};

/** A small builder for one sheet, which checks the naming rule as it goes. */
function sheet(kind, { now, headline, angle, dataLink, query }) {
  const at = new Date(now).toISOString();
  const s = { kind, ready: true, headline, angle, dataAsOf: at, dataLink, facts: [], charts: [], names: [], screenshots: [], notable: [], superlatives: [], examples: [] };
  let n = 0;
  return {
    s,
    fact(label, value, display, { tone = "neutral", about = null, q = query, scope = null } = {}) {
      const id = `f${++n}`;
      s.facts.push({ id, label, value, display: String(display), tone, about, query: q, at, ...(scope ? { scope } : {}) });
      return id;
    },
    /** A surprising fact the writer should lead with: its fact ids and a one-line hook made of placeholders. */
    notable(factIds, why) {
      s.notable.push({ factIds, why });
    },
    /**
     * A claim of "most", "least" or "only" the sheet can support. `tied` is
     * true when more than one item shares the extreme; the checker then
     * rejects a superlative about these facts unless it names the tie.
     */
    superlative(term, factIds, tied, tieFactId) {
      s.superlatives.push({ term, factIds, tied, tieFactId });
    },
    /** A named site that is strong on one axis, for a "Try this" step to point to. */
    example(axis, factId, row) {
      s.examples.push({ axis, factId, name: row.name, url: row.url });
    },
    name(row, reason) {
      if (!s.names.some((x) => x.url === row.url)) {
        s.names.push({ name: row.name, url: row.url, domain: domainOf(row.url), reason });
        if (row.shotKey) s.screenshots.push({ url: row.url, name: row.name, shotKey: row.shotKey });
      }
    },
    chart(spec) {
      s.charts.push({ id: `c${s.charts.length + 1}`, ...spec });
    },
    done() {
      return assertNamingRule(s);
    },
  };
}

/**
 * Throws NamingRuleError unless the sheet keeps the naming rule: every fact
 * about one site is positive and names a listed site; every name and
 * screenshot is on the list of positive names. Returns the sheet.
 */
export function assertNamingRule(s) {
  const named = new Set(s.names.map((x) => x.url));
  for (const f of s.facts) {
    if (f.about == null) continue;
    if (f.tone !== "positive") throw new NamingRuleError(`${s.kind}: fact ${f.id} names ${f.about} with a ${f.tone} fact`);
    if (!named.has(f.about)) throw new NamingRuleError(`${s.kind}: fact ${f.id} is about ${f.about}, which is not on the names list`);
  }
  for (const x of s.names) if (!x.reason) throw new NamingRuleError(`${s.kind}: ${x.url} is named without a positive reason`);
  for (const x of s.screenshots) if (!named.has(x.url)) throw new NamingRuleError(`${s.kind}: screenshot of ${x.url}, which is not named`);
  return s;
}

const notReady = (kind, reason) => ({ kind, ready: false, reason });

/** URLs a post may never name: removed by their owners. */
async function removedUrls(db) {
  return new Set((await ownerRemovals(db)).map((r) => r.url));
}

/** Listed, visible, real portfolios (the only ones that may be named). */
const VISIBLE = `p.status = 'live' AND ${AI_WORK("p")} AND NOT (${HIDDEN_WHERE}) AND NOT ${NOT_PORTFOLIO("p")}`;

/**
 * The visible portfolios that are real profiles by code (lib/tiers-store.mjs
 * IN_LIBRARY_SQL: a ranked library member, or a Gemini "yes"; no model has to
 * have looked), each with its Tier (`rank`: the tier store's
 * letter, tier_ratings.tier as the daily run wrote it, or null outside the
 * library). Which portfolios are "top" comes from the Tier, never from
 * Gemini's letter (owner, 2026-11-22). No Gemini score is compared (owner,
 * 2026-11-23: the model is no longer asked the five-second test). `rubric` holds the kept outputs only.
 */
async function gradedRows(db) {
  const removed = await removedUrls(db);
  const hasTiers = (await db.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'tier_ratings'")).rows.length > 0;
  const rows = (
    await db.execute(
      `SELECT p.url, p.final_url, p.name, p.shot_key, p.ai_rubric, p.meta, ${hasTiers ? "t.tier" : "NULL"} AS rank_tier FROM portfolios p
       ${hasTiers ? "LEFT JOIN tier_ratings t ON t.url = p.url AND t.member = 1" : ""}
       WHERE ${VISIBLE} AND ${IN_LIBRARY_SQL("p", { tiers: hasTiers })} ORDER BY p.url`
    )
  ).rows;
  return rows
    .filter((r) => !removed.has(String(r.url)) && !addressNotPortfolio(r))
    .map((r) => ({
      url: String(r.url),
      name: r.name == null ? null : String(r.name),
      shotKey: r.shot_key == null ? null : String(r.shot_key),
      raw: parse(r.ai_rubric),
      meta: parse(r.meta),
      rank: r.rank_tier == null ? null : String(r.rank_tier),
    }))
    .map(({ raw, ...r }) => ({ ...r, rubric: keptOutputs(raw) }));
}

/** In the S or A family of the Tier (SSS and S+ to S- count as S). */
const top = (r) => r.rank != null && (r.rank[0] === "S" || r.rank[0] === "A");
/** In the S family of the Tier: earned with face-off wins in the top 1%. */
const topTier = (r) => r.rank != null && r.rank[0] === "S";
const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
/** The items sharing the extreme value of `key`, comparing what a reader sees (rounded to `d` decimals). */
export function extremes(items, key, dir = "max", d = 1) {
  if (!items.length) return [];
  const r = (x) => Number(key(x).toFixed(d));
  const best = (dir === "max" ? Math.max : Math.min)(...items.map(r));
  return items.filter((x) => r(x) === best);
}
const joinWords = (xs) => (xs.length <= 2 ? xs.join(" and ") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
// ---------------------------------------------------------------------------
// "What the best-graded portfolios share" (retired with rubric v3)
// ---------------------------------------------------------------------------
/**
 * This sheet compared the AI judge's scores between the top-graded portfolios
 * and the rest. Since rubric v3 the model gives no score (owner, 2026-11-22:
 * the letter and four axes dropped; 2026-11-23: the five-second test is to be
 * measured by code and is not asked), so there is nothing left to compare and
 * the sheet is never written; older grades' stored scores are not read. The
 * kind stays so posts made from it keep their label.
 */
export async function topGrades() {
  return notReady("top-grades", "the AI judge no longer gives scores to compare (rubric v3)");
}

export async function pageCraft(db, { now }) {
  const kind = "page-craft";
  const rows = (await gradedRows(db)).filter((r) => r.meta && typeof r.meta === "object");
  const best = rows.filter(top);
  const rest = rows.filter((r) => !top(r));
  if (best.length < MIN_GROUP || rest.length < MIN_GROUP) return notReady(kind, `${best.length} S/A and ${rest.length} other measured sites; ${MIN_GROUP} of each needed`);
  const b = sheet(kind, {
    now,
    headline: "Dark mode, motion and page weight: what top portfolios actually ship",
    angle: "What the capture measured on each portfolio (dark mode, motion, fitting a phone screen, page weight, console errors), the top-graded portfolios against the rest; aggregate only.",
    dataLink: `${SITE_URL}/top`,
    query: "portfolios: capture measurements (meta) and current AI grades of listed, visible portfolios",
  });
  b.fact("Portfolios measured and graded", rows.length, fmt.int(rows.length));
  b.fact("Of them, top-graded", best.length, fmt.int(best.length));
  // The top group as a share, so a post can call it "the top 23%" rather than by tier letters.
  b.fact("Share of measured portfolios that are top-graded", best.length / rows.length, fmt.pct(best.length / rows.length));
  const share = (xs, f) => {
    const known = xs.filter((r) => typeof f(r) === "boolean");
    return known.length ? known.filter(f).length / known.length : null;
  };
  const measures = [
    ["dark mode by default", (r) => (typeof r.meta.darkMode === "boolean" ? r.meta.darkMode : undefined)],
    ["motion on the page", (r) => (typeof r.meta.motion === "boolean" ? r.meta.motion : undefined)],
    ["fits a phone screen without sideways scrolling", (r) => (typeof r.meta.overflow390 === "boolean" ? !r.meta.overflow390 : undefined)],
    ["no console errors", (r) => (typeof r.meta.consoleErrors === "number" ? r.meta.consoleErrors === 0 : undefined)],
  ];
  const cats = [];
  const bestIds = [];
  const restIds = [];
  for (const [label, f] of measures) {
    const sb = share(best, f);
    const sr = share(rest, f);
    if (sb == null || sr == null) continue;
    cats.push(label);
    bestIds.push(b.fact(`Share of the top-graded portfolios with ${label}`, sb, fmt.pct(sb)));
    restIds.push(b.fact(`Share of other portfolios with ${label}`, sr, fmt.pct(sr)));
  }
  const mb = (xs) => median(xs.map((r) => r.meta.bytes).filter((x) => typeof x === "number" && x > 0));
  const wb = mb(best);
  const wr = mb(rest);
  if (wb != null && wr != null) {
    b.fact("Median page weight of the top-graded portfolios, first load", wb, `${fmt.dec(wb / 1e6)} MB`);
    b.fact("Median page weight of other portfolios, first load", wr, `${fmt.dec(wr / 1e6)} MB`);
  }
  const rq = (xs) => median(xs.map((r) => r.meta.requests).filter((x) => typeof x === "number" && x > 0));
  const qb = rq(best);
  const qr = rq(rest);
  if (qb != null && qr != null) {
    b.fact("Median number of network requests of the top-graded portfolios", qb, fmt.int(qb));
    b.fact("Median number of network requests of other portfolios", qr, fmt.int(qr));
  }
  // Up to 5 named S sites that fit a phone, load with no console errors and
  // weigh no more than the others' median: positive examples to link, each
  // with what it does well. Named only for those reasons.
  const examples = best
    .filter((r) => topTier(r) && r.name && r.meta.overflow390 === false && r.meta.consoleErrors === 0 && typeof r.meta.bytes === "number" && r.meta.bytes > 0 && (wr == null || r.meta.bytes <= wr))
    // Lightest page first, by the capture's measure (never a Gemini score).
    .sort((x, y) => x.meta.bytes - y.meta.bytes || x.url.localeCompare(y.url))
    .slice(0, 5);
  for (const r of examples) {
    b.name(r, "is in the highest tier, fits a phone screen and loads light with no console errors");
    const traits = ["fits a phone screen", "no console errors", ...(r.meta.darkMode === true ? ["dark mode by default"] : []), ...(r.meta.motion === true ? ["motion on the page"] : [])];
    b.fact(`${r.name} (${domainOf(r.url)}) is in the highest tier and has ${joinWords(traits)}`, "S", "the highest tier", { tone: "positive", about: r.url });
    b.fact(`${r.name} (${domainOf(r.url)}) page weight, first load`, r.meta.bytes, `${fmt.dec(r.meta.bytes / 1e6)} MB`, { tone: "positive", about: r.url });
  }
  if (cats.length) {
    b.chart({
      title: "What the capture measured: the top-graded portfolios against the rest",
      unit: "%",
      max: 1,
      categories: cats,
      series: [
        { name: `Top-graded (top ${fmt.pct(best.length / rows.length)})`, facts: bestIds },
        { name: "Everyone else", facts: restIds },
      ],
      alt: "Bar chart comparing the share of top-graded portfolios and of all others with dark mode, motion, a phone-friendly layout and no console errors.",
    });
  }
  return b.done();
}

// ---------------------------------------------------------------------------
// "What people vote for and against" (people's head-to-head votes)
// ---------------------------------------------------------------------------
/** The traits the capture measures, as [label, test]; undefined when not measured. */
const TRAITS = [
  ["dark mode by default", (r) => (typeof r.meta?.darkMode === "boolean" ? r.meta.darkMode : undefined)],
  ["motion on the page", (r) => (typeof r.meta?.motion === "boolean" ? r.meta.motion : undefined)],
  ["a layout that fits a phone screen", (r) => (typeof r.meta?.overflow390 === "boolean" ? !r.meta.overflow390 : undefined)],
  ["no console errors", (r) => (typeof r.meta?.consoleErrors === "number" ? r.meta.consoleErrors === 0 : undefined)],
];
/** Votes a site needs before its win rate is named. */
export const MIN_VOTES_NAMED = 5;

export async function votePatterns(db, { now }) {
  const kind = "vote-patterns";
  const graded = new Map((await gradedRows(db)).map((r) => [r.url, r]));
  // People's votes only, the ones that count on the board (rater_type 'human', as
  // lib/ranking/store.mjs readVoteComparisons): never the retired AI voter's
  // ('ai') or the practice votes of the face-off ('anon'), whose rows stay in
  // this table. Between two graded, visible portfolios.
  const votes = (await db.execute("SELECT winner, loser FROM votes WHERE rater_type = 'human'")).rows
    .map((v) => ({ w: graded.get(String(v.winner)), l: graded.get(String(v.loser)) }))
    .filter((v) => v.w && v.l);
  if (votes.length < MIN_GROUP * 2) return notReady(kind, `${votes.length} people's votes between graded portfolios; ${MIN_GROUP * 2} needed`);
  const b = sheet(kind, {
    now,
    headline: "What people vote for when two portfolios go head to head",
    angle: "In people's head-to-head votes, which things the winner has more often (dark mode, motion, a phone-friendly layout, no errors). A reader learns what real visitors reward.",
    dataLink: `${SITE_URL}/top`,
    query: "votes: people's head-to-head votes between two listed, visible, graded portfolios, with the capture measurements of both",
  });
  b.fact("People's votes between two graded portfolios", votes.length, fmt.int(votes.length));
  // No Gemini score is compared (owner, 2026-11-23): the traits below are measured by the capture.
  const cats = [];
  const ids = [];
  for (const [label, f] of TRAITS) {
    // Votes where exactly one side has the trait: who won?
    const split = votes.filter((v) => typeof f(v.w) === "boolean" && typeof f(v.l) === "boolean" && f(v.w) !== f(v.l));
    if (split.length < MIN_GROUP) continue;
    const won = split.filter((v) => f(v.w)).length / split.length;
    cats.push(label);
    ids.push(b.fact(`Share of votes won by the portfolio with ${label}, when only one of the two has it`, won, fmt.pct(won), { scope: { need: "only one|one of the two|when one", avoid: "of all votes" } }));
  }
  if (ids.length) b.chart({ title: "When only one portfolio has it, how often it wins the vote", unit: "%", max: 1, categories: cats, series: [{ name: "Votes won", facts: ids }], alt: "Bar chart of how often the portfolio with each trait wins a vote against one without it." });
  // The portfolios people pick most often (a positive reason), with enough votes to mean something.
  const tally = new Map();
  for (const v of votes) {
    for (const [r, win] of [[v.w, 1], [v.l, 0]]) {
      const t = tally.get(r.url) ?? { row: r, wins: 0, n: 0 };
      t.wins += win;
      t.n += 1;
      tally.set(r.url, t);
    }
  }
  const favourites = [...tally.values()]
    .filter((t) => t.n >= MIN_VOTES_NAMED && t.row.name && t.wins / t.n >= 0.6)
    .sort((x, y) => y.wins / y.n - x.wins / x.n || y.n - x.n || x.row.url.localeCompare(y.row.url))
    .slice(0, 3);
  for (const t of favourites) {
    b.name(t.row, `won most of its head-to-head votes`);
    const id = b.fact(`Share of its head-to-head votes ${t.row.name} (${domainOf(t.row.url)}) won`, t.wins / t.n, fmt.pct(t.wins / t.n), { tone: "positive", about: t.row.url });
    b.example("what voters pick", id, t.row);
  }
  return b.done();
}

// ---------------------------------------------------------------------------
// "Leaderboard movement" (the AI comparison boards' weekly snapshots)
// ---------------------------------------------------------------------------
export async function leaderboardMovement(db, { now, view = "merged", aiBoards = false }) {
  const kind = "leaderboard-movement";
  // The snapshots are written only by the AI comparison stage (or a hand-run
  // script), which is off: no AI comparison ranks a site (RANKING.md): no page
  // shows those boards, so a post about them would describe nothing public.
  if (!aiBoards) return notReady(kind, 'no AI comparison ranks a site (RANKING_AI_COMPARE is not "true"): the comparison boards are not built, so there is nothing public to write about');
  let weeks;
  try {
    weeks = (await db.execute({ sql: "SELECT DISTINCT week FROM rank_history WHERE view = ? ORDER BY week DESC LIMIT 2", args: [view] })).rows.map((r) => String(r.week));
  } catch (e) {
    if (/no such table/i.test(String(e?.message))) return notReady(kind, "ranking v2 has no weekly snapshots yet (rank_history does not exist)");
    throw e;
  }
  if (weeks.length < 2) return notReady(kind, `${weeks.length} weekly snapshot(s); 2 needed`);
  const removed = await removedUrls(db);
  const visible = new Map(
    (await db.execute(`SELECT p.url, p.name, p.shot_key FROM portfolios p WHERE ${VISIBLE}`)).rows
      .filter((r) => !removed.has(String(r.url)))
      .map((r) => [String(r.url), { url: String(r.url), name: r.name == null ? null : String(r.name), shotKey: r.shot_key == null ? null : String(r.shot_key) }])
  );
  // Ranks among the sites the board shows, so a hidden site never counts as a place.
  const board = async (week) => {
    const rows = (await db.execute({ sql: "SELECT url, rank FROM rank_history WHERE view = ? AND week = ? ORDER BY rank, url", args: [view, week] })).rows.filter((r) => visible.has(String(r.url)));
    return new Map(rows.map((r, i) => [String(r.url), i + 1]));
  };
  const [latest, previous] = [await board(weeks[0]), await board(weeks[1])];
  const both = [...latest.keys()].filter((u) => previous.has(u));
  if (both.length < MIN_GROUP) return notReady(kind, `${both.length} sites ranked in both weeks; ${MIN_GROUP} needed`);
  const b = sheet(kind, {
    now,
    headline: "Who climbed the PortfolioRank leaderboard this week",
    angle: "The week's biggest climbers and the top of the board, with what their portfolios do well; drops only as a count.",
    dataLink: `${SITE_URL}/top`,
    query: `rank_history (view ${view}): weeks ${weeks[1]} and ${weeks[0]}, ranks among visible portfolios`,
  });
  b.fact("Portfolios on the board this week", latest.size, fmt.int(latest.size));
  const moves = both.map((u) => ({ url: u, gain: previous.get(u) - latest.get(u) }));
  const up = moves.filter((m) => m.gain > 0).length;
  const down = moves.filter((m) => m.gain < 0).length;
  b.fact("Portfolios that moved up", up, fmt.int(up));
  b.fact("Portfolios that moved down", down, fmt.int(down), { tone: "negative" });
  const newTop10 = [...latest.entries()].filter(([u, r]) => r <= 10 && !(previous.get(u) <= 10)).length;
  b.fact("New entries in the top 10", newTop10, fmt.int(newTop10));
  const leaders = [...latest.entries()].sort((x, y) => x[1] - y[1]).slice(0, 3);
  for (const [u, r] of leaders) {
    const row = visible.get(u);
    if (!row?.name) continue;
    b.name(row, `number ${r} on the leaderboard`);
    b.fact(`${row.name} (${domainOf(u)}) is at number`, r, `#${r}`, { tone: "positive", about: u });
  }
  const climbers = moves
    .filter((m) => m.gain >= MIN_CLIMB && visible.get(m.url)?.name)
    .sort((x, y) => y.gain - x.gain || x.url.localeCompare(y.url))
    .slice(0, 5);
  const ids = [];
  for (const m of climbers) {
    const row = visible.get(m.url);
    b.name(row, `climbed ${m.gain} places this week`);
    ids.push(b.fact(`${row.name} (${domainOf(m.url)}) climbed, in places`, m.gain, fmt.int(m.gain), { tone: "positive", about: m.url }));
    b.fact(`${row.name}'s rank this week`, latest.get(m.url), `#${latest.get(m.url)}`, { tone: "positive", about: m.url });
  }
  if (ids.length) {
    b.chart({ title: "This week's biggest climbers, places gained", unit: "", categories: climbers.map((m) => visible.get(m.url).name), series: [{ name: "Places gained", facts: ids }], alt: "Bar chart of the places each of this week's biggest climbers gained." });
  }
  return b.done();
}

/** Every fact builder, by story kind. */
// Owner direction (2026-11-11): every story is about portfolios, never about
// building PortfolioRank. The model comparison (3.1 vs 3.5) and any
// build-in-public, cost or pipeline story are not story kinds.
export const BUILDERS = {
  "top-grades": topGrades,
  "vote-patterns": votePatterns,
  "leaderboard-movement": leaderboardMovement,
  "page-craft": pageCraft,
};

/**
 * What each story kind is about, in the owner's words (the "Write a draft now" picker).
 * @type {Record<string, string>}
 */
export const KIND_LABELS = {
  "top-grades": "What the AI grader rewards and penalizes",
  "vote-patterns": "What people vote for and against",
  "leaderboard-movement": "Trends across the leaderboard",
  "page-craft": "Dark mode, motion, phones and page weight",
};

/** Story ideas from the data (stage 1, Find): every builder that is ready. */
export async function findIdeas(db, { now, aiBoards = false, builders = BUILDERS }) {
  const ideas = [];
  const waiting = [];
  for (const [kind, build] of Object.entries(builders ?? BUILDERS)) {
    const s = await build(db, { now, aiBoards });
    if (s.ready) ideas.push({ kind, headline: s.headline, angle: s.angle, facts: s.facts.length });
    else waiting.push({ kind, reason: s.reason });
  }
  return { ideas, waiting };
}
