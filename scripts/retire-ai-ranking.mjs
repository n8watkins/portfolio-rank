#!/usr/bin/env node
// The owner's one-time cleanup after the AI comparison job was retired
// (2026-12-13, docs/DECISIONS.md; RANKING.md "Retiring the AI votes"):
//
//   1. deletes the retired AI judge's rows from votes (rater_type 'ai')
//   2. rebuilds the ELO board (ratings) from people's votes (lib/elo-rebuild.mjs)
//   3. rebuilds the tier ranking from people's votes (lib/tiers-store.mjs
//      refreshTiers, the same full rebuild as scripts/refresh-tiers.mjs)
//   4. drops the six old tables: site_ratings, rank_history, ranking_runs,
//      comparisons, rating_resets, site_fingerprints (DROP TABLE IF EXISTS)
//
// It never touches the votes, ratings, tier_ratings, tier_hist, tier_meta or
// tier_undo tables except as said above, and never drops them.
//
//   node scripts/retire-ai-ranking.mjs                          the dry run (the default): prints the counts, writes nothing
//   node scripts/retire-ai-ranking.mjs --backup FILE            the dry run, and checks that backup too
//   node scripts/retire-ai-ranking.mjs --apply                  takes a backup itself, checks it, then writes
//   node scripts/retire-ai-ranking.mjs --apply --backup FILE    uses that backup instead, then writes
//
// --apply never writes without a good backup (scripts/lib/retire-ai-ranking.mjs
// checkBackup: at most 60 minutes old and holding every row about to be
// removed). Without --backup it takes one first, the same snapshot the
// nightly backup makes (scripts/lib/snapshot.mjs), into
// data/backups/before-retire-ai-ranking-<time>.json.gz (git-ignored: it holds
// every vote with its rater id), and prints where. With --backup FILE it
// uses a snapshot written by `node scripts/backup-db.mjs --out FILE` in the
// last 60 minutes. To put a table back, read it out of that file
// (scripts/restore-db.mjs restores a whole snapshot into an empty database).
//
// Run it after the release that removed the AI comparison job is live: the
// code before it creates the old tables again every night.
//
// Safe to run twice: a second run finds nothing left and changes no row of
// votes or ratings.
//
// Database: Turso when TURSO_DATABASE_URL is set (through `pass-env run`),
// else the local file (LOCAL_DB_FILE, or data/portfoliorank.db).
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { createClient } from "@libsql/client";
import { recordedFingerprint, schemaFingerprint } from "../lib/schema.mjs";
import { takeSnapshot } from "./lib/snapshot.mjs";
import { BACKUP_MAX_AGE_MINUTES, applyRetire, checkBackup, nothingLeft, planLines, planRetire } from "./lib/retire-ai-ranking.mjs";

const args = process.argv.slice(2);
const known = new Set(["--apply", "--dry-run", "--backup"]);
const backupAt = args.indexOf("--backup");
const backup = backupAt >= 0 ? args[backupAt + 1] : null;
const unknown = args.filter((a, i) => !known.has(a) && !(backupAt >= 0 && i === backupAt + 1));
const apply = args.includes("--apply");
if (unknown.length || (backupAt >= 0 && (!backup || backup.startsWith("--"))) || (apply && args.includes("--dry-run"))) {
  console.error("usage: node scripts/retire-ai-ranking.mjs [--dry-run | --apply] [--backup FILE]");
  process.exit(2);
}

const url = process.env.TURSO_DATABASE_URL;
const localFile = process.env.LOCAL_DB_FILE ?? path.join(process.cwd(), "data", "portfoliorank.db");
const db = url ? createClient({ url, authToken: process.env.TURSO_AUTH_TOKEN }) : createClient({ url: `file:${localFile}` });

console.log(`retire-ai-ranking: ${apply ? "APPLY (this writes)" : "dry run (nothing is written; --apply writes)"}`);
console.log(`database: ${url ? "the one in TURSO_DATABASE_URL" : `local file ${localFile}`}`);

const plan = await planRetire(db);
for (const line of planLines(plan)) console.log(line);

// The deployed code must already be the one without the old tables, or its nightly run creates them again.
const recorded = await recordedFingerprint(db);
if (recorded !== schemaFingerprint()) {
  console.log(`note: this database's schema (${recorded ?? "none recorded"}) is not this checkout's (${schemaFingerprint()}). Run this from the released version, after its deploy, or the old tables come back empty.`);
}

let checked = null;
let backupFile = backup;
if (!backup && apply) {
  // No backup given: take one now, before anything is written.
  const now = new Date();
  backupFile = path.join(process.cwd(), "data", "backups", `before-retire-ai-ranking-${now.toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-")}.json.gz`);
  mkdirSync(path.dirname(backupFile), { recursive: true });
  writeFileSync(backupFile, gzipSync(JSON.stringify(await takeSnapshot(db, { now })), { level: 9 }));
  console.log(`backup: taken now, written to ${backupFile}. Keep it until the change is checked.`);
}
if (backupFile) {
  checked = checkBackup(backupFile, plan);
  console.log(checked.ok ? `backup: ${backupFile}, taken ${checked.ageMinutes} minute(s) ago, holds ${checked.aiVotes} AI vote row(s) and every old table that is there. Good.` : `backup: REFUSED: ${checked.reason}`);
} else {
  console.log(`backup: none given. --apply takes one itself first, or uses --backup FILE from "node scripts/backup-db.mjs --out FILE", at most ${BACKUP_MAX_AGE_MINUTES} minutes old.`);
}

if (!apply) {
  console.log(nothingLeft(plan) ? "Nothing left to do: no AI vote, the ELO board matches people's votes, and the old tables are gone." : "Dry run: nothing was written.");
  process.exit(checked && !checked.ok ? 1 : 0);
}
if (!checked?.ok) {
  console.error("Not applied: a good backup is required (see the backup line above).");
  process.exit(1);
}

const out = await applyRetire(db, { log: (line) => console.log(`applied: ${line}`) });
const after = await planRetire(db);
if (!nothingLeft(after)) {
  console.error("Something is left after applying; run the dry run to see what:");
  for (const line of planLines(after)) console.error(line);
  process.exit(1);
}
console.log(`Done: ${out.deleted} AI vote row(s) deleted, ${out.dropped.length} table(s) dropped, the ELO board and the tier ranking rebuilt from people's votes.`);
process.exit(0);
