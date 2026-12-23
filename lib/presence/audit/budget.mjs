// @ts-check
// What all accounts' audits together may cost in one UTC day (owner,
// 2026-12-22). The cap per account (./jobs.mjs AUDITS_PER_DAY) says nothing
// about how many accounts there are, so these limits are the site's:
//
//   a count     SITE_AUDITS_PER_DAY audits started
//   a budget    SITE_USD_PER_DAY dollars. An audit reserves RESERVE_USD when
//               it starts, so audits still running are counted before their
//               bill is known; once it is done only what it cost counts
//   a ceiling   AUDIT_MAX_USD for one audit: past it no further model call is
//               made, and the audit ends with what it has read
//
// The database decides, in the one INSERT (reserveSpend), so starts at the
// same moment cannot pass the limit together. A row holds no account: it
// stays when the account is deleted, or deleting it would free the budget.
//
// The last line of defence is the monthly limit set on the Anthropic account
// itself (docs/PRESENCE-AUDIT.md), which no fault here can pass.

/** Audits all accounts together may start in one UTC day. */
export const SITE_AUDITS_PER_DAY = 10;
/** Dollars of model time all audits of one UTC day may cost. */
export const SITE_USD_PER_DAY = 40;
/** What a running audit is counted as until it is done. The recorded real one cost $2.96. */
export const RESERVE_USD = 4;
/** The most one audit may cost before it stops asking the model. */
export const AUDIT_MAX_USD = 8;
/** What a call is counted as when the API's answer never said (cut off, timed out) or its model has no price here: it may still be billed. */
export const UNKNOWN_CALL_USD = 1;
/** The owner is told at this share of either limit, and again when it is used up. */
export const WARN_SHARE = 0.5;

const dayOf = (/** @type {number | Date} */ now) => new Date(now).toISOString().slice(0, 10);

/** SQL: what a row counts as. */
const COUNTS_AS = "CASE WHEN settled = 1 THEN spent_usd ELSE MAX(spent_usd, reserved_usd) END";

/**
 * Reserves an audit's place in the day. False when the count or the budget is used up.
 * @param {any} db
 * @param {string} auditId
 */
export async function reserveSpend(db, auditId, { now = Date.now(), audits = SITE_AUDITS_PER_DAY, usd = SITE_USD_PER_DAY, reserve = RESERVE_USD } = {}) {
  const day = dayOf(now);
  const r = await db.execute({
    sql: `INSERT INTO presence_audit_spend (audit_id, day, reserved_usd)
          SELECT ?, ?, ? WHERE (SELECT COUNT(*) FROM presence_audit_spend WHERE day = ?) < ?
            AND (SELECT COALESCE(SUM(${COUNTS_AS}), 0) FROM presence_audit_spend WHERE day = ?) + ? <= ?`,
    args: [auditId, day, reserve, day, audits, day, reserve, usd],
  });
  return r.rowsAffected > 0;
}

/**
 * Before a stage: from here until recordCalls, a runner that dies may have
 * spent money nobody wrote down. Still open from an earlier try, that is what
 * happened, so one unknown call is counted for it.
 */
export async function openCalls(/** @type {any} */ db, /** @type {string} */ auditId) {
  await db.execute({ sql: "UPDATE presence_audit_spend SET calls = calls + open, spent_usd = spent_usd + open * ?, open = 1 WHERE audit_id = ?", args: [UNKNOWN_CALL_USD, auditId] });
}

/** What a log of calls is counted as. A call refused before it ran (a bad key, a rate limit) costs nothing. */
export function countedUsd(/** @type {import("./types").AiCallLog[]} */ calls) {
  return calls.reduce((sum, c) => {
    const tokens = c.inputTokens + c.outputTokens + c.cacheReadTokens + c.cacheWriteTokens;
    if (tokens) return sum + (c.usd ?? UNKNOWN_CALL_USD);
    return sum + (c.ok || /^(auth|rate_limited|missing_key):/.test(c.error ?? "") ? 0 : UNKNOWN_CALL_USD);
  }, 0);
}

/** After a stage, however it ended: adds what its calls cost. */
export async function recordCalls(/** @type {any} */ db, /** @type {string} */ auditId, /** @type {import("./types").AiCallLog[]} */ calls) {
  await db.execute({
    sql: "UPDATE presence_audit_spend SET open = 0, calls = calls + ?, spent_usd = spent_usd + ? WHERE audit_id = ?",
    args: [calls.length, countedUsd(calls), auditId],
  });
}

/** What the audit has cost so far. */
export async function spentOn(/** @type {any} */ db, /** @type {string} */ auditId) {
  const row = (await db.execute({ sql: "SELECT spent_usd FROM presence_audit_spend WHERE audit_id = ?", args: [auditId] })).rows[0];
  return Number(row?.spent_usd ?? 0);
}

/** The audit is done: from now on it counts as what it cost, no longer as its reservation. */
export async function settleSpend(/** @type {any} */ db, /** @type {string} */ auditId) {
  await db.execute({ sql: "UPDATE presence_audit_spend SET settled = 1 WHERE audit_id = ? AND open = 0", args: [auditId] });
}

/**
 * Gives a failed audit's place back, only when the model was never asked and
 * no runner died while it might have been. Returns whether it did: an audit
 * that spent money keeps its place, its reservation and the account's count.
 */
export async function releaseSpend(/** @type {any} */ db, /** @type {string} */ auditId) {
  const r = await db.execute({ sql: "DELETE FROM presence_audit_spend WHERE audit_id = ? AND calls = 0 AND open = 0", args: [auditId] });
  return r.rowsAffected > 0;
}

/** The day so far, against its limits. */
export async function spendToday(/** @type {any} */ db, { now = Date.now(), audits = SITE_AUDITS_PER_DAY, usd = SITE_USD_PER_DAY } = {}) {
  const row = (await db.execute({ sql: `SELECT COUNT(*) AS n, COALESCE(SUM(${COUNTS_AS}), 0) AS usd FROM presence_audit_spend WHERE day = ?`, args: [dayOf(now)] })).rows[0];
  const used = { audits: Number(row?.n ?? 0), usd: Number(row?.usd ?? 0) };
  // Full once the next audit's reservation no longer fits, not only at the last dollar.
  return { ...used, capAudits: audits, capUsd: usd, full: used.audits >= audits || used.usd + RESERVE_USD > usd, share: Math.max(used.audits / audits, used.usd / usd) };
}

export const SPEND_ALERT_KEYS = ["presence-spend-half", "presence-spend-full"];

/** The owner's alerts (pipeline/alerts.mjs): half of a day's limit used, and all of it. */
export async function spendConditions(/** @type {any} */ db, { now = Date.now() } = {}) {
  const s = await spendToday(db, { now });
  const said = `${s.audits} of ${s.capAudits} audits and about $${s.usd.toFixed(2)} of $${s.capUsd} today (UTC), counting $${RESERVE_USD} for each one still running.`;
  if (s.full) return [{ key: SPEND_ALERT_KEYS[1], kind: "problem", title: "Presence audits: today's budget is used up", detail: `${said} New audits are refused until midnight UTC.` }];
  if (s.share >= WARN_SHARE) return [{ key: SPEND_ALERT_KEYS[0], kind: "problem", title: "Presence audits: half of today's budget is used", detail: said }];
  return [];
}
