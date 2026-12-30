#!/usr/bin/env node
// Delete the screenshots (R2) and the row of every portfolio delisted for 30+
// days that we removed: in data/excluded.json, or an old spelling of a listed
// site (pipeline/roster.mjs purgeDelisted). A row the community list dropped
// is never deleted for that (owner, 2026-11-22). Votes and ratings are kept,
// so the vote log stays complete and rankings stay recomputable. Run by the
// nightly health workflow after the health check.
//
// Also the pictures of sites hidden for 30+ days (pipeline/hidden-pictures.mjs).
// DELETING THOSE IS OFF, in code: the run only lists the sites and counts.
//
// Last, a count of the stored picture sets that no row uses
// (pipeline/unmatched-pictures.mjs). It only reports and cannot delete.
//
// Usage: node pipeline/purge-delisted.mjs [--dry-run]
import fs from "fs";
import path from "path";
import * as commands from "@aws-sdk/client-s3";
import { pipelineDb, purgeDelisted } from "./roster.mjs";
import { deleteAllShots, imagesBucket, listShots } from "./shot-store.mjs";
import { cleanHiddenPictures, hiddenPicturesReport } from "./hidden-pictures.mjs";
import { readList } from "./list-util.mjs";
import { RETAIN_DAYS, sweepOldImages, sweepRows } from "./old-images.mjs";
import { unmatchedPictures, unmatchedPicturesReport } from "./unmatched-pictures.mjs";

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
const send = (c) => s3.send(c);
const deleteShots = async (key, { before } = {}) => {
  let files = 0;
  for (const bucket of buckets) files += await deleteAllShots({ send, commands, bucket, shotKey: key, before });
  return files;
};
const countShots = async (key) => {
  let files = 0;
  for (const bucket of buckets) files += (await listShots({ send, commands, bucket, shotKey: key })).length;
  return files;
};

const excluded = readList(path.join(ROOT, "data", "excluded.json"));
const db = pipelineDb(ROOT);
const result = await purgeDelisted(db, { excluded, deleteShots, dryRun: DRY });
let md = `### Purge\n\n${result.due} row(s) we removed delisted for 30+ days: ${result.purged} purged, ${result.failed} failed${DRY ? " (dry run)" : ""}. ${result.notOurs} delisted row(s) kept: not removed by us.\n`;

// Sites hidden for 30+ days lose their pictures (pipeline/hidden-pictures.mjs DELETE_HIDDEN_PICTURES); a --dry-run only lists them.
// A refusal or a failure turns the job red at the end, and never stops the sweep below.
let hiddenFailed = false;
try {
  const hidden = await cleanHiddenPictures(db, { deleteShots, countShots, dryRun: DRY });
  hiddenFailed = hidden.enabled && (hidden.refused || hidden.failed.length > 0);
  md += `\n${hiddenPicturesReport(hidden)}`;
} catch (e) {
  hiddenFailed = true;
  md += `\nPictures of hidden sites: failed (${String(e?.message ?? e).slice(0, 120)}); the next night tries again.\n`;
}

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
const summary = (text) => {
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
};
summary(md);

// Once what was deleted is written down: the picture sets no row uses (pipeline/unmatched-pictures.mjs), which gets
// a listing and nothing else of the storage. A count that fails is said in the summary and as a warning, and leaves
// the job green: nothing is half done, and a red job makes the fallback run the whole health check again.
const listPage = (bucket, token, signal) => s3.send(new commands.ListObjectsV2Command({ Bucket: bucket, ContinuationToken: token }), { abortSignal: signal });
const unmatched = await unmatchedPictures(db, { buckets, listPage });
if (unmatched.error) console.log(`::warning::The picture sets that belong to no site were not counted: ${unmatched.error}`);
summary(unmatchedPicturesReport(unmatched));
process.exit(result.failed || hiddenFailed || sweepFailed ? 1 : 0);
