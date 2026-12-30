// The discovery pipeline's run (docs/DISCOVERY.md; .github/workflows/discover.yml).
//
//   node pipeline/discovery/run.mjs [--sources all|none|<key>,<key>] [--caps '<json>'] [--summary <file.json>]
//
// Stages, each reading only its own queue in discovery_sites, so a run can
// stop anywhere and the next one carries on:
//   1. sources   each source that is due reads from its watermark; every
//                address is normalized, checked against the list
//                (feed.json, additions.json, excluded.json) and the seen-set
//                (one primary-key read each), and new ones are written as
//                `found`; then, last, the watermark moves
//   2. recheck   dropped rows whose recheck date has come go back to `found`
//   3. check     up to caps.found `found` rows, is-a.dev names last: one
//                fetch each, the code checks and the language and topic
//                filter; each becomes `dropped` (with a reason) or `pending`
//                (with its evidence), and each site is kept once (keepOnce)
//   4. route     `pending` rows: clearly a portfolio -> `approved` (listed by
//                pipeline/discovery/list.mjs in the daily sync, a capped
//                number a day); anything with a question -> `review`, a row
//                on the owner's /admin/review (route.mjs, confidence.mjs);
//                only with DISCOVERY_HANDOFF=on
//
// No AI screen: Gemini is asked about a site once, when it is graded (owner,
// 2026-11-22: code filter first, then grading). Rows an earlier run left in
// the old `screen` status stay there, inert: they were never screened, and
// they must not go ahead of sites people add (docs/DISCOVERY.md says how to
// put them through the code checks again by hand). Nothing writes `screen`.
//
// Environment: TURSO_DATABASE_URL and TURSO_AUTH_TOKEN (or LOCAL_DB_FILE),
// GITHUB_TOKEN (GitHub search and profiles), DISCOVERY_HANDOFF,
// DISCOVERY_CAPS (JSON, over the defaults below), GITHUB_STEP_SUMMARY.
import fs from "node:fs";
import path from "node:path";
import { createClient } from "@libsql/client";
import { addFound, ensureDiscoveryTables, adoptRedirects, keptUrls, queue, reopenDue, seenKey, seenMany, settle } from "../../lib/discovery/sites.mjs";
import { siteKeyOf } from "../../lib/grader/url.mjs";
import { DISCOVERY_WEEK, weekOpen } from "../../lib/discovery/trial-week.mjs";
import { asKnown, depth, siteScope } from "./known.mjs";
import { guardedFetch } from "../net-guard-node.mjs";
import { checkPage } from "./check.mjs";
import { filterPage, noteLabels } from "./filter.mjs";
import { createHttp, mapLimit } from "./http.mjs";
import { createRenderer } from "../render.mjs";
import { route } from "./route.mjs";
import { LAST_SOURCE, REVIEW_WAITING_MAX } from "./confidence.mjs";
import { normalizeCandidate } from "./normalize.mjs";
import { TOPICS, readTopic } from "./sources/github.mjs";
import { readComments, readHired, readShare } from "./sources/hn.mjs";
import { readIsADev, readPersonalSites, readUses } from "./sources/lists.mjs";
import { isDue, moveWatermark, readWatermark } from "./watermark.mjs";

export const DEFAULT_CAPS = {
  // A GitHub topic opens no more search windows once it has this many repos in a run (the rest waits behind its watermark).
  perSource: 3000,
  // Older months of each GitHub topic read per run (the back catalog).
  backMonths: 2,
  // Older "Who wants to be hired?" threads, and "Share your personal site" threads, read per run.
  hnBackThreads: 1,
  hnShareThreads: 1,
  // `found` rows fetched and checked per run, and rechecks reopened per run.
  found: 600,
  recheck: 200,
  // Pages a run opens in a real browser because a plain fetch saw almost nothing (check.mjs needsBrowser):
  // about 182 of 600 is-a.dev names (151 of 498 in a sample, 2026-12-24); no share is known for the other sources.
  // Each takes 5 to 25 seconds, 60 at the very most (cappedRenderer), 8 at a time: 200 are about 6 minutes,
  // 25 at the very most, so the run stays well inside its 90.
  render: 200,
  // Discovery rows waiting for the owner on /admin/review at once (confidence.mjs REVIEW_WAITING_MAX).
  reviewWaiting: REVIEW_WAITING_MAX,
};

/** What `work(signal)` answers, or a rejection once `ms` have passed: `signal` is then aborted, so the work ends too. */
const within = async (work, ms, what) => {
  const over = new AbortController();
  let timer;
  try {
    return await Promise.race([
      work(over.signal),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          over.abort(new Error(`${what} took over ${ms} ms`));
          reject(over.signal.reason);
        }, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

/**
 * A real browser for the pages a plain fetch could not read, opened at most `cap` times a run. Past the cap
 * renderPage answers null; with no browser installed, or when the page fails in it, it throws (checkPage says what
 * becomes of a page no browser saw). A page gets `limitMs`, then it is given up on and closed; the renderer's own
 * limits end at about 43 seconds.
 */
export function cappedRenderer(cap, make = () => createRenderer({ timeoutMs: 20000 }), limitMs = 60000) {
  let renderer = null;
  let used = 0;
  return {
    async renderPage(url) {
      if (used >= cap) return null;
      used++;
      renderer ??= make();
      return within((signal) => renderer.render(url, { signal }), limitMs, "the page");
    },
    count: () => used,
    async close() {
      await renderer?.close();
    },
  };
}

/** DEFAULT_CAPS with a DISCOVERY_CAPS JSON override; junk is ignored, negatives become 0. */
export function discoveryCaps(raw) {
  let over = {};
  try {
    over = raw ? JSON.parse(raw) : {};
  } catch {
    over = {};
  }
  const out = { ...DEFAULT_CAPS };
  for (const k of Object.keys(DEFAULT_CAPS)) if (over[k] !== null && over[k] !== "" && Number.isFinite(Number(over[k]))) out[k] = Math.max(0, Math.floor(Number(over[k])));
  return out;
}

/** Every source: its key, how often it is read (days) and its reader. */
export const SOURCES = [
  ...TOPICS.map((t) => ({ key: `github:${t}`, every: 7, read: (ctx, c) => readTopic(ctx, t, c) })),
  { key: "hn:comments", every: 7, read: readComments },
  { key: "hn:hired", every: 7, read: readHired },
  { key: "hn:share", every: 30, read: readShare },
  { key: "personalsites", every: 7, read: readPersonalSites },
  { key: "uses", every: 7, read: readUses },
  // Daily: a week of its changes is past the 300 files GitHub compares, a day's rarely is.
  { key: "is-a-dev", every: 1, read: readIsADev },
];

/** The site keys already on the list (feed.json, additions.json) or taken off it (excluded.json). */
export function listedKeys(dataDir) {
  const keys = new Set();
  for (const f of ["feed.json", "additions.json", "excluded.json"]) {
    let rows = [];
    try {
      rows = JSON.parse(fs.readFileSync(path.join(dataDir, f), "utf8"));
    } catch {
      continue;
    }
    for (const e of rows) {
      const n = normalizeCandidate(typeof e === "string" ? e : e?.url);
      if (n.ok) keys.add(n.key);
    }
  }
  return keys;
}

/**
 * The new addresses of one source's items: deduped within the run, minus
 * the list and the seen-set. Of one site's addresses the first is taken, and a
 * later one only when it is nearer the home page, as the first may fail its
 * check (when both pass, keepOnce keeps one). `taken`: how deep each site was
 * taken by the run's sources so far. Hacker News hosts that three or more
 * people posted are a library or a product, not someone's own site (the
 * pilot's rule), and are marked so the check drops them without a fetch.
 */
export async function newItems(db, items, { listed, taken = new Map() }) {
  const known = asKnown(listed);
  const authors = new Map();
  for (const it of items) {
    if (it.source !== "hn" || !it.author) continue;
    const host = new URL(it.url).hostname;
    if (!authors.has(host)) authors.set(host, new Set());
    authors.get(host).add(it.author);
  }
  const fresh = [];
  for (const it of items) {
    const key = siteKeyOf(it.url);
    const site = siteScope(key);
    // Known or already taken this run: by site (known.mjs), not by exact address.
    if (known.has(key) || (taken.get(site) ?? Infinity) <= depth(key)) continue;
    taken.set(site, depth(key));
    const shared = it.source === "hn" && (authors.get(new URL(it.url).hostname)?.size ?? 0) >= 3;
    fresh.push(shared ? { ...it, context: { ...it.context, sharedLink: true } } : it);
  }
  const seen = await seenMany(db, fresh.map((i) => i.url));
  return fresh.filter((i) => !seen.has(seenKey(i.url)));
}

/** Stage 3 for one row: the outcome to settle (pure apart from the fetch). */
export async function judgeRow(row, io) {
  if (!row.url) return { key: row.key, status: "dropped", reason: "dead", detail: "no_address" };
  if (row.work?.sharedLink) return { key: row.key, status: "dropped", reason: "not_portfolio", detail: "shared_link_many_authors" };
  const c = await checkPage({ url: row.url, context: row.work }, io);
  if (c.status !== "passed") return { key: row.key, status: "dropped", reason: c.reason ?? "dead", detail: c.detail };
  const f = filterPage(c.evidence);
  if (!f.keep) return { key: row.key, status: "dropped", reason: f.reason, detail: f.detail };
  // The address it ended on, spelled as the rows are: a home page that answers at /index.html is still at its own address.
  const to = normalizeCandidate(c.finalUrl);
  return { key: row.key, status: "pending", finalKey: to.ok ? to.key : c.finalKey, finalUrl: c.finalUrl, siteKey: siteKeyOf(row.url), work: { evidence: c.evidence, priority: f.priority, field: f.field, notes: f.notes, trialRules: f.trialRules } };
}

/**
 * Keeps each site once. `passed`: the rows that passed the checks (judgeRow), oldest first;
 * `known`: the sites on the list or taken off it (known.mjs); `kept`: the site keys discovery is
 * keeping from earlier runs; `hasRow`: whether an address has a row of its own.
 * Returns { keep, duplicates }. A row is a duplicate when its site is
 *   - on the list or taken off it, also since it was found, and wherever its address leads by now,
 *   - kept by an earlier run at an address at least as near its home page (a home page found after
 *     one of its other pages is kept too: the listing takes the nearer one, list.mjs),
 *   - kept by another row of this run, or
 *   - at an address that has a row of its own, which this row only leads to.
 * Of one site's rows the nearest to its home page is kept, and at the same page the site's own
 * address before one that only leads to it. A duplicate blocks nothing.
 */
export function keepOnce(passed, { known, kept, hasRow }) {
  const leads = (r) => r.finalKey !== r.siteKey;
  // A home page that moves on to its own /en is still the home page.
  const place = (r) => (siteScope(r.siteKey) === siteScope(r.finalKey) ? Math.min(depth(r.siteKey), depth(r.finalKey)) : depth(r.finalKey));
  const nearest = new Map();
  const keepAt = (site, d) => nearest.set(site, Math.min(d, nearest.get(site) ?? Infinity));
  for (const key of kept) keepAt(siteScope(key), depth(key));
  const keep = [];
  const duplicates = [];
  for (const r of [...passed].sort((a, b) => place(a) - place(b) || leads(a) - leads(b))) {
    const site = siteScope(r.finalKey);
    if (known.has(r.siteKey) || known.has(r.finalKey) || (nearest.get(site) ?? Infinity) <= place(r) || (leads(r) && hasRow(r.finalKey))) duplicates.push(r);
    else {
      keepAt(site, place(r));
      keep.push(r);
    }
  }
  return { keep, duplicates };
}

/** Stage 3's rows, at most `limit`: every other source's, oldest first, then LAST_SOURCE's in the places left. */
export async function foundRows(db, limit) {
  const rows = await queue(db, "found", limit, { notSource: LAST_SOURCE });
  if (rows.length < limit) rows.push(...(await queue(db, "found", limit - rows.length, { source: LAST_SOURCE })));
  return rows;
}

const bump = (o, k, n = 1) => (o[k] = (o[k] ?? 0) + n);

/**
 * One run. Everything outside the database comes in through `io`, so the
 * tests run it end to end with stand-ins.
 */
export async function runDiscovery({ db, io, caps, sources = SOURCES, now = new Date(), routeOn = false, listed = new Set(), log = console.log }) {
  await ensureDiscoveryTables(db);
  const summary = { at: now.toISOString(), caps, sources: {}, recheck: 0, check: { rows: 0, outcomes: {}, details: {} }, route: { ran: false } };

  // 1. Sources: rows first, then the watermark.
  const taken = new Map();
  for (const s of sources) {
    const { cursor, readAt } = await readWatermark(db, s.key);
    if (!isDue(readAt, s.every, now)) {
      summary.sources[s.key] = { skipped: `read ${readAt}` };
      continue;
    }
    try {
      const res = await s.read({ ...io, now, caps: { ...caps, maxItems: caps.perSource }, log }, cursor);
      // Every new address is written (a cheap `found` row) before the watermark moves, so none is lost;
      // caps.found paces the fetches, and perSource only stops a source from opening more windows.
      const fresh = await newItems(db, res.items, { listed, taken });
      const added = await addFound(db, fresh, { now });
      await moveWatermark(db, s.key, res.cursor, { now });
      summary.sources[s.key] = { read: res.items.length, new: fresh.length, added, cursor: res.cursor };
      log(`${s.key}: ${res.items.length} read, ${added} new`);
    } catch (e) {
      summary.sources[s.key] = { error: String(e?.message ?? e).slice(0, 200) };
      log(`${s.key}: failed, watermark kept: ${String(e?.message ?? e).slice(0, 200)}`);
    }
  }

  // 2. Rechecks that are due.
  summary.recheck = await reopenDue(db, { now, limit: caps.recheck });

  // 3. Fetch once, code checks, language and topic filter.
  const rows = await foundRows(db, caps.found);
  const results = await mapLimit(rows, 8, (row) =>
    judgeRow(row, io).catch((e) => ({ key: row.key, status: "dropped", reason: "dead", detail: `check_crash:${String(e?.message ?? e).slice(0, 40)}` }))
  );
  // Each site is kept once. A row kept at an address that leads on to a new one moves there: see adoptRedirects.
  const passed = results.filter((r) => r.status === "pending");
  const finals = passed.filter((r) => r.finalKey !== r.siteKey).map((r) => `https://${r.finalKey}`);
  const finalSeen = await seenMany(db, finals);
  const { keep, duplicates } = keepOnce(passed, {
    known: asKnown(listed),
    // Spelled as the rows are: /add keeps an address as it was typed, /index.html too.
    kept: (await keptUrls(db)).map((url) => {
      const to = normalizeCandidate(url);
      return to.ok ? to.key : siteKeyOf(url);
    }),
    hasRow: (key) => finalSeen.has(seenKey(`https://${key}`)),
  });
  for (const r of duplicates) Object.assign(r, { status: "dropped", reason: "duplicate", detail: "duplicate_final_url", work: null });
  const moves = keep.filter((r) => r.finalKey !== r.siteKey);
  const adopted = await adoptRedirects(
    db,
    moves.flatMap((r) => {
      const to = normalizeCandidate(r.finalUrl);
      return to.ok ? [{ from: r.key, url: to.url }] : [];
    }),
    { now }
  );
  for (const r of results) if (adopted.has(r.key)) r.key = adopted.get(r.key);
  await settle(db, results, { now });
  summary.check.rows = rows.length;
  summary.check.fields = {};
  summary.check.notes = {};
  for (const r of results) {
    bump(summary.check.outcomes, r.status === "dropped" ? r.reason : r.status);
    if (r.detail) bump(summary.check.details, r.detail);
    if (r.status !== "pending") continue;
    bump(summary.check.fields, r.work.field);
    for (const n of noteLabels(r.work.notes)) bump(summary.check.notes, n);
  }
  log(`check: ${rows.length} rows, ${JSON.stringify(summary.check.outcomes)}`);

  // 4. Route: clear sites are cleared for the list, the rest wait for the owner.
  if (routeOn) {
    summary.route = { ran: true, ...(await route(db, { now, waitingMax: caps.reviewWaiting, log })) };
  }

  // Queue sizes after the run: each count reads only its status's partial index.
  summary.queues = {};
  for (const q of ["found", "pending", "approved", "review"]) {
    const r = await db.execute({ sql: "SELECT COUNT(*) AS n FROM discovery_sites WHERE status = ?", args: [q] });
    summary.queues[q] = Number(r.rows[0]?.n ?? 0);
  }
  // How many of the found ones are checked last: the rest still goes before them.
  const last = await db.execute({ sql: "SELECT COUNT(*) AS n FROM discovery_sites WHERE status = 'found' AND source = ?", args: [LAST_SOURCE] });
  summary.foundLast = Number(last.rows[0]?.n ?? 0);
  return summary;
}

/** The run's Markdown summary for the Actions job page. */
export function markdownSummary(s) {
  const lines = [`## Discovery run ${s.at}`, "", "| Source | Read | New | Note |", "|---|---:|---:|---|"];
  for (const [k, v] of Object.entries(s.sources)) lines.push(`| ${k} | ${v.read ?? ""} | ${v.added ?? ""} | ${v.error ? `failed: ${v.error}` : v.skipped ? `not due (${v.skipped})` : ""} |`);
  lines.push("", `Rechecks reopened: ${s.recheck}. Checked: ${s.check.rows}.`, "", "| Outcome | Sites |", "|---|---:|");
  for (const [k, n] of Object.entries(s.check.outcomes)) lines.push(`| ${k} | ${n} |`);
  lines.push("", "| Check detail | Sites |", "|---|---:|");
  for (const [k, n] of Object.entries(s.check.details).sort((a, b) => b[1] - a[1])) lines.push(`| ${k} | ${n} |`);
  const kept = [...Object.entries(s.check.fields ?? {}).map(([k, n]) => [`field: ${k}`, n]), ...Object.entries(s.check.notes ?? {}).map(([k, n]) => [`note: ${k}`, n])];
  if (kept.length) {
    lines.push("", "| Kept sites | Sites |", "|---|---:|");
    for (const [k, n] of kept) lines.push(`| ${k} | ${n} |`);
  }
  lines.push(
    "",
    s.route.ran
      ? `Route: ${s.route.approved} clearly portfolios (cleared for the list), ${s.route.review} sent to the owner's review, ${s.route.waiting} unsure and waiting for room in the review queue; owner decisions read: ${s.route.decisions.approved} confirmed, ${s.route.decisions.rejected} rejected.`
      : "Route: off."
  );
  if (s.rendered != null) lines.push("", `Opened in a real browser: ${s.rendered} page(s) a plain fetch could not read.`);
  const last = s.foundLast ? ` ${s.foundLast} of the found ones are ${LAST_SOURCE} names, checked last.` : "";
  lines.push("", `Queues after the run: ${Object.entries(s.queues).map(([k, n]) => `${k} ${n}`).join(", ")}.${last}`);
  return lines.join("\n");
}

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const env = process.env;
  // The trial week is over (lib/discovery/trial-week.mjs): a production run writes nothing.
  if (env.TURSO_DATABASE_URL && !weekOpen()) {
    console.log(`Discovery's trial week ${DISCOVERY_WEEK.id} ended on ${DISCOVERY_WEEK.until} (lib/discovery/trial-week.mjs). Nothing was run.`);
    return;
  }
  const db = env.TURSO_DATABASE_URL
    ? createClient({ url: env.TURSO_DATABASE_URL, authToken: env.TURSO_AUTH_TOKEN })
    : createClient({ url: `file:${env.LOCAL_DB_FILE ?? path.join(process.cwd(), "data", "portfoliorank.db")}` });
  const caps = discoveryCaps(arg("caps") ?? env.DISCOVERY_CAPS);
  const which = arg("sources") ?? "all";
  const sources = which === "all" ? SOURCES : which === "none" ? [] : SOURCES.filter((s) => which.split(",").includes(s.key));
  const token = env.GITHUB_TOKEN || env.GH_TOKEN || "";
  const http = createHttp({
    // GitHub search allows 30 a minute with a token and 10 without.
    gaps: { "api.github.com": token ? 2200 : 6500, "hn.algolia.com": 400, "raw.githubusercontent.com": 50 },
    headers: (u) => (u.host === "api.github.com" && token ? { authorization: `Bearer ${token}`, "x-github-api-version": "2022-11-28" } : {}),
  });
  const graphql = token
    ? async (query) => {
        const res = await fetch("https://api.github.com/graphql", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ query }), signal: AbortSignal.timeout(30000) });
        const body = await res.json();
        return body.data;
      }
    : null;
  const pageFetch = guardedFetch();
  const browser = cappedRenderer(caps.render);
  const io = {
    renderPage: browser.renderPage,
    http,
    graphql,
    fetchPage: pageFetch,
    fetchText: async (url) => {
      const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
      return res.ok ? (await res.text()).slice(0, 300_000) : null;
    },
  };
  const summary = await runDiscovery({
    db,
    io,
    caps,
    sources,
    routeOn: /^on$/i.test(env.DISCOVERY_HANDOFF ?? ""),
    listed: listedKeys(path.join(process.cwd(), "data")),
  });
  await browser.close();
  summary.requests = http.counts;
  summary.rendered = browser.count();
  const md = markdownSummary(summary);
  console.log(md);
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `${md}\n`);
  const out = arg("summary");
  if (out) fs.writeFileSync(out, JSON.stringify(summary, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
