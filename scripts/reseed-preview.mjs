#!/usr/bin/env node
// Read-only preview of "a fixed site climbs" (lib/ranking/reseed.mjs, switched
// off): how many sites were measured again since their place was set, how many
// would move, how far, and how many would wait for a look. Nothing is written:
// every statement that is not a read is refused before it is sent
// (lib/ranking/reseed-preview.mjs readOnly), so a read-only key is enough. No
// AI request.
//
//   node scripts/reseed-preview.mjs                     the summary, then the numbers as JSON
//   node scripts/reseed-preview.mjs --json              only the JSON
//   node scripts/reseed-preview.mjs --text              only the summary
//   node scripts/reseed-preview.mjs --min-change 2      points a score must differ by (default RESEED_MIN_CHANGE)
//   node scripts/reseed-preview.mjs --hold-above 15     points above which a change waits (default RESEED_HOLD_ABOVE)
//   node scripts/reseed-preview.mjs --seeded-at 2026-12-13   when the last full rebuild ran, if you know it
//
// Database: Turso when TURSO_DATABASE_URL is set (with TURSO_AUTH_TOKEN), else
// the local file LOCAL_DB_FILE or data/portfoliorank.db.
import fs from "node:fs";
import path from "node:path";
import { createClient } from "@libsql/client";
import { RESEED_HOLD_ABOVE, RESEED_MIN_CHANGE } from "../lib/ranking/config.mjs";
import { previewText, reseedPreview } from "../lib/ranking/reseed-preview.mjs";

const stop = (message) => {
  console.error(`reseed-preview: ${message}`);
  process.exit(1);
};
const arg = (name) => {
  const i = process.argv.indexOf(name);
  if (i < 0) return null;
  return process.argv[i + 1] ?? stop(`${name} needs a value`);
};
const number = (name, fallback) => {
  const v = arg(name);
  if (v === null) return fallback;
  const n = Number(v);
  return v.trim() !== "" && Number.isFinite(n) && n >= 0 ? n : stop(`${name} needs a number of points, not "${v}"`);
};

const minChange = number("--min-change", RESEED_MIN_CHANGE);
const holdAbove = number("--hold-above", RESEED_HOLD_ABOVE);
const given = arg("--seeded-at");
const seededAt = given === null ? null : Date.parse(given);
if (Number.isNaN(seededAt)) stop(`--seeded-at needs a date like 2026-12-13, not "${given}"`);

const url = process.env.TURSO_DATABASE_URL;
const file = process.env.LOCAL_DB_FILE ?? path.join(process.cwd(), "data", "portfoliorank.db");
// Opening a missing file would create an empty one.
if (!url && !fs.existsSync(file)) stop(`no database: set TURSO_DATABASE_URL, or LOCAL_DB_FILE to an existing file (looked for ${file})`);
const db = createClient(url ? { url, authToken: process.env.TURSO_AUTH_TOKEN } : { url: `file:${file}` });

try {
  const report = await reseedPreview(db, { minChange, holdAbove, seededAt });
  if (!process.argv.includes("--json")) console.log(previewText(report));
  if (!process.argv.includes("--json") && !process.argv.includes("--text")) console.log("\nJSON:");
  if (!process.argv.includes("--text")) console.log(JSON.stringify(report, null, 2));
} catch (e) {
  stop(String(e?.message ?? e));
} finally {
  db.close();
}
