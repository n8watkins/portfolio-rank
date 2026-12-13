#!/usr/bin/env node
// Delete the screenshots (R2) and the row of every portfolio delisted for 30+
// days that we removed: in data/excluded.json, or an old spelling of a listed
// site (pipeline/roster.mjs purgeDelisted). A row the community list dropped
// is never deleted for that (owner, 2026-11-22). Votes and ratings are kept,
// so the vote log stays complete and rankings stay recomputable. Run by the
// nightly health workflow after the health check.
//
// Usage: node pipeline/purge-delisted.mjs [--dry-run]
import fs from "fs";
import path from "path";
import * as commands from "@aws-sdk/client-s3";
import { pipelineDb, purgeDelisted } from "./roster.mjs";
import { deleteAllShots, imagesBucket } from "./shot-store.mjs";
import { readList } from "./list-util.mjs";
import { RETAIN_DAYS, sweepOldImages, sweepRows } from "./old-images.mjs";

const ROOT = path.join(import.meta.dirname, "..");
const DRY = process.argv.includes("--dry-run");

if (!process.env.R2_ACCOUNT_ID || !process.env.R2_ACCESS_KEY_ID) {
  console.error("::error::R2_* credentials are needed to delete screenshots");
  process.exit(1);
}
const s3 = new commands.S3Client({
  region: "auto",
  endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
  },
});
// Everything under the shot key, in both buckets: the old frames and the
// old full.jpg in SHOTS, every version of the tall images and thumbnails in
// the images bucket once it exists (pipeline/shot-store.mjs).
const buckets = [process.env.R2_BUCKET ?? "portfolio-rank", imagesBucket()].filter(Boolean);
const deleteShots = async (key) => {
  for (const bucket of buckets) await deleteAllShots({ send: (c) => s3.send(c), commands, bucket, shotKey: key });
};

const excluded = readList(path.join(ROOT, "data", "excluded.json"));
const db = pipelineDb(ROOT);
const result = await purgeDelisted(db, { excluded, deleteShots, dryRun: DRY });
let md = `### Purge\n\n${result.due} row(s) we removed delisted for 30+ days: ${result.purged} purged, ${result.failed} failed${DRY ? " (dry run)" : ""}. ${result.notOurs} delisted row(s) kept: not removed by us.\n`;

// After the purge: the old image versions no row names that are older than the
// longest cache life (pipeline/old-images.mjs). A capture never deletes them,
// so a cached profile page never points at a missing picture.
let sweepFailed = false;
const images = imagesBucket();
if (images && !DRY) {
  try {
    const swept = await sweepOldImages({ send: (c) => s3.send(c), commands, bucket: images, rows: await sweepRows(db) });
    md += `\nOld image versions (older than ${RETAIN_DAYS} days, named by no row): ${swept.deleted} file(s) deleted, ${swept.kept} kept as too young, ${swept.listed} listed.\n`;
  } catch (e) {
    sweepFailed = true;
    md += `\nOld image versions: sweep failed (${String(e?.message ?? e).slice(0, 120)}); the next night tries again.\n`;
  }
}
console.log(md);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${md}\n`);
process.exit(result.failed || sweepFailed ? 1 : 0);
