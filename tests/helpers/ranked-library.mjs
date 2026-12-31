// A ranked library on a database file, for the tests of "a fixed site climbs"
// (reseed-run.test.mjs, reseed-preview.test.mjs): 150 graded sites placed by
// the real full rebuild 40 days ago, real votes on top, and a site that joined
// later, before Lighthouse had measured it.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createClient } from "@libsql/client";
import { migrate } from "../../lib/schema.mjs";
import { ensureRosterSchema } from "../../pipeline/roster.mjs";
import { rankFromCode, refreshTiers } from "../../lib/tiers-store.mjs";
import { applyFaceoff } from "../../lib/tiers-db.mjs";

export const HOUR = 60 * 60 * 1000;
export const DAY = 24 * HOUR;
export const NOW = Date.now();
export const REBUILT = NOW - 40 * DAY;
export const YEAR = new Date(NOW).getUTCFullYear();
export const iso = (ms) => new Date(ms).toISOString();
export const site = (i) => `https://p${String(i).padStart(3, "0")}.example/`;

export const grade = { is_portfolio: true, tier: "B", model: "gemini-test", rubric_version: 2, quality_score: 3, checks_score: 50, judged_at: iso(REBUILT - 30 * DAY) };
for (const k of ["visual_design", "five_second_test", "storytelling", "writing", "memorability"]) grade[k] = { score: 3, note: "" };
export const facts = (extra = {}) => ({ v: 3, resume: true, github: true, contact: true, own_domain: true, footer_year: YEAR, project_links: { checked: 3, ok: 3, broken: 0, blocked: 0 }, signals: { score: 5 }, ...extra });
export const psi = (performance, extra = {}) => ({ ok: true, scores: { performance, accessibility: 90, seo: 90, "best-practices": 90 }, runs: 3, runsAttempted: 3, runScores: [performance - 3, performance, performance + 3], ...extra });
export const inspect = (extra = {}) => ({ ok: true, ogTitle: "x", ogDescription: "x", ogImageLoads: true, customDomain: true, https: true, copyrightYear: YEAR, ...extra });

export const cacheStmt = (k, v, at) => ({ sql: "INSERT INTO cache (k, v, at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, at = excluded.at", args: [k, JSON.stringify(v), at] });
export const cache = (db, k, v, at) => db.execute(cacheStmt(k, v, at));
export const insertStmt = (url, { rubric = null, f = facts(), meta = { overflow390: false, consoleErrors: 0 }, at }) => ({
  sql: "INSERT INTO portfolios (url, status, shot_key, captured_at, ai_rubric, facts, facts_at, meta) VALUES (?, 'live', 'k', ?, ?, ?, ?, ?)",
  args: [url, iso(at), rubric ? JSON.stringify(rubric) : null, JSON.stringify(f), iso(at), JSON.stringify(meta)],
});

/** 150 graded sites (phone speed 20 to 95), placed 40 days ago, everything measured before that. */
export async function library() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ranked-library-")), "db.sqlite");
  const db = createClient({ url: `file:${file}` });
  await migrate(db);
  await ensureRosterSchema(db);
  const old = REBUILT - DAY;
  const rows = [];
  for (let i = 0; i < 150; i++) {
    const url = site(i);
    // Site 7 has no share image and no resume; site 9 nothing but its page.
    const bare = i === 9;
    rows.push(
      insertStmt(url, { rubric: grade, at: old, f: bare ? facts({ resume: false, github: false, contact: false, project_links: { checked: 0, ok: 0, broken: 0, blocked: 0 } }) : facts({ resume: i !== 7 }) }),
      cacheStmt(`psi:${url}`, psi(20 + (i % 76)), old),
      cacheStmt(`psi-desktop:${url}`, psi(60 + (i % 40)), old),
      cacheStmt(`inspect:${url}`, inspect(i === 7 || bare ? { ogImageLoads: false } : {}), old)
    );
  }
  await db.batch(rows, "write");
  await refreshTiers(db, { now: REBUILT });
  return { db, file };
}

let voteId = 0;
export async function vote(db, winner, loser) {
  voteId++;
  const at = REBUILT + voteId * HOUR;
  await db.execute({ sql: "INSERT INTO votes (id, winner, loser, rater_type, rater_id, created_at) VALUES (?, ?, ?, 'human', ?, ?)", args: [voteId, winner, loser, `t${voteId}`, iso(at)] });
  await applyFaceoff(db, { winner, loser, voteId, at: iso(at) });
}
export const update = (db, url, f, at) => db.execute({ sql: "UPDATE portfolios SET facts = ?, facts_at = ? WHERE url = ?", args: [JSON.stringify(f), iso(at), url] });

export const NEW = "https://newcomer.example/";
/** A site that joined after the rebuild, before Lighthouse had measured it; it is slow. */
export async function newcomer(db) {
  await db.execute(insertStmt(NEW, { at: REBUILT + 5 * DAY }));
  await cache(db, `inspect:${NEW}`, inspect(), REBUILT + 5 * DAY);
  assert.equal(await rankFromCode(db, NEW, { now: REBUILT + 5 * DAY }), true);
  await cache(db, `psi:${NEW}`, psi(20), REBUILT + 6 * DAY);
  await cache(db, `psi-desktop:${NEW}`, psi(30), REBUILT + 6 * DAY);
}
