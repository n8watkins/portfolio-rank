// Imports the discovery pilot of 2026-11-12 (~/research/portfoliorank-discovery)
// into the seen-set, once, so the pipeline never checks the sites the pilot
// dropped again (docs/DISCOVERY.md "The pilot").
//
//   node scripts/discovery-import.mjs <pilot folder> [--dry-run]
//
// With TURSO_DATABASE_URL and TURSO_AUTH_TOKEN, or
// LOCAL_DB_FILE. Safe to repeat: rows already in discovery_sites are left
// alone.
//
// What each pilot site becomes, under the table's privacy rules
// (lib/discovery/sites.mjs):
//   - judged again under the rules of 2026-12-13 (pilotVerdict: a template
//     and a page not in English are notes, the scope is any technical work,
//     a blog on its own is out), from what the pilot kept of each page;
//   - a site those rules drop: `dropped` with the coarse reason; dead,
//     blocked, parked and empty keep the address and get a recheck date
//     counted from the pilot; anything else keeps only the hash, the
//     reason and the dates;
//   - a site they keep (about 4,800): `found`, so the next runs put it
//     through this pipeline's code checks and filter before it waits for
//     grading (an import made before 2026-11-22 wrote the pilot's kept
//     sites as `screen`, for the AI screen that is gone; those rows stay
//     inert);
//   - the 1,690 GitHub rows that did not fit the pilot's cap: `found`, with
//     their repo, so the next run checks them.
// Watermarks: github:portfolio is set to the creation days the pilot read
// (2026-09-18 to 2026-11-11) and hn:comments to the pilot's time, so the
// first run continues from there; every other source starts fresh.
import fs from "node:fs";
import path from "node:path";
import { createClient } from "@libsql/client";
import { RECHECK_DAYS, RECHECKED_REASONS, ensureDiscoveryTables, seenId } from "../lib/discovery/sites.mjs";
import { looksLikePortfolio } from "../pipeline/discovery/check.mjs";
import { filterPage } from "../pipeline/discovery/filter.mjs";
import { normalizeCandidate } from "../pipeline/discovery/normalize.mjs";
import { moveWatermark, readWatermark } from "../pipeline/discovery/watermark.mjs";

/** The seen-set source of a pilot source label. */
export function sourceOf(label) {
  const s = String(label);
  if (s.startsWith("topic:") || s.startsWith("user.github.io")) return "github";
  if (s.startsWith("hn:")) return "hn";
  if (s.startsWith("devto:")) return "devto";
  if (s.startsWith("curated:")) return "curated";
  return null;
}

// The pilot's check reasons, most telling first, as the seen-set's codes.
// "template" is not here: since 2026-12-13 it is a note, not a drop; demo
// text left in (lorem ipsum, a placeholder name) is an unfinished page,
// looked at again later like an empty one.
const CHECK_REASONS = [
  [/^(robots_disallow|bot_challenge|http_40[13]|http_429)$/, "blocked"],
  [/^(dns_not_found|http_\d+|http_5xx|fetch_error|timeout)$/, "dead"],
  [/^parked_or_error_page$/, "parked"],
  [/^(empty_page|default_title_js_shell|default_title_little_text|lorem_ipsum|placeholder_name)$/, "empty"],
  [/^duplicate_final_url$/, "duplicate"],
  [/^(redirects_to_platform|shared_link_many_authors|not_html)$/, "not_portfolio"],
];

/** Pilot check reasons that the new rules weigh again from the page's own words instead of taking as they are. */
const SOFT = new Set(["template", "no_portfolio_words", "no_person_signal"]);

/** The coarse reason of a pilot row's hard check failures, or null when it had none. */
export function checkReason(reasons) {
  const hard = (reasons ?? []).filter((r) => !SOFT.has(r));
  if (!hard.length) return null;
  for (const [re, code] of CHECK_REASONS) if (hard.some((r) => re.test(r))) return code;
  return "not_portfolio";
}

/**
 * What the current rules make of a pilot row, from what the pilot kept of
 * its page (title, description, the first text, the repo's languages):
 * `found` for a site they would keep, so this pipeline fetches it once more
 * before it can wait for grading, or a drop with its reason. Mirrors the
 * recount of 2026-12-13 (4,784 of the 10,000 kept), with the pipeline's own
 * filter.
 * @returns {{ status: "found" } | { status: "dropped", reason: string }}
 */
export function pilotVerdict(c) {
  const hard = checkReason(c.reasons);
  if (hard) return { status: "dropped", reason: hard };
  if (!c.live) return { status: "dropped", reason: "dead" };
  const reasons = new Set(c.reasons ?? []);
  const text = `${c.title ?? ""} ${c.description ?? ""} ${c.snippet ?? ""}`;
  if (reasons.has("no_portfolio_words") && !looksLikePortfolio(text)) return { status: "dropped", reason: "not_portfolio" };
  if (reasons.has("no_person_signal")) return { status: "dropped", reason: "not_portfolio" };
  const f = filterPage({
    title: c.title ?? "",
    description: c.description ?? "",
    text: c.snippet ?? "",
    linksGithub: Boolean(c.links_github),
    repoDescription: Array.isArray(c.tech) ? c.tech.join(" ") : String(c.tech ?? ""),
  });
  return f.keep ? { status: "found" } : { status: "dropped", reason: f.reason };
}

const readJsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

/** The pilot's rows as seen-set rows (pure apart from reading the files). */
export function pilotRows(dir) {
  const at = fs.statSync(path.join(dir, "candidates.jsonl")).mtime;
  const rows = [];
  const add = (raw, fields) => {
    const n = normalizeCandidate(raw.url);
    const source = sourceOf(raw.source);
    if (n.ok && source) rows.push({ id: seenId(n.url), url: n.url, source, ...fields });
  };
  const candidates = readJsonl(path.join(dir, "candidates.jsonl"));
  // Under the current rules (pilotVerdict): a site they keep is `found`, so this pipeline's own code
  // checks and filter look at it once more (one fetch) before it can wait for grading, like any new site.
  for (const c of candidates) {
    const v = pilotVerdict(c);
    add(c, v.status === "found" ? { status: "found", work: null } : v);
  }
  const checked = new Set(candidates.map((c) => c.url));
  for (const g of readJsonl(path.join(dir, "collected.jsonl"))) {
    if (checked.has(g.url)) continue;
    add(g, { status: "found", work: g.repo ? { repo: g.repo, description: String(g.description ?? "").slice(0, 200), topics: (g.topics ?? []).slice(0, 20) } : null });
  }
  return { at, rows };
}

/** Writes the rows (existing ones untouched) and the two watermarks. Returns how many were new. */
export async function importPilot(db, { at, rows }) {
  await ensureDiscoveryTables(db);
  const iso = at.toISOString();
  let added = 0;
  for (let i = 0; i < rows.length; i += 200) {
    const stmts = [];
    const isRow = [];
    for (const r of rows.slice(i, i + 200)) {
      const again = r.status === "dropped" && RECHECKED_REASONS.has(r.reason);
      const keepUrl = r.status !== "dropped" || again;
      const recheckAt = again ? new Date(at.getTime() + RECHECK_DAYS[r.reason] * 86400000).toISOString() : null;
      stmts.push({
        sql: `INSERT INTO discovery_sites (id, status, reason, source, first_seen, checked_at, recheck_at, tries, url)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
        args: [r.id, r.status, r.status === "dropped" ? r.reason : null, r.source, iso, iso, recheckAt, r.status === "dropped" ? 1 : 0, keepUrl ? r.url : null],
      });
      isRow.push(true);
      if (r.work) {
        stmts.push({ sql: "INSERT INTO discovery_work (id, data) VALUES (?, ?) ON CONFLICT(id) DO NOTHING", args: [r.id, JSON.stringify(r.work)] });
        isRow.push(false);
      }
    }
    const res = await db.batch(stmts, "write");
    res.forEach((x, j) => {
      if (isRow[j]) added += x.rowsAffected;
    });
  }
  // Watermarks only where nothing newer is recorded.
  if (!(await readWatermark(db, "github:portfolio")).readAt) await moveWatermark(db, "github:portfolio", { newest: "2026-11-11", oldest: "2026-09-18" }, { now: at });
  if (!(await readWatermark(db, "hn:comments")).readAt) await moveWatermark(db, "hn:comments", { after: Math.floor(at.getTime() / 1000) }, { now: at });
  return added;
}

async function main() {
  const dir = process.argv[2];
  if (!dir) throw new Error("usage: node scripts/discovery-import.mjs <pilot folder> [--dry-run]");
  const pilot = pilotRows(dir);
  const by = {};
  for (const r of pilot.rows) by[`${r.status}${r.reason ? `:${r.reason}` : ""}`] = (by[`${r.status}${r.reason ? `:${r.reason}` : ""}`] ?? 0) + 1;
  console.log(JSON.stringify({ rows: pilot.rows.length, by }, null, 2));
  if (process.argv.includes("--dry-run")) return;
  const env = process.env;
  const db = env.TURSO_DATABASE_URL
    ? createClient({ url: env.TURSO_DATABASE_URL, authToken: env.TURSO_AUTH_TOKEN })
    : createClient({ url: `file:${env.LOCAL_DB_FILE ?? path.join(process.cwd(), "data", "portfoliorank.db")}` });
  console.log(`imported ${await importPilot(db, pilot)} new row(s)`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
