// Deleting presence files from the bucket, so that none is left behind
// unnoticed. By the time a file is deleted its record is already gone, so what
// still has to go is written down (presence_file_deletes, ./schema.mjs): a
// file whose delete failed, and every file of an account that is being
// deleted, from the moment its rows go until the bucket has deleted it
// (./store.mjs deleteClosedObjects). Every hour (worker/index.ts, "presence
// file deletes") what is left there is tried again until the bucket takes it.
// A bucket's delete succeeds for a file that is not there, so trying again is
// always safe.
import { isPresenceKey } from "../keys.mjs";

/** Files tried in one go; the rest wait an hour. */
const RETRY_BATCH = 500;

async function deleteFrom(store, keys) {
  if (!store) throw new Error("no bucket to delete presence files from");
  await store.delete(keys);
}

/**
 * Deletes the files from the store, or remembers them for the hourly retry.
 * Keys that are not presence files are ignored. Returns null, or the error
 * that made it remember them; throws only when they could not be written down
 * either.
 */
export async function deleteOrRemember(db, store, keys, { now = Date.now() } = {}) {
  const own = [...new Set(keys.filter(isPresenceKey))];
  if (!own.length) return null;
  try {
    await deleteFrom(store, own);
    return null;
  } catch (e) {
    const at = new Date(now).toISOString();
    await db.batch(
      own.map((key) => ({ sql: "INSERT INTO presence_file_deletes (object_key, added_at) VALUES (?, ?) ON CONFLICT (object_key) DO NOTHING", args: [key, at] })),
      "write"
    );
    return e instanceof Error ? e : new Error(String(e));
  }
}

/**
 * Tries the remembered deletes again, oldest first. Returns how many files
 * went; throws when the bucket still refuses, so the hourly job reports it.
 */
export async function retryDeletes(db, store) {
  const keys = (await db.execute({ sql: "SELECT object_key FROM presence_file_deletes ORDER BY added_at, object_key LIMIT ?", args: [RETRY_BATCH] })).rows.map((r) => String(r.object_key));
  if (!keys.length) return 0;
  const these = `object_key IN (${keys.map(() => "?").join(", ")})`;
  try {
    await deleteFrom(store, keys);
  } catch (e) {
    await db.execute({ sql: `UPDATE presence_file_deletes SET tries = tries + 1 WHERE ${these}`, args: keys });
    throw new Error(`${keys.length} files people removed are still in the bucket: ${String(e?.message ?? e).slice(0, 200)}`);
  }
  await db.execute({ sql: `DELETE FROM presence_file_deletes WHERE ${these}`, args: keys });
  return keys.length;
}
