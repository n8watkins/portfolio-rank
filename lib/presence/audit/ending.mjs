// @ts-check
// What happens once an audit is over, whatever ended it: the files of a
// failed one are deleted, and whoever asked to be told gets one email.
//
// The address (presence_audits.notify_email) is optional, typed by the
// audit's owner, and kept with that audit alone:
//
//   set or cleared   only by the audit's owner, only while it runs
//   erased           in the same transaction that reads it to send the email,
//                    so two runners, a retried step and a page that looks at
//                    the wrong moment can never send two. The price: an email
//                    the provider refuses is not tried again (the result is
//                    on the page either way)
//   never logged     and never part of a row (./jobs.mjs AuditRow), a backup
//                    (scripts/lib/snapshot.mjs) or the public page
//
// The email says that the audit is ready, or that it did not finish, and
// links to the page behind sign-in. No score, no finding, no name: the
// address may be someone else's. How often one address can be written to is
// the email gate's rule (lib/email/gate.mjs, kind "audit-ready"). While audits
// are switched off that page is gone: the address is erased and nothing sent.
import { DROP_ENDED_STEPS, failStalled, getAuditLight, pruneAudits, stopAudits } from "./jobs.mjs";

export const AUDIT_EMAIL_KIND = "audit-ready";

/**
 * What the end of an audit needs from its surroundings.
 * @typedef {{
 *   db: any,
 *   store: import("./artifacts.mjs").FileStore | null,
 *   gate: { send: (m: { kind: string, to: string, subject: string, text: string }) => Promise<{ sent: boolean, reason?: string }> } | null,
 *   siteUrl: string,
 *   enabled?: () => boolean,
 *   log?: (event: string, data?: Record<string, unknown>) => void,
 * }} EndContext
 *   `enabled`: whether PRESENCE_PROFILE_ENABLED is on (lib/presence/profile/flag.ts); on when left out
 */

/**
 * Sets the address to tell when this audit ends, or clears it with null.
 * False when there is no such audit of this account running.
 * @param {any} db
 * @param {{ id: string, raterId: string, email: string | null }} notice `email` is already checked (lib/email/gate.mjs validEmail)
 */
export async function setNotice(db, { id, raterId, email }) {
  const r = await db.execute({ sql: "UPDATE presence_audits SET notify_email = ? WHERE id = ? AND rater_id = ? AND status IN ('queued', 'running')", args: [email, id, raterId] });
  return r.rowsAffected > 0;
}

/** The address waiting on this account's audit, for its owner's page alone. */
export async function noticeAddress(/** @type {any} */ db, /** @type {{ id: string, raterId: string }} */ { id, raterId }) {
  const row = (await db.execute({ sql: "SELECT notify_email FROM presence_audits WHERE id = ? AND rater_id = ? AND status IN ('queued', 'running')", args: [id, raterId] })).rows[0];
  return row?.notify_email == null ? null : String(row.notify_email);
}

/** Takes the address off an audit that is over: whoever gets it is the only one who ever will. */
async function takeNotice(/** @type {any} */ db, /** @type {string} */ id) {
  const [found] = await db.batch(
    [
      { sql: "SELECT notify_email FROM presence_audits WHERE id = ? AND status IN ('done', 'failed') AND notify_email IS NOT NULL", args: [id] },
      { sql: "UPDATE presence_audits SET notify_email = NULL WHERE id = ? AND status IN ('done', 'failed')", args: [id] },
    ],
    "write"
  );
  return found.rows[0] ? String(found.rows[0].notify_email) : null;
}

/** The email, for an audit that is ready or one that did not finish. */
export function auditEmail(/** @type {"done" | "failed"} */ status, /** @type {string} */ siteUrl) {
  const link = `${siteUrl}/me`;
  const why = "You get this one email because someone entered this address when they started an audit on PortfolioRank. The address has been erased from the audit. If it wasn't you, you can ignore this.";
  return status === "done"
    ? { subject: "Your PortfolioRank audit is ready", text: ["Your audit is ready.", "", `Read it here: ${link}`, "You'll be asked to sign in with GitHub if you aren't already.", "", why].join("\n") }
    : { subject: "Your PortfolioRank audit didn't finish", text: ["Your audit stopped before it finished, so there is no result.", "", `See what happened and try again: ${link}`, "You'll be asked to sign in with GitHub if you aren't already.", "", why].join("\n") };
}

/**
 * Everything that is left to do for an audit that is over. Safe to call any
 * number of times, by anyone, also for an audit that still runs or is gone.
 * It never throws: what could not be done now, the sweep does.
 * @param {EndContext} ctx
 * @param {string} id
 * @param {{ tell?: boolean }} [options] `tell: false` erases the address and sends nothing (the person was told on the spot)
 */
export async function afterEnd({ db, store, gate, siteUrl, enabled = () => true, log = () => {} }, id, { tell = true } = {}) {
  const said = (/** @type {unknown} */ e) => String(/** @type {any} */ (e)?.message ?? e).slice(0, 200);
  try {
    const row = await getAuditLight(db, id);
    if (row?.status !== "done" && row?.status !== "failed") return;
    if (row.notify) {
      const to = await takeNotice(db, id);
      if (to && tell && enabled()) {
        const out = gate ? await gate.send({ kind: AUDIT_EMAIL_KIND, to, ...auditEmail(row.status, siteUrl) }) : { sent: false, reason: "no_transport" };
        log("presence_audit.email", { id, sent: out.sent, ...(out.reason ? { reason: out.reason } : {}) });
      }
    }
    if (store) await pruneAudits(db, store, row.raterId).catch((e) => log("presence_audit.files_left", { id, error: said(e) }));
  } catch (e) {
    log("presence_audit.end_failed", { id, error: said(e) });
  }
}

/**
 * The hourly safety net (worker/audit-endings.ts): ends every audit whose
 * runner is gone, though nobody is looking, and finishes what the end of any
 * audit left undone. While audits are switched off it ends the ones still
 * running too. Returns how many audits it had to see to.
 * @param {EndContext} ctx
 * @param {{ now?: number }} [options]
 */
export async function sweepAudits(ctx, { now = Date.now() } = {}) {
  await failStalled(ctx.db, null, { now });
  if (ctx.enabled && !ctx.enabled()) await stopAudits(ctx.db, { now });
  await ctx.db.batch(["UPDATE presence_audits SET state = NULL WHERE status IN ('done', 'failed') AND state IS NOT NULL", DROP_ENDED_STEPS], "write");
  const left = (await ctx.db.execute("SELECT id FROM presence_audits WHERE status IN ('done', 'failed') AND (notify_email IS NOT NULL OR (status = 'failed' AND capture IS NOT NULL))")).rows;
  for (const row of left) await afterEnd(ctx, String(row.id));
  return left.length;
}
