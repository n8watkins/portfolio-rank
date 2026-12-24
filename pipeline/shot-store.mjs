// Where a capture's images go in R2, and the writes that keep it lean
// (docs/audits/fullpage-images.md):
//
//   images bucket (R2_IMAGES_BUCKET, "portfolio-rank-images"), public on
//   its own domain (IMAGES_BASE_URL, images.portfoliorank.dev):
//     <shot_key>/<v>/desktop.avif ... (pipeline/fullpage.mjs IMAGE_FILES)
//     <shot_key>/<v>/five-phone.avif ... (pipeline/first-five.mjs
//       FIRST_FIVE_PICTURES): the first five seconds' pictures, named in
//       facts.first_five, with a version of their own (a new one each
//       capture that takes them, as every visit is a new moment), stored by
//       storeFiles and deleted by deleteFiles once the row no longer names
//       them; the same rules as below.
//       versioned and immutable: uploaded with a year-long Cache-Control,
//       served straight from R2 with no Worker in between. A new version
//       is uploaded first and the row is pointed at it; the old one is kept
//       for RETAIN_DAYS, longer than any cache that can still name it, then
//       swept (pipeline/old-images.mjs). Nothing else lives
//       in this bucket, so making it public exposes nothing private (the
//       SHOTS bucket also holds private grade reports and draft media).
//       Until the bucket exists (R2_IMAGES_BUCKET unset) nothing is stored
//       and no version is recorded; the backfill fills in afterwards.
//   SHOTS bucket (R2_BUCKET, "portfolio-rank"):
//     <shot_key>/hero.jpg, <shot_key>/mobile.jpg
//       the old frames, now cut from the tall images (one visit, no extra
//       screenshot). Still uploaded while LEGACY_FRAMES is on, because the
//       end-of-day grade on Cloudflare (worker/night.ts), the ranking
//       comparisons and the site's cards, games, polls and blog read them,
//       and Gemini reads no AVIF. Turning it off is the step after those
//       move to the new images (docs/audits/fullpage-images.md).
//
// A capture that looks like the stored one (fullPage.mjs unchanged) uploads
// nothing at all.
import { ALL_IMAGE_FILES } from "./fullpage.mjs";

export const IMMUTABLE = "public, max-age=31536000, immutable";

/** Whether the capture still uploads hero.jpg and mobile.jpg (CAPTURE_LEGACY_FRAMES, on unless "false"). */
export const legacyFramesOn = (env = process.env) => !/^false$/i.test(String(env.CAPTURE_LEGACY_FRAMES ?? "true"));

/** The public images bucket, or null until it exists (R2_IMAGES_BUCKET). */
export const imagesBucket = (env = process.env) => (String(env.R2_IMAGES_BUCKET ?? "").trim() || null);

/**
 * A new version that could not be stored (no images bucket): the sizes and
 * signatures are kept, the version is not, so the row stays due for the
 * backfill and is never served.
 */
export function notStored(fullPage) {
  const rest = { ...fullPage };
  delete rest.v;
  return { ...rest, notStored: true };
}

/** The R2 key of one image of a version. */
export const imageKey = (shotKey, v, file) => `${shotKey}/${v}/${file}`;

const SHOT_KEY = /^[0-9a-f]{16}$/;

/**
 * Uploads one version's AVIF files. `send` is an S3 client's send;
 * `commands` holds PutObjectCommand (passed in, so tests need no SDK).
 * Returns the number of writes.
 *
 * The previous version is never deleted here or by the capture: profile
 * pages cached at the edge and by ISR still name it for up to RETAIN_DAYS,
 * and pipeline/old-images.mjs sweeps it after that. Only a capture that was
 * not stored removes its own new version (deleteVersion).
 */
export async function storeVersion({ send, commands, bucket, shotKey, v, files }) {
  if (!SHOT_KEY.test(shotKey)) throw new Error(`not a shot key: ${shotKey}`);
  let writes = 0;
  for (const [file, body] of Object.entries(files)) {
    await send(new commands.PutObjectCommand({ Bucket: bucket, Key: imageKey(shotKey, v, file), Body: body, ContentType: "image/avif", CacheControl: IMMUTABLE }));
    writes++;
  }
  return writes;
}

/** Deletes one version's images (pipeline/fullpage.mjs ALL_IMAGE_FILES). */
export async function deleteVersion({ send, commands, bucket, shotKey, v }) {
  if (!SHOT_KEY.test(shotKey)) throw new Error(`not a shot key: ${shotKey}`);
  if (!v) return;
  const out = await send(new commands.DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: ALL_IMAGE_FILES.map((f) => ({ Key: imageKey(shotKey, v, f) })), Quiet: true } }));
  if (out?.Errors?.length) throw new Error(`R2 delete: ${out.Errors[0].Code} ${out.Errors[0].Message}`);
}

/** A file's path inside a shot key's folder: `<v>/<name>.avif`, nothing that could leave it. */
const VERSION_FILE = /^[0-9a-z]+\/[a-z0-9-]+\.avif$/;

/**
 * Uploads files under a shot key: `files` maps each path inside it
 * (`<v>/<name>.avif`, pipeline/first-five.mjs attachPictures) to its bytes,
 * immutable like a version's images. Returns the number of writes.
 */
export async function storeFiles({ send, commands, bucket, shotKey, files }) {
  if (!SHOT_KEY.test(shotKey)) throw new Error(`not a shot key: ${shotKey}`);
  const entries = Object.entries(files ?? {});
  for (const [file] of entries) if (!VERSION_FILE.test(file)) throw new Error(`not a version file: ${file}`);
  for (const [file, body] of entries) {
    await send(new commands.PutObjectCommand({ Bucket: bucket, Key: `${shotKey}/${file}`, Body: body, ContentType: "image/avif", CacheControl: IMMUTABLE }));
  }
  return entries.length;
}

/** Deletes files under a shot key (paths as storeFiles takes them), in one request. */
export async function deleteFiles({ send, commands, bucket, shotKey, files }) {
  if (!SHOT_KEY.test(shotKey)) throw new Error(`not a shot key: ${shotKey}`);
  const list = [...new Set(files ?? [])];
  for (const file of list) if (!VERSION_FILE.test(file)) throw new Error(`not a version file: ${file}`);
  if (!list.length) return 0;
  const out = await send(new commands.DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: list.map((f) => ({ Key: `${shotKey}/${f}` })), Quiet: true } }));
  if (out?.Errors?.length) throw new Error(`R2 delete: ${out.Errors[0].Code} ${out.Errors[0].Message}`);
  return list.length;
}

/** Every object under a shot key in one bucket, as { Key, LastModified }: listings only. Never another prefix. */
export async function listShots({ send, commands, bucket, shotKey }) {
  if (!SHOT_KEY.test(shotKey)) throw new Error(`not a shot key: ${shotKey}`);
  const found = [];
  let token;
  do {
    const page = await send(new commands.ListObjectsV2Command({ Bucket: bucket, Prefix: `${shotKey}/`, ContinuationToken: token }));
    for (const o of page.Contents ?? []) if (o.Key?.startsWith(`${shotKey}/`)) found.push(o);
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  return found;
}

/**
 * Deletes everything stored under a capture's shot key in one bucket (every
 * version, the old frames, the old full.jpg): one listing, then batched
 * deletes. Used by the purge of delisted sites, once per bucket. Never
 * touches another prefix. With `before` (a Date; pipeline/hidden-pictures.mjs)
 * files uploaded after it are kept: they are a later capture's, under the same
 * key. A file with no upload time then stops the delete before it starts.
 */
export async function deleteAllShots({ send, commands, bucket, shotKey, before = null }) {
  let found = await listShots({ send, commands, bucket, shotKey });
  if (before) {
    const unknown = found.find((o) => !Number.isFinite(new Date(o.LastModified ?? NaN).getTime()));
    if (unknown) throw new Error(`no upload time for ${unknown.Key}`);
    found = found.filter((o) => new Date(o.LastModified).getTime() <= before.getTime());
  }
  const keys = found.map((o) => o.Key);
  for (let i = 0; i < keys.length; i += 1000) {
    const out = await send(new commands.DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: keys.slice(i, i + 1000).map((Key) => ({ Key })), Quiet: true } }));
    if (out?.Errors?.length) throw new Error(`R2: ${out.Errors[0].Code} ${out.Errors[0].Message}`);
  }
  return keys.length;
}
