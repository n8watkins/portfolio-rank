// @ts-check
// What all accounts' audits together may cost in one UTC day (owner,
// 2026-12-22). The cap per account (./jobs.mjs AUDITS_PER_DAY) says nothing
// about how many accounts there are, so these limits are the site's:
//
//   a count     SITE_AUDITS_PER_DAY audits started
//   a budget    SITE_USD_PER_DAY dollars, kept in two places. A new audit
//               only starts when RESERVE_USD is still free for it, and every
//               single question to the model first holds the most it can cost
//               (spendGate): what was spent and what is held never pass the
//               budget together, however many audits run and whatever crashes
//   a ceiling   AUDIT_MAX_USD for one audit, held the same way. When either
//               is reached no further question is asked, and the audit ends
//               with what it has read
//
// The database decides, each time in one statement, so audits at the same
// moment cannot pass a limit together. An audit's money belongs to the UTC
// day it started on, also when it runs past midnight. A row holds no
// account: it stays when the account is deleted, or deleting it would free
// the budget.
//
// The last line of defence is the monthly limit set on the Anthropic account
// itself (docs/PRESENCE-AUDIT.md), which no fault here can pass.

/** Audits all accounts together may start in one UTC day. */
export const SITE_AUDITS_PER_DAY = 10;
/** Dollars of model time all audits of one UTC day may cost. */
export const SITE_USD_PER_DAY = 10;
/**
 * What must be free for an audit to start, and the least a running one counts
 * as when the next one asks. The recorded real one read 75,932 tokens and wrote
 * 58,723: $0.74 at the prices of the audit's model (./ai.mjs PRICES).
 */
export const RESERVE_USD = 1;
/** The most one audit may cost: a normal one, with room to ask a cut-off question again. */
export const AUDIT_MAX_USD = 2;
/** The owner is told at this share of either limit, and again when it is used up. */
export const WARN_SHARE = 0.5;

const dayOf = (/** @type {number | Date} */ now) => new Date(now).toISOString().slice(0, 10);

/** SQL: what a row has cost, its questions still out at the most they can cost. */
const USED = "spent_usd + held_usd";
/** SQL: what a row counts as when a new audit asks for a place. */
const COUNTS_AS = `CASE WHEN settled = 1 THEN ${USED} ELSE MAX(${USED}, reserved_usd) END`;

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
 * The permission every single question to the model needs (./ai.mjs judge).
 *
 *   hold(usd)          before it is sent: sets aside the most it can cost.
 *                      "held", or why not: "audit_limit" and "day_limit" are
 *                      the two budgets, "ended" means the audit is over, so a
 *                      runner that was given up on can spend nothing more
 *   settle(held, usd)  after it: what was held becomes what it cost. When
 *                      this is never reached (a crash) or fails, the money
 *                      stays held, so it stays counted at the most it can be
 *
 * `spare` asks for money no running audit still needs: the others count as
 * their whole reservation. For what is good to have, not for the question.
 * @param {any} db
 * @param {string} auditId
 * @returns {import("./types").SpendGate}
 */
export function spendGate(db, auditId, { usd: dayMax = SITE_USD_PER_DAY, auditMax = AUDIT_MAX_USD } = {}) {
  return {
    hold: async (usd, { spare = false } = {}) => {
      const counted = spare ? `CASE WHEN audit_id = me.audit_id THEN ${USED} ELSE ${COUNTS_AS} END` : USED;
      const r = await db.execute({
        sql: `UPDATE presence_audit_spend AS me SET held_usd = ROUND(held_usd + ?, 6), calls = calls + 1
              WHERE audit_id = ? AND ${USED} + ? <= ?
                AND (SELECT SUM(${counted}) FROM presence_audit_spend WHERE day = me.day) + ? <= ?
                AND EXISTS (SELECT 1 FROM presence_audits WHERE id = me.audit_id AND status = 'running')`,
        args: [usd, auditId, usd, auditMax, usd, dayMax],
      });
      if (r.rowsAffected > 0) return "held";
      const row = (
        await db.execute({
          sql: `SELECT ${USED} AS used, (SELECT status FROM presence_audits WHERE id = s.audit_id) AS status FROM presence_audit_spend AS s WHERE audit_id = ?`,
          args: [auditId],
        })
      ).rows[0];
      if (row?.status !== "running") return "ended";
      return Number(row.used) + usd > auditMax ? "audit_limit" : "day_limit";
    },
    settle: async (held, usd) => {
      await db.execute({
        sql: "UPDATE presence_audit_spend SET held_usd = ROUND(MAX(0, held_usd - ?), 6), spent_usd = ROUND(spent_usd + ?, 6) WHERE audit_id = ?",
        args: [held, usd, auditId],
      });
    },
  };
}

/** What a log of calls is counted as: a call the API turned away costs nothing, one with no price the most it can. */
export function countedUsd(/** @type {import("./types").AiCallLog[]} */ calls) {
  return calls.reduce((sum, c) => sum + (c.rejected ? 0 : (c.usd ?? c.atMostUsd ?? 0)), 0);
}

/** What the audit has cost so far, a question still out (or lost with its runner) at the most it can cost. */
export async function spentOn(/** @type {any} */ db, /** @type {string} */ auditId) {
  const row = (await db.execute({ sql: `SELECT ${USED} AS used FROM presence_audit_spend WHERE audit_id = ?`, args: [auditId] })).rows[0];
  return Number(row?.used ?? 0);
}

/** The audit is over: from now on it counts as what it cost, no longer as its reservation. */
export async function settleSpend(/** @type {any} */ db, /** @type {string} */ auditId) {
  await db.execute({ sql: "UPDATE presence_audit_spend SET settled = 1 WHERE audit_id = ?", args: [auditId] });
}

/**
 * Gives a failed audit's place in the day back, only when it cost nothing:
 * the model was never asked, or the API turned every question away. Returns
 * whether it did.
 */
export async function releaseSpend(/** @type {any} */ db, /** @type {string} */ auditId) {
  const r = await db.execute({ sql: "DELETE FROM presence_audit_spend WHERE audit_id = ? AND spent_usd = 0 AND held_usd = 0", args: [auditId] });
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
  const said = `${s.audits} of ${s.capAudits} audits and about $${s.usd.toFixed(2)} of $${s.capUsd} today (UTC), counting at least $${RESERVE_USD} for each one still running.`;
  if (s.full) return [{ key: SPEND_ALERT_KEYS[1], kind: "problem", title: "Presence audits: today's budget is used up", detail: `${said} New audits are refused until midnight UTC.` }];
  if (s.share >= WARN_SHARE) return [{ key: SPEND_ALERT_KEYS[0], kind: "problem", title: "Presence audits: half of today's budget is used", detail: said }];
  return [];
}
