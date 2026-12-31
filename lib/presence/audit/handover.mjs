// @ts-check
// How the capture job (scripts/presence-capture.mjs) hands its files to the
// audit that asked for them. The audit may be over by then: it gave up
// waiting, failed, or was deleted with its account. So nothing is stored
// that no row knows about:
//
//   1. the row is told which files are coming, only while it still waits
//      (else nothing is stored at all)
//   2. the files are stored, all of them or none
//   3. the row gets the manifest, again only while it still waits (else the
//      files are deleted)
//
// A job that fails or is killed between 1 and 3 leaves its files named in the
// row, where the end of the audit finds and deletes them (./jobs.mjs
// pruneAudits). When the audit or its account ends while the job is storing,
// the names are written down as the row forgets them or goes, and the hourly
// task deletes the files once the job's time is up (../profile/deletes.mjs).
// Files the bucket will not delete are remembered there too.
import { deleteOrRemember } from "../profile/deletes.mjs";
import { deleteFiles, planCapture, storeFiles } from "./artifacts.mjs";

/** The capture column of a row that is waiting for the capture job, or null. */
export async function waitingCapture(/** @type {any} */ db, /** @type {string} */ id) {
  const row = (await db.execute({ sql: "SELECT capture FROM presence_audits WHERE id = ? AND status IN ('queued', 'running')", args: [id] })).rows[0];
  const capture = row?.capture ? JSON.parse(String(row.capture)) : null;
  return capture?.status === "waiting" ? capture : null;
}

/** Writes the capture column, only while the audit waits for it. Returns whether it did. */
export async function answerCapture(/** @type {any} */ db, /** @type {string} */ id, /** @type {unknown} */ capture) {
  const r = await db.execute({
    sql: "UPDATE presence_audits SET capture = ?, heartbeat_at = ? WHERE id = ? AND status IN ('queued', 'running') AND json_extract(capture, '$.status') = 'waiting'",
    args: [JSON.stringify(capture), new Date().toISOString(), id],
  });
  return r.rowsAffected > 0;
}

/**
 * Says the capture failed, only while the audit waits for it. Everything else
 * in the column stays, above all the keys of files that may still be stored.
 * Returns whether it did.
 */
export async function failCapture(/** @type {any} */ db, /** @type {string} */ id, /** @type {string} */ error) {
  const r = await db.execute({
    sql: "UPDATE presence_audits SET capture = json_set(capture, '$.status', 'failed', '$.error', ?), heartbeat_at = ? WHERE id = ? AND status IN ('queued', 'running') AND json_extract(capture, '$.status') = 'waiting'",
    args: [error, new Date().toISOString(), id],
  });
  return r.rowsAffected > 0;
}

/**
 * Stores what the browser captured and gives it to the audit. The manifest,
 * or null when the audit no longer waits: then none of the files is left.
 * @param {{ db: any, store: import("./artifacts.mjs").FileStore, id: string, waiting: any, site: import("./artifacts.mjs").CapturedSite }} job
 *   `waiting` is the row's capture column as the job found it
 */
export async function handOver({ db, store, id, waiting, site }) {
  const { manifest, files } = planCapture({ env: String(waiting.env ?? "local"), auditId: id }, site);
  if (!(await answerCapture(db, id, { ...waiting, keys: manifest.keys }))) return null;
  /** Takes the files back out: tried three times, then remembered. */
  const discard = (/** @type {string[]} */ keys) => deleteOrRemember(db, { delete: (/** @type {string[]} */ own) => deleteFiles(store, own) }, keys);
  await storeFiles(store, files, { discard });
  let taken;
  try {
    taken = await answerCapture(db, id, { ...waiting, status: "ready", manifest });
  } catch (e) {
    // The answer may have been written before the connection broke: then the audit has the files, and they stay.
    const row = (await db.execute({ sql: "SELECT capture FROM presence_audits WHERE id = ?", args: [id] }).catch(() => null))?.rows[0];
    taken = Boolean(row?.capture && JSON.parse(String(row.capture)).status === "ready");
    if (!taken) {
      await discard(manifest.keys);
      throw e;
    }
  }
  if (taken) return manifest;
  await discard(manifest.keys);
  return null;
}
