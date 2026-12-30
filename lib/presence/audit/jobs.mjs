// @ts-check
// An account's audits in the database (./tables.mjs): starting one, saving
// it after every stage, the steps it narrates while it runs, the result, and
// the history. Every function takes the libSQL client, so the tests run them
// on a throwaway database. The rules live here and nowhere else:
//
//   one at a time   an account has at most one queued or running audit (the
//                   table's partial unique index decides, not a read first)
//   a daily cap     AUDITS_PER_DAY started per account per UTC day, and a count
//                   and a budget for all accounts together (./budget.mjs); a
//                   failed audit gives its count back when it cost nothing,
//                   or when the fault was ours alone (failAudit)
//   one runner      a step holds the audit's lease while it works (claimAudit),
//                   so a second runner waits instead of running the same
//                   stage and paying for it twice
//   a lost runner   a running audit whose heartbeat is older than STALLED_MS
//                   is marked failed the next time anyone looks, or by the
//                   hourly sweep (./ending.mjs), so the account is never
//                   locked out by a crash
//   nothing left    an audit that ends, however it ends, loses its working
//                   state and its steps in the same write (they quote the
//                   resume), and a write that comes after the end, or after
//                   the account was deleted, changes nothing
//   history         every finished audit stays as a row; the newest
//                   KEEP_FILES keep their screenshots, the newest
//                   KEEP_RESULTS their full result, all keep their scores;
//                   a failed one keeps no screenshots

import { writeDown } from "../profile/deletes.mjs";
import { captureKeys, deleteFiles } from "./artifacts.mjs";
import { releaseSpend, reserveSpend, settleSpend } from "./budget.mjs";

/** Audits an account may start in one UTC day. One costs a few dollars of model time. */
export const AUDITS_PER_DAY = 3;
/** A running audit with no sign of life for this long has lost its runner. No stage is silent that long. */
export const STALLED_MS = 25 * 60_000;
/**
 * The longest one step of the job may take (worker/presence-audit.ts): a
 * question to the model with its retries (./ai.mjs JUDGE_MAX_MS, 13 minutes)
 * and everything its stage fetches and saves around it. A step cut off here
 * is run, and billed, again, so there is room to spare; and it is shorter
 * than STALLED_MS, so an audit whose heartbeat fails to be written is not
 * taken for lost while a step may still be at work.
 */
export const STEP_MAX_MS = 20 * 60_000;
/**
 * How long a step's hold on an audit lasts without being renewed (the runner
 * renews it every LEASE_RENEW_MS while a stage runs). A runner that dies
 * mid-stage is replaced this long after its last renewal.
 */
export const LEASE_MS = 90_000;
export const LEASE_RENEW_MS = 20_000;
export const KEEP_FILES = 2;
export const KEEP_RESULTS = 20;

const iso = (/** @type {number | Date} */ now) => new Date(now).toISOString();
const json = (/** @type {unknown} */ v, /** @type {any} */ fallback = null) => {
  if (v == null) return fallback;
  try {
    return JSON.parse(String(v));
  } catch {
    return fallback;
  }
};

/** A new audit id: 22 unguessable characters (it names the audit's files in the bucket). */
export function newAuditId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

/**
 * @typedef {{
 *   id: string, raterId: string, status: "queued" | "running" | "done" | "failed",
 *   plan: import("./types").StageId[], stage: string | null,
 *   state: import("./types").AuditState | null, capture: any, result: import("./types").AuditResult | null,
 *   score: number | null, surfaces: Partial<Record<import("./types").SurfaceId, number | null>> | null,
 *   error: string | null, runner: string | null,
 *   createdAt: string, startedAt: string | null, heartbeatAt: string | null, finishedAt: string | null,
 *   notify: boolean,
 * }} AuditRow `notify`: an address waits for its email. The address itself is
 *   never part of a row read here, only of what ./ending.mjs reads.
 */

const LIGHT = "id, rater_id, status, plan, stage, capture, score, surfaces, error, runner, created_at, started_at, heartbeat_at, finished_at, notify_email IS NOT NULL AS notify";

/** @returns {AuditRow | null} */
const rowOf = (/** @type {any} */ r) =>
  r
    ? {
        id: String(r.id),
        raterId: String(r.rater_id),
        status: /** @type {AuditRow["status"]} */ (String(r.status)),
        plan: json(r.plan, []),
        stage: r.stage == null ? null : String(r.stage),
        state: json(r.state),
        capture: json(r.capture),
        result: json(r.result),
        score: r.score == null ? null : Number(r.score),
        surfaces: json(r.surfaces),
        error: r.error == null ? null : String(r.error),
        runner: r.runner == null ? null : String(r.runner),
        createdAt: String(r.created_at),
        startedAt: r.started_at == null ? null : String(r.started_at),
        heartbeatAt: r.heartbeat_at == null ? null : String(r.heartbeat_at),
        finishedAt: r.finished_at == null ? null : String(r.finished_at),
        notify: r.notify == null ? r.notify_email != null : Boolean(Number(r.notify)),
      }
    : null;

/** The whole row, state and result included. */
export async function getAudit(/** @type {any} */ db, /** @type {string} */ id) {
  return rowOf((await db.execute({ sql: "SELECT * FROM presence_audits WHERE id = ?", args: [id] })).rows[0]);
}

/** The row without its state and result (they are large): for a status poll. */
export async function getAuditLight(/** @type {any} */ db, /** @type {string} */ id) {
  return rowOf((await db.execute({ sql: `SELECT ${LIGHT} FROM presence_audits WHERE id = ?`, args: [id] })).rows[0]);
}

/** SQL: the steps of audits that are over, or gone. Only a running audit has any. */
export const DROP_ENDED_STEPS = "DELETE FROM presence_audit_steps WHERE audit_id NOT IN (SELECT id FROM presence_audits WHERE status IN ('queued', 'running'))";

/**
 * Marks the account's running audit failed when its runner is gone, and
 * gives its count for the day back when nothing was spent. Every account's,
 * when `raterId` is null. Returns whether it did.
 */
export async function failStalled(/** @type {any} */ db, /** @type {string | null} */ raterId, { now = Date.now() } = {}) {
  const before = iso(Number(now) - STALLED_MS);
  const r = await db.execute({
    sql: `UPDATE presence_audits SET status = 'failed', stage = NULL, state = NULL, finished_at = ?
          WHERE ${raterId == null ? "" : "rater_id = ? AND "}status IN ('queued', 'running') AND COALESCE(heartbeat_at, created_at) < ? RETURNING id, rater_id, created_at`,
    args: raterId == null ? [iso(now), before] : [iso(now), raterId, before],
  });
  if (!r.rows.length) return false;
  await db.execute(DROP_ENDED_STEPS);
  for (const row of r.rows) await sayFailed(db, String(row.id), String(row.rater_id), String(row.created_at), "It was cut off part way.");
  return true;
}

/** What a failed audit's message ends with: whether it used one of the day's audits. */
export const NOT_COUNTED = "Nothing was counted against today's limit.";
export const COUNTED = "It counts as one of today's audits, because part of it had already run.";

/**
 * Gives a failed audit's count back when it cost nothing, or when the fault
 * was ours (`refund`), and writes the sentence that says which it was. What
 * it did cost stays in the site's day either way.
 */
async function sayFailed(/** @type {any} */ db, /** @type {string} */ id, /** @type {string} */ raterId, /** @type {string} */ createdAt, /** @type {string} */ error, refund = false) {
  const costNothing = await releaseSpend(db, id);
  if (!costNothing) await settleSpend(db, id);
  const free = costNothing || refund;
  if (free) await refundDay(db, raterId, createdAt);
  await db.execute({ sql: "UPDATE presence_audits SET error = ? WHERE id = ?", args: [`${error.slice(0, 400)} ${free ? NOT_COUNTED : COUNTED}`, id] });
}

async function refundDay(/** @type {any} */ db, /** @type {string} */ raterId, /** @type {string} */ createdAt) {
  await db.execute({ sql: "UPDATE presence_audit_days SET n = MAX(0, n - 1) WHERE rater_id = ? AND day = ?", args: [raterId, createdAt.slice(0, 10)] });
}

/** The account's queued or running audit, if any (after failing one whose runner is gone). */
export async function activeAudit(/** @type {any} */ db, /** @type {string} */ raterId, { now = Date.now() } = {}) {
  await failStalled(db, raterId, { now });
  return rowOf((await db.execute({ sql: `SELECT ${LIGHT} FROM presence_audits WHERE rater_id = ? AND status IN ('queued', 'running')`, args: [raterId] })).rows[0]);
}

/** How many audits the account has started today. */
export async function startedToday(/** @type {any} */ db, /** @type {string} */ raterId, { now = Date.now() } = {}) {
  const row = (await db.execute({ sql: "SELECT n FROM presence_audit_days WHERE rater_id = ? AND day = ?", args: [raterId, iso(now).slice(0, 10)] })).rows[0];
  return Number(row?.n ?? 0);
}

/** SQL: only for an account that still has its profile (one deleted a moment ago must not come back as a row here). */
const HAS_PROFILE = "WHERE EXISTS (SELECT 1 FROM presence_profiles WHERE rater_id = ?)";

/**
 * Queues an audit for the account. `{ id }`, or `{ error: "running", id }`
 * when one is already queued or running, `{ error: "daily_limit" }` when the
 * account has used its day, `{ error: "site_limit" }` when all accounts
 * together have used the site's (./budget.mjs), or
 * `{ error: "nothing_to_audit" }` when the account has no profile.
 * @param {any} db
 * @param {{ raterId: string, plan: import("./types").StageId[], capture?: unknown, notifyEmail?: string | null, now?: number, cap?: number }} audit
 *   `notifyEmail`: a checked address to tell when the audit ends (./ending.mjs)
 * @returns {Promise<{ id: string } | { error: "running", id: string } | { error: "daily_limit" | "site_limit" | "nothing_to_audit" }>}
 */
export async function queueAudit(db, { raterId, plan, capture = null, notifyEmail = null, now = Date.now(), cap = AUDITS_PER_DAY }) {
  const active = await activeAudit(db, raterId, { now });
  if (active) return { error: "running", id: active.id };
  const day = iso(now).slice(0, 10);
  const counted = await db.batch(
    [
      { sql: `INSERT INTO presence_audit_days (rater_id, day, n) SELECT ?, ?, 1 ${HAS_PROFILE} ON CONFLICT (rater_id, day) DO UPDATE SET n = n + 1`, args: [raterId, day, raterId] },
      { sql: "SELECT n FROM presence_audit_days WHERE rater_id = ? AND day = ?", args: [raterId, day] },
      { sql: "DELETE FROM presence_audit_days WHERE rater_id = ? AND day < ?", args: [raterId, day] },
    ],
    "write"
  );
  if (!counted[0].rowsAffected) return { error: "nothing_to_audit" };
  if (Number(counted[1].rows[0]?.n ?? 0) > cap) {
    await refundDay(db, raterId, day);
    return { error: "daily_limit" };
  }
  const id = newAuditId();
  if (!(await reserveSpend(db, id, { now }))) {
    await refundDay(db, raterId, day);
    return { error: "site_limit" };
  }
  try {
    const r = await db.execute({
      sql: `INSERT INTO presence_audits (id, rater_id, status, plan, capture, notify_email, created_at, heartbeat_at) SELECT ?, ?, 'queued', ?, ?, ?, ?, ? ${HAS_PROFILE}`,
      args: [id, raterId, JSON.stringify(plan), capture == null ? null : JSON.stringify(capture), notifyEmail, iso(now), iso(now), raterId],
    });
    if (!r.rowsAffected) {
      await releaseSpend(db, id);
      return { error: "nothing_to_audit" };
    }
  } catch (e) {
    // Two starts at once: the unique index let one through. This one did not start, so it does not count.
    await releaseSpend(db, id);
    await refundDay(db, raterId, day);
    const other = (await db.execute({ sql: "SELECT id FROM presence_audits WHERE rater_id = ? AND status IN ('queued', 'running')", args: [raterId] })).rows[0];
    if (other) return { error: "running", id: String(other.id) };
    throw e;
  }
  return { id };
}

/**
 * Takes the audit for one step of one runner: marks it running and holds its
 * lease, so two runners (a Workflow step retried while its first try is
 * still going, two processes on one machine) never work on it at once and
 * never pay the model twice for a stage. The database decides, in the one
 * UPDATE. "taken", "busy" (someone else holds it: look again shortly) or
 * "gone" (finished, failed or no such audit).
 * @param {any} db
 * @param {string} id
 * @param {{ lease: string, runner?: string, now?: number, leaseMs?: number }} options `lease` names this holder
 * @returns {Promise<"taken" | "busy" | "gone">}
 */
export async function claimAudit(db, id, { lease, runner = "", now = Date.now(), leaseMs = LEASE_MS }) {
  const r = await db.execute({
    sql: `UPDATE presence_audits SET status = 'running', runner = COALESCE(NULLIF(?, ''), runner), started_at = COALESCE(started_at, ?), heartbeat_at = ?, lease = ?, lease_until = ?
          WHERE id = ? AND status IN ('queued', 'running') AND (lease IS NULL OR lease = ? OR lease_until IS NULL OR lease_until < ?)`,
    args: [runner, iso(now), iso(now), lease, iso(now + leaseMs), id, lease, iso(now)],
  });
  if (r.rowsAffected > 0) return "taken";
  const row = (await db.execute({ sql: "SELECT status FROM presence_audits WHERE id = ?", args: [id] })).rows[0];
  return row && ["queued", "running"].includes(String(row.status)) ? "busy" : "gone";
}

/** Keeps a held lease (and the heartbeat) alive while a long stage runs. False when it is no longer ours. */
export async function renewLease(/** @type {any} */ db, /** @type {string} */ id, /** @type {string} */ lease, { now = Date.now(), leaseMs = LEASE_MS } = {}) {
  const r = await db.execute({ sql: "UPDATE presence_audits SET lease_until = ?, heartbeat_at = ? WHERE id = ? AND lease = ? AND status = 'running'", args: [iso(now + leaseMs), iso(now), id, lease] });
  return r.rowsAffected > 0;
}

/** Gives the lease back at the end of a step, so the next step starts at once. */
export async function releaseLease(/** @type {any} */ db, /** @type {string} */ id, /** @type {string} */ lease) {
  await db.execute({ sql: "UPDATE presence_audits SET lease = NULL, lease_until = NULL WHERE id = ? AND lease = ?", args: [id, lease] });
}

/** Says which stage is running now, and that the runner is alive. */
export async function setStage(/** @type {any} */ db, /** @type {string} */ id, /** @type {string | null} */ stage, { now = Date.now() } = {}) {
  await db.execute({ sql: "UPDATE presence_audits SET stage = ?, heartbeat_at = ? WHERE id = ? AND status = 'running'", args: [stage, iso(now), id] });
}

/** Saves the engine's state after a stage. */
export async function saveState(/** @type {any} */ db, /** @type {string} */ id, /** @type {import("./types").AuditState} */ state, { now = Date.now() } = {}) {
  await db.execute({ sql: "UPDATE presence_audits SET state = ?, heartbeat_at = ? WHERE id = ? AND status = 'running'", args: [JSON.stringify(state), iso(now), id] });
}

/** Records where the browser capture stands (what the capture job writes is in ./handover.mjs). False when the audit is over or gone. */
export async function setCapture(/** @type {any} */ db, /** @type {string} */ id, /** @type {unknown} */ capture, { now = Date.now() } = {}) {
  const r = await db.execute({ sql: "UPDATE presence_audits SET capture = ?, heartbeat_at = ? WHERE id = ? AND status IN ('queued', 'running')", args: [JSON.stringify(capture), iso(now), id] });
  return r.rowsAffected > 0;
}

/**
 * Stops waiting for the capture. False when there is nothing to stop: it
 * arrived a moment ago, and writing over it would lose track of its files.
 */
export async function giveUpCapture(/** @type {any} */ db, /** @type {string} */ id, { now = Date.now() } = {}) {
  const r = await db.execute({
    sql: "UPDATE presence_audits SET capture = json_set(capture, '$.status', 'timeout'), heartbeat_at = ? WHERE id = ? AND status IN ('queued', 'running') AND json_extract(capture, '$.status') = 'waiting'",
    args: [iso(now), id],
  });
  return r.rowsAffected > 0;
}

/** One progress step, as it happens. A step written twice (a stage run again) replaces itself; one for an audit that is over or deleted is not kept. */
export async function addStep(/** @type {any} */ db, /** @type {string} */ id, /** @type {import("./types").ProgressStep} */ step, { now = Date.now() } = {}) {
  await db.batch(
    [
      {
        sql: `INSERT INTO presence_audit_steps (audit_id, seq, step) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM presence_audits WHERE id = ? AND status IN ('queued', 'running'))
              ON CONFLICT (audit_id, seq) DO UPDATE SET step = excluded.step`,
        args: [id, step.seq, JSON.stringify(step), id],
      },
      { sql: "UPDATE presence_audits SET heartbeat_at = ? WHERE id = ? AND status = 'running'", args: [iso(now), id] },
    ],
    "write"
  );
}

/** Forgets the steps from `seq` on: a stage that is run again narrates itself again. */
export async function dropStepsFrom(/** @type {any} */ db, /** @type {string} */ id, /** @type {number} */ seq) {
  await db.execute({ sql: "DELETE FROM presence_audit_steps WHERE audit_id = ? AND seq >= ?", args: [id, seq] });
}

/** The steps after `after` (a seq, -1 for all), in order. */
export async function stepsAfter(/** @type {any} */ db, /** @type {string} */ id, after = -1) {
  const r = await db.execute({ sql: "SELECT step FROM presence_audit_steps WHERE audit_id = ? AND seq > ? ORDER BY seq", args: [id, after] });
  return /** @type {import("./types").ProgressStep[]} */ (r.rows.map((/** @type {any} */ row) => json(row.step)).filter(Boolean));
}

/** A surface's score for each surface that was read. */
export function surfaceScores(/** @type {import("./types").AuditResult} */ result) {
  /** @type {Partial<Record<import("./types").SurfaceId, number | null>>} */
  const out = {};
  for (const s of Object.values(result.surfaces)) if (s.status === "read") out[s.id] = s.score;
  return out;
}

/**
 * Ends the audit with its result. An audit that read nothing ends as failed.
 */
export async function finishAuditRow(/** @type {any} */ db, /** @type {string} */ id, /** @type {import("./types").AuditResult} */ result, { now = Date.now() } = {}) {
  const row = await getAuditLight(db, id);
  if (!row) return null;
  if (result.overall.surfacesRead === 0 || result.overall.score == null) {
    const errors = Object.values(result.surfaces).map((s) => s.error).filter(Boolean);
    await failAudit(db, id, errors[0] ? `Nothing could be read. ${errors[0]}` : "Nothing could be read, so there is no audit.", { now });
    return "failed";
  }
  await db.batch(
    [
      {
        sql: "UPDATE presence_audits SET status = 'done', stage = NULL, state = NULL, result = ?, score = ?, surfaces = ?, error = NULL, finished_at = ?, heartbeat_at = ? WHERE id = ? AND status = 'running'",
        args: [JSON.stringify(result), result.overall.score, JSON.stringify(surfaceScores(result)), iso(now), iso(now), id],
      },
      { sql: "DELETE FROM presence_audit_steps WHERE audit_id = ?", args: [id] },
    ],
    "write"
  );
  await settleSpend(db, id);
  return "done";
}

/**
 * Ends the audit as failed, with a sentence for the person. Its count for the
 * day comes back when it cost nothing, and stays when it did: a failure
 * someone can cause at will must not be free to repeat. `refund` gives it
 * back all the same, for what is ours alone and nobody can cause (the model
 * account is refused, audits are switched off). Its state and steps go in the
 * same write; its files and its email are ./ending.mjs afterEnd's.
 */
export async function failAudit(/** @type {any} */ db, /** @type {string} */ id, /** @type {string} */ error, { now = Date.now(), refund = false } = {}) {
  const [r] = await db.batch(
    [
      {
        sql: "UPDATE presence_audits SET status = 'failed', stage = NULL, state = NULL, error = ?, finished_at = ?, heartbeat_at = ? WHERE id = ? AND status IN ('queued', 'running') RETURNING rater_id, created_at",
        args: [String(error).slice(0, 500), iso(now), iso(now), id],
      },
      DROP_ENDED_STEPS,
    ],
    "write"
  );
  const row = r.rows[0];
  if (row) await sayFailed(db, id, String(row.rater_id), String(row.created_at), String(error), refund);
  return Boolean(row);
}

/** What a person is told when audits were switched off (PRESENCE_PROFILE_ENABLED) while theirs ran. */
export const SWITCHED_OFF = "Audits were switched off while yours was running, so we stopped it.";

/** Ends every queued or running audit, because audits are switched off. A runner that has not noticed can ask the model nothing more after this (./budget.mjs spendGate). */
export async function stopAudits(/** @type {any} */ db, { now = Date.now() } = {}) {
  const { rows } = await db.execute("SELECT id FROM presence_audits WHERE status IN ('queued', 'running')");
  for (const row of rows) await failAudit(db, String(row.id), SWITCHED_OFF, { now, refund: true });
}

/** The account's latest finished audit, with its result; `before` (an audit's created_at) asks for the one before it. */
export async function latestDone(/** @type {any} */ db, /** @type {string} */ raterId, { before = "" } = {}) {
  const r = await db.execute({
    sql: `SELECT * FROM presence_audits WHERE rater_id = ? AND status = 'done' ${before ? "AND created_at < ?" : ""} ORDER BY created_at DESC LIMIT 1`,
    args: before ? [raterId, before] : [raterId],
  });
  return rowOf(r.rows[0]);
}

/** The account's most recent audit of any status, without its state and result. */
export async function latestAudit(/** @type {any} */ db, /** @type {string} */ raterId) {
  return rowOf((await db.execute({ sql: `SELECT ${LIGHT} FROM presence_audits WHERE rater_id = ? ORDER BY created_at DESC LIMIT 1`, args: [raterId] })).rows[0]);
}

/**
 * The account's finished audits, newest first: when, the score, each surface's score.
 * @returns {Promise<{ id: string, score: number | null, surfaces: Partial<Record<import("./types").SurfaceId, number | null>>, auditedAt: string }[]>}
 */
export async function auditHistory(/** @type {any} */ db, /** @type {string} */ raterId, { limit = 12 } = {}) {
  const r = await db.execute({ sql: "SELECT id, score, surfaces, finished_at FROM presence_audits WHERE rater_id = ? AND status = 'done' ORDER BY created_at DESC LIMIT ?", args: [raterId, limit] });
  return r.rows.map((/** @type {any} */ row) => ({ id: String(row.id), score: row.score == null ? null : Number(row.score), surfaces: json(row.surfaces, {}), auditedAt: String(row.finished_at) }));
}

/** The latest finished audit's scores alone: all the public page may ever show. */
export async function publicScores(/** @type {any} */ db, /** @type {string} */ raterId) {
  return (await auditHistory(db, raterId, { limit: 1 }))[0] ?? null;
}

/** The bucket keys of everything the account's audits stored, for deleting them with the account. */
export async function auditObjectKeys(/** @type {any} */ db, /** @type {string} */ raterId) {
  const r = await db.execute({ sql: "SELECT capture FROM presence_audits WHERE rater_id = ? AND capture IS NOT NULL", args: [raterId] });
  return /** @type {string[]} */ (r.rows.flatMap((/** @type {any} */ row) => captureKeys(json(row.capture))));
}

/**
 * Trims the account's history: a failed audit loses its files at once, a
 * finished one when KEEP_FILES newer ones exist, and those beyond the newest
 * KEEP_RESULTS lose their full result. A row forgets its files only once they
 * are deleted, so when the bucket does not answer this throws and the next
 * call tries again (at the latest the hourly sweep, ./ending.mjs). The files of
 * a capture that never reached its audit are written down as it forgets them:
 * the capture job may still be storing them, and if it is killed before it
 * takes them out again, nothing else would know of them (../profile/deletes.mjs).
 * @param {any} db
 * @param {Pick<import("./artifacts.mjs").FileStore, "delete">} store
 * @param {string} raterId
 */
export async function pruneAudits(db, store, raterId) {
  const rows = (await db.execute({ sql: "SELECT id, status, capture FROM presence_audits WHERE rater_id = ? AND status IN ('done', 'failed') ORDER BY created_at DESC", args: [raterId] })).rows;
  let done = 0;
  for (const row of rows) {
    const isDone = String(row.status) === "done";
    if (isDone) done++;
    if (isDone && done > KEEP_RESULTS) await db.execute({ sql: "UPDATE presence_audits SET result = NULL WHERE id = ? AND result IS NOT NULL", args: [String(row.id)] });
    if (row.capture == null) continue;
    const capture = json(row.capture);
    const keys = captureKeys(capture);
    // A finished audit without a manifest never used the files its capture job was still storing.
    const drop = isDone ? keys.length > 0 && (done > KEEP_FILES || !capture?.manifest) : true;
    if (!drop) continue;
    await deleteFiles(store, keys);
    const forget = { sql: "UPDATE presence_audits SET capture = NULL WHERE id = ?", args: [String(row.id)] };
    await db.batch(capture?.manifest ? [forget] : [writeDown(keys), forget], "write");
  }
}
