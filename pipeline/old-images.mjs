// The sweep of old image versions in the public images bucket.
//
// A capture that replaces a site's pictures leaves the previous version's
// files where they are (pipeline/shot-store.mjs storeVersion): profile pages
// cached by the Worker's edge cache (a day plus a week stale, worker/edge-cache.ts)
// and by Next.js ISR still name them, and a visitor's browser or a crawler can
// hold a page for longer. Deleting them at capture time made every picture 404
// until the page was rebuilt (seen 2026-12-09, after the whole-list re-measure).
//
// This sweep deletes, later, what no row names any more and what is older than
// RETAIN_DAYS (longer than the longest cache life). The age is the file's own
// upload time, so a version a running capture just uploaded and has not yet
// written to its row is never touched. Only shot keys that a row still has
// are swept; everything of a delisted site goes through deleteAllShots
// (pipeline/purge-delisted.mjs), which is unaffected and keeps the 30 day promise.
//
// Cost: an old version is four AVIF files plus up to three first-five-seconds
// pictures, kept RETAIN_DAYS longer than before: about two extra versions per
// site at most, as a site is re-captured every 90 days at the most.
import { ALL_IMAGE_FILES } from "./fullpage.mjs";
import { pictureFiles } from "./first-five.mjs";

/** Days an unnamed version stays: the edge cache's day plus its week of stale serving, with a week to spare. */
export const RETAIN_DAYS = 14;

const KEY = /^([0-9a-f]{16})\/([0-9a-z]+\/[a-z0-9-]+\.avif)$/;

const parse = (text) => {
  try {
    const v = JSON.parse(String(text ?? "null"));
    return v && typeof v === "object" ? v : null;
  } catch {
    return null;
  }
};

/**
 * What the stored rows name: a Map from shot key to the Set of `<v>/<file>`
 * paths its row points at (the full-page version's files and the first five
 * seconds' pictures). A row with no readable version is left out, so its
 * folder is never swept.
 */
export function namedFiles(rows) {
  const out = new Map();
  for (const r of rows) {
    const key = String(r.shot_key ?? r.shotKey ?? "");
    const meta = parse(r.meta);
    const v = meta?.fullPage?.v;
    if (!/^[0-9a-f]{16}$/.test(key) || !v || typeof v !== "string") continue;
    const named = out.get(key) ?? new Set();
    for (const f of ALL_IMAGE_FILES) named.add(`${v}/${f}`);
    for (const f of pictureFiles(parse(r.facts)?.first_five)) named.add(f);
    out.set(key, named);
  }
  return out;
}

/** The sweep's rows: every portfolio with a shot key. */
export async function sweepRows(db) {
  const res = await db.execute("SELECT shot_key, meta, facts FROM portfolios WHERE shot_key IS NOT NULL");
  return res.rows;
}

/**
 * Deletes the images in `bucket` that no row names and that are at least
 * `retainDays` old. Lists the whole bucket once, deletes in batches of 1000.
 * Returns { listed, deleted, kept } (kept: unnamed but still too young).
 * A deletion error throws; the next night's sweep tries again.
 */
export async function sweepOldImages({ send, commands, bucket, rows, now = Date.now(), retainDays = RETAIN_DAYS }) {
  const named = namedFiles(rows);
  const cutoff = now - retainDays * 86400000;
  const doomed = [];
  let listed = 0;
  let kept = 0;
  let token;
  do {
    const page = await send(new commands.ListObjectsV2Command({ Bucket: bucket, ContinuationToken: token }));
    for (const o of page.Contents ?? []) {
      listed++;
      const m = KEY.exec(o.Key ?? "");
      const files = m && named.get(m[1]);
      if (!files || files.has(m[2])) continue;
      const at = o.LastModified ? new Date(o.LastModified).getTime() : NaN;
      // No usable upload time: keep it, never guess.
      if (!(at <= cutoff)) {
        kept++;
        continue;
      }
      doomed.push(o.Key);
    }
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  for (let i = 0; i < doomed.length; i += 1000) {
    const out = await send(new commands.DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: doomed.slice(i, i + 1000).map((Key) => ({ Key })), Quiet: true } }));
    if (out?.Errors?.length) throw new Error(`R2 delete: ${out.Errors[0].Code} ${out.Errors[0].Message}`);
  }
  return { listed, deleted: doomed.length, kept };
}
