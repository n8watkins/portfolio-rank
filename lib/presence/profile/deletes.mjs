// Deleting presence files from the bucket, so that none is left behind
// unnoticed. At every moment a stored file is named by a row (presence_files,
// or an audit's capture) or written down here (presence_file_deletes,
// ./schema.mjs), so a request that is cut off anywhere loses track of none:
//
//   an upload        is written down before it is stored, and struck out by
//                    the write that gives it its row (./store.mjs saveUpload)
//   a file removed   is written down by the write that takes its row away
//   or replaced      (./store.mjs), and struck out once the bucket deleted it
//   an account       the same, for every file it has (lib/account.mjs)
//   an audit's       are named by its row, and written down by the write that
//   screenshots      takes them out of it (../audit/jobs.mjs pruneAudits)
//
// Every hour (worker/index.ts, "presence file deletes") what is written down
// is deleted, again and again until the bucket takes it. A bucket's delete
// succeeds for a file that is not there, so trying again is always safe.
import { isPresenceKey } from "../keys.mjs";

/** Files tried in one go; the rest wait an hour. */
const RETRY_BATCH = 500;

/**
 * How long a file is left alone after it was written down: until then whoever
 * wrote it down may still be storing it. Two things store files. An upload is
 * written down once its whole body has arrived, so what is left is one write
 * to the bucket and one to the database: seconds. An audit's browser capture
 * is stopped by GitHub after 12 minutes (timeout-minutes in
 * .github/workflows/presence-capture.yml), and stores nothing for an audit
 * that was over before it began. Half an hour is more than twice the longer
 * of the two.
 */
export const LEAVE_ALONE_MS = 30 * 60_000;

const iso = (ms) => new Date(ms).toISOString();

/** The statement that writes files down, for a batch of its own or anyone else's. */
export const writeDown = (keys, now = Date.now()) => ({
  sql: "INSERT OR IGNORE INTO presence_file_deletes (object_key, added_at) SELECT value, ? FROM json_each(?)",
  args: [iso(now), JSON.stringify(keys.filter(isPresenceKey))],
});

const strikeOut = (db, keys) => db.execute({ sql: "DELETE FROM presence_file_deletes WHERE object_key IN (SELECT value FROM json_each(?))", args: [JSON.stringify(keys)] });

async function deleteFrom(store, keys) {
  if (!store) throw new Error("no bucket to delete presence files from");
  await store.delete(keys);
}

/**
 * Deletes the files from the store and strikes them out, or remembers them for
 * the hourly retry. Keys that are not presence files are ignored; one that
 * `stays` is true for stays written down although it was deleted. Returns
 * null, or the error that made it remember them; throws only when they could
 * not be written down either.
 */
export async function deleteOrRemember(db, store, keys, { now = Date.now(), stays = () => false } = {}) {
  const own = [...new Set(keys.filter(isPresenceKey))];
  if (!own.length) return null;
  try {
    await deleteFrom(store, own);
  } catch (e) {
    await db.execute(writeDown(own, now));
    return e instanceof Error ? e : new Error(String(e));
  }
  // They are gone. Were this to fail, the hourly retry would only delete them once more.
  await strikeOut(db, own.filter((key) => !stays(key))).catch(() => null);
  return null;
}

/**
 * Deletes what is written down, oldest first: nothing younger than
 * LEAVE_ALONE_MS, and never a file a profile still names. Both are checked by
 * the write that takes the files on (it counts the try), and an upload gets no
 * row once that has happened (./store.mjs putFile), so a file somebody has is
 * never deleted here. Returns how many files went; throws when the bucket
 * still refuses, so the hourly job reports it.
 */
export async function retryDeletes(db, store, { now = Date.now() } = {}) {
  const taken = await db.execute({
    sql: `UPDATE presence_file_deletes SET tries = tries + 1 WHERE object_key IN (
            SELECT d.object_key FROM presence_file_deletes d
            WHERE d.added_at <= ? AND NOT EXISTS (SELECT 1 FROM presence_files f WHERE f.object_key = d.object_key)
            ORDER BY d.added_at, d.object_key LIMIT ?)
          RETURNING object_key`,
    args: [iso(now - LEAVE_ALONE_MS), RETRY_BATCH],
  });
  const keys = taken.rows.map((r) => String(r.object_key));
  if (!keys.length) return 0;
  try {
    await deleteFrom(store, keys);
  } catch (e) {
    throw new Error(`${keys.length} files people removed are still in the bucket: ${String(e?.message ?? e).slice(0, 200)}`);
  }
  await strikeOut(db, keys);
  return keys.length;
}
