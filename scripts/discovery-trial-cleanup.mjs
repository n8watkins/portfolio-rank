#!/usr/bin/env node
// Ends the discovery trial (docs/DISCOVERY.md "The trial"): takes every trial
// site, or one field's, off the list through the normal reversible path,
// never a hard delete. A dry run unless --write.
//
//   node scripts/discovery-trial-cleanup.mjs [--field video] [--write]
//   node scripts/discovery-trial-cleanup.mjs [--field video] --restore [--write]
//
// What --write does, by where the site is:
//   listed, on the site   a "remove" row on /admin/review (batch
//                         discovery-trial-cleanup, group discovery_trial),
//                         applied at once by RULE through the same path as
//                         the owner's Confirm: off the list, tiers and boards
//                         now, and the health run's weekly export moves it
//                         to data/excluded.json. Each row has Undo on the page.
//   listed, not on the site yet (its data pull request hasn't been synced):
//                         left alone and reported; run again after the sync.
//   cleared or waiting (approved, review, pending): `held`, so it is never
//                         listed; its address and tag stay. A waiting review
//                         row is closed.
// --restore reverses it: the removals are undone (undoReviews, the page's
// Undo) and held rows go back to approved.
//
// With TURSO_DATABASE_URL and TURSO_AUTH_TOKEN, or LOCAL_DB_FILE.
import path from "node:path";
import { pathToFileURL } from "node:url";
import { settle } from "../lib/discovery/sites.mjs";
import { trialSites } from "../lib/discovery/trial.mjs";
import { DISCOVERY_BATCH, applyByRule, ensureReviewSchema, reviewOf, undoReviews } from "../lib/reviews/store.mjs";

/** The batch and the actor of the cleanup's removals. */
export const CLEANUP_BATCH = "discovery-trial-cleanup";
export const RULE = "rule:discovery-trial-cleanup";

/** Pure: what the cleanup does to each trial site. */
export function planCleanup(sites, { restore = false } = {}) {
  const plan = { remove: [], hold: [], notOnSiteYet: [], undo: [], release: [], untouched: [] };
  for (const s of sites) {
    if (restore) {
      if (s.status === "held") plan.release.push(s);
      else if (s.status === "listed") plan.undo.push(s);
      else plan.untouched.push(s);
    } else if (s.status === "listed") (s.onSite ? plan.remove : plan.notOnSiteYet).push(s);
    else if (["approved", "review", "pending"].includes(s.status)) plan.hold.push(s);
    else plan.untouched.push(s);
  }
  return plan;
}

/**
 * Runs the plan. Returns counts, and the results of the removals and undos.
 * @param {any} db
 * @param {{ field?: string | null, restore?: boolean, write?: boolean, now?: Date, rank?: any }} o
 */
export async function cleanupTrial(db, { field = null, restore = false, write = false, now = new Date(), rank } = {}) {
  await ensureReviewSchema(db);
  const plan = planCleanup(await trialSites(db, { field }), { restore });
  const counts = Object.fromEntries(Object.entries(plan).map(([k, v]) => [k, v.length]));
  if (!write) return { dryRun: true, counts, plan };
  const at = now.toISOString();
  const results = [];
  for (const s of plan.remove) {
    const ins = await db.execute({
      sql: `INSERT INTO status_reviews (batch, url, grp, current, proposed, agreed, reason, off_list, shot_key, verdicts, signals, created_at)
            VALUES (?, ?, 'discovery_trial', 'listed', 'remove', 0, ?, 0, NULL, '{}', ?, ?)
            ON CONFLICT (batch, url) DO UPDATE SET status = 'pending', decided_at = NULL, decided_by = NULL, applied = NULL, undone_at = NULL, undone_by = NULL
            WHERE status_reviews.undone_at IS NOT NULL
            RETURNING id`,
      args: [CLEANUP_BATCH, s.url, `Discovery trial ended (${s.rules.join(", ")}): taken off the list, not judged as a portfolio.`, JSON.stringify({ trial: { rules: s.rules, field: s.field } }), at],
    });
    const id = ins.rows[0]?.id;
    if (id == null) continue; // already removed by an earlier cleanup
    const review = reviewOf((await db.execute({ sql: "SELECT * FROM status_reviews WHERE id = ?", args: [id] })).rows[0]);
    results.push(await applyByRule(db, review, { actor: RULE, now, ...(rank ? { rank } : {}) }));
  }
  if (plan.hold.length) {
    await settle(db, plan.hold.map((s) => ({ key: s.key, status: "held" })), { now });
    for (const s of plan.hold.filter((x) => x.status === "review")) {
      await db.execute({
        sql: "UPDATE status_reviews SET status = 'closed', decided_at = ?, decided_by = ?, applied = ? WHERE batch = ? AND url = ? AND status = 'pending'",
        args: [at, RULE, JSON.stringify({ closed: "discovery trial ended" }), DISCOVERY_BATCH, s.url],
      });
    }
  }
  if (plan.undo.length) {
    const ids = (
      await db.execute({
        sql: `SELECT id FROM status_reviews WHERE batch = ? AND status IN ('auto_applied', 'confirmed') AND url IN (${plan.undo.map(() => "?").join(",")})`,
        args: [CLEANUP_BATCH, ...plan.undo.map((s) => s.url)],
      })
    ).rows.map((r) => Number(r.id));
    if (ids.length) results.push(...(await undoReviews(db, { ids, actor: RULE, now, ...(rank ? { rank } : {}) })));
  }
  if (plan.release.length) await settle(db, plan.release.map((s) => ({ key: s.key, status: "approved" })), { now });
  return { dryRun: false, counts, results };
}

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const { pipelineDb } = await import("../pipeline/roster.mjs");
  const db = pipelineDb(path.join(import.meta.dirname, ".."));
  const r = await cleanupTrial(db, { field: arg("field") ?? null, restore: process.argv.includes("--restore"), write: process.argv.includes("--write") });
  console.log(JSON.stringify(r.counts, null, 2));
  if (r.dryRun) {
    for (const [k, list] of Object.entries(r.plan)) for (const s of list) console.log(`${k}\t${s.field}\t${s.status}\t${s.url}`);
    console.log("Dry run: nothing changed. Add --write to do it.");
  } else {
    const failed = r.results.filter((x) => x && !x.ok);
    console.log(`${r.results.length} review rows applied or undone, ${failed.length} failed${failed.length ? `: ${JSON.stringify(failed.slice(0, 5))}` : ""}`);
  }
}
