// Stored picture sets that belong to no site. A set is everything under one
// shot key, in both buckets (./shot-store.mjs). A set whose key no database
// row uses is a leftover that no other clean-up finds, since those all start
// from a row. The nightly purge step (./purge-delisted.mjs) counts them and
// lists the first few.
//
// THIS ONLY REPORTS. It is handed a function that reads one page of a bucket's
// listing, and it only selects from the database, so nothing here can delete a
// picture or change a row. What happens to the sets is the owner's decision.
//
// The mistake to avoid is calling a set in use a leftover, so:
//   - A key is in use wherever a row names it, not only on a site's own row:
//     in any table with a shot_key column (the review page shows pictures by a
//     key of its own) and in a blog post's images and facts.
//   - Storage is listed first and the database read after it. A capture stores
//     its pictures before it writes its row, so one that ends meanwhile counts.
//   - A set with a file younger than MIN_AGE_HOURS is not judged.
//   - The key of a site we know that has no pictures on record (its row names
//     none, or it was added through /add and has no row yet) is counted apart:
//     the site's next capture stores its pictures under that same key.
//   - When anything fails there is no count, and the summary says so.
import { createHash } from "node:crypto";

/**
 * Hours a set's newest file must have been stored before the set is judged. A
 * capture writes its row minutes after its uploads, and the longest jobs that
 * capture are stopped after 5.5 hours (sync-upstream.yml, remeasure-all.yml),
 * so after a day no row is still coming. A real leftover is counted a night later.
 */
export const MIN_AGE_HOURS = 24;
/** Keys the summary lists; the others are only counted. */
export const KEYS_SHOWN = 10;
/**
 * Requests one listing may use, at 1,000 files each: a night needs a few
 * dozen, and this many every night would be under 2% of R2's free million a month.
 */
export const MAX_REQUESTS = 500;
/** Minutes the whole listing may take. It needs seconds; this ends a request that never answers. */
export const MAX_MINUTES = 5;

const HOUR = 3600000;
const SET = /^([0-9a-f]{16})\//;
const KEY_IN_TEXT = /(?<![0-9a-f])[0-9a-f]{16}(?![0-9a-f])/g;
/** ./capture.mjs keyOf, which cannot be imported here without the browser it drives. */
const keyOf = (url) => createHash("sha1").update(url).digest("hex").slice(0, 16);

/** Every set in the buckets: a Map from key to { files, last }, `last` being its newest upload time, NaN when a file has none. */
async function storedSets({ buckets, listPage, signal, maxRequests }) {
  const sets = new Map();
  let requests = 0;
  for (const bucket of buckets) {
    let token;
    do {
      if (requests >= maxRequests) throw new Error(`the storage listing was not done after ${maxRequests} requests`);
      requests++;
      const page = await listPage(bucket, token, signal);
      for (const o of page.Contents ?? []) {
        const key = SET.exec(o.Key ?? "")?.[1];
        if (!key) continue; // not a picture set: blog images, the image library, private grade reports
        const set = sets.get(key) ?? { files: 0, last: 0 };
        set.files++;
        set.last = Math.max(set.last, new Date(o.LastModified ?? NaN).getTime());
        sets.set(key, set);
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
  }
  if (!sets.size) throw new Error("the storage listing showed no picture sets at all");
  return { sets, requests };
}

/** The keys in use: `sites` on a site's own row, `others` anywhere else. `bare` are the keys of the sites we know that have no pictures on record. */
async function keysInUse(db) {
  const rows = async (sql) => (await db.execute(sql)).rows;
  const has = async (table) => (await rows(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '${table}'`)).length > 0;
  const [sites, others, bare] = [new Set(), new Set(), new Set()];
  for (const r of await rows("SELECT url, shot_key FROM portfolios")) {
    if (r.shot_key) sites.add(String(r.shot_key));
    else bare.add(keyOf(String(r.url)));
  }
  if (!sites.size) throw new Error("no site in the database names a picture");
  // Read from the database itself, so a table added later, or one the code no longer uses, counts too.
  const tables = await rows(
    "SELECT t.name AS name FROM sqlite_master t JOIN pragma_table_info(t.name) c WHERE t.type = 'table' AND c.name = 'shot_key' AND t.name != 'portfolios'"
  );
  for (const { name } of tables) {
    // A finished delete (./hidden-pictures.mjs) is the record of pictures that went, not a use of them.
    const open = name === "picture_deletes" ? " AND deleted_at IS NULL" : "";
    for (const r of await rows(`SELECT DISTINCT shot_key FROM "${name}" WHERE shot_key IS NOT NULL${open}`)) others.add(String(r.shot_key));
  }
  if (await has("posts")) {
    for (const r of await rows("SELECT images, facts, body FROM posts")) {
      for (const [key] of `${r.images} ${r.facts} ${r.body}`.matchAll(KEY_IN_TEXT)) others.add(key);
    }
  }
  // The sites the capture takes for /add (./added.mjs addedQueue): the first capture that ends well writes their row.
  if (await has("discovery_sites")) {
    for (const r of await rows("SELECT url FROM discovery_sites WHERE status = 'pending' AND source = 'tools' AND url IS NOT NULL")) bare.add(keyOf(String(r.url)));
  }
  return { sites, others, bare };
}

/**
 * One count. `listPage(bucket, token, signal)` answers one page of a bucket's
 * files as S3's ListObjectsV2 does, and is all this gets of the storage.
 *
 * Returns { sets, requests, buckets, unmatched: [{ key, files, last }],
 * elsewhere, tooNew, bare }: `unmatched` the sets no row uses, newest first,
 * and the sets that are not among them: named only outside the sites' rows, with
 * a file younger than MIN_AGE_HOURS, and of a known site that has no pictures
 * on record. When it could not count it returns only { error }, never empty.
 */
export async function unmatchedPictures(db, { buckets, listPage, now = new Date(), maxRequests = MAX_REQUESTS, maxMinutes = MAX_MINUTES }) {
  const signal = AbortSignal.timeout(maxMinutes * 60000);
  try {
    const { sets, requests } = await storedSets({ buckets, listPage, signal, maxRequests });
    const used = await keysInUse(db);
    const cutoff = now.getTime() - MIN_AGE_HOURS * HOUR;
    const out = { sets: sets.size, requests, buckets: buckets.length, unmatched: [], elsewhere: 0, tooNew: 0, bare: 0 };
    for (const [key, set] of sets) {
      if (used.sites.has(key)) continue;
      if (used.others.has(key)) out.elsewhere++;
      else if (!(set.last <= cutoff)) out.tooNew++; // also when a file has no upload time
      else if (used.bare.has(key)) out.bare++;
      else out.unmatched.push({ key, ...set });
    }
    out.unmatched.sort((a, b) => b.last - a.last || (a.key < b.key ? -1 : 1));
    return out;
  } catch (e) {
    // A refused connection can come with a code and an empty message (Node's AggregateError).
    const why = signal.aborted ? `the storage listing took more than ${maxMinutes} minutes` : String(e?.message || e?.code || e || "no reason given");
    return { error: why.replace(/\s+/g, " ").slice(0, 160) };
  }
}

/** The count's section of the job summary. Keys only: the summary is public. */
export function unmatchedPicturesReport(r) {
  const n = (x) => x.toLocaleString("en-US");
  const lines = ["### Picture sets that belong to no site", ""];
  if (r.error) {
    lines.push(`Not counted (${r.error}), so how many there are is unknown. The next night tries again.`);
    return `${lines.join("\n")}\n`;
  }
  const files = r.unmatched.reduce((a, s) => a + s.files, 0);
  lines.push(`${n(r.unmatched.length)} of the ${n(r.sets)} stored picture sets have a key that no row uses (${n(files)} files). Nothing was deleted: this only counts.`);
  if (r.unmatched.length) lines.push("");
  for (const s of r.unmatched.slice(0, KEYS_SHOWN)) lines.push(`- ${s.key}: ${n(s.files)} file(s), last upload ${new Date(s.last).toISOString().slice(0, 10)}`);
  if (r.unmatched.length > KEYS_SHOWN) lines.push(`- and ${n(r.unmatched.length - KEYS_SHOWN)} more`);
  const apart = [
    [r.elsewhere, "named only by a review, a blog post or an unfinished delete"],
    [r.tooNew, `with a file stored in the last ${MIN_AGE_HOURS} hours`],
    [r.bare, "of a site we know that has no pictures on record"],
  ].filter(([count]) => count);
  if (apart.length) lines.push("", `Not in that number: ${apart.map(([count, what]) => `${n(count)} set(s) ${what}`).join("; ")}.`);
  lines.push("", `${n(r.buckets)} bucket(s) listed with ${n(r.requests)} request(s).`);
  return `${lines.join("\n")}\n`;
}
