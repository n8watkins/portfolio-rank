// The admin taking a public profile page down, and allowing it again
// (/admin/presence, POST /api/admin/presence-takedowns). Table
// presence_takedowns (./schema.mjs) is both the state and the record: one row
// per decision, with who made it and when, and the latest row of an account
// says whether its page is down (./store.mjs reads it with the profile).
// Nothing else of the account changes: its profile, files, audits and its own
// public or private choice stay as they are.

import { TAKEN_DOWN_REASON } from "./store.mjs";

/** The longest reason kept: one line the person reads on their own page. */
export const REASON_MAX = 200;

/** Records a take down. False when the account has no profile. `reason` is checked by the caller. */
export async function takeDown(db, { raterId, reason, actor, now = Date.now() }) {
  if (!reason) throw new Error("a take down needs a reason");
  const r = await db.execute({
    sql: `INSERT INTO presence_takedowns (rater_id, action, reason, actor, at)
          SELECT rater_id, 'down', ?, ?, ? FROM presence_profiles WHERE rater_id = ?`,
    args: [reason, actor, new Date(now).toISOString(), raterId],
  });
  return r.rowsAffected > 0;
}

/** Allows a page that is down again. False (nothing recorded) when it is not down. */
export async function allowAgain(db, { raterId, actor, now = Date.now() }) {
  const r = await db.execute({
    sql: `INSERT INTO presence_takedowns (rater_id, action, reason, actor, at)
          SELECT p.rater_id, 'allow', NULL, ?, ? FROM presence_profiles p WHERE p.rater_id = ? AND ${TAKEN_DOWN_REASON} IS NOT NULL`,
    args: [actor, new Date(now).toISOString(), raterId],
  });
  return r.rowsAffected > 0;
}

/** Rows listed: enough for the owner to work through. */
const LIST_LIMIT = 500;

/**
 * The pages the admin can act on: every profile that is public or taken down,
 * down ones first.
 * @returns {Promise<{ raterId: string, handle: string, login: string, name: string, down: { reason: string, actor: string, at: string } | null }[]>}
 */
export async function listPublicPages(db) {
  const r = await db.execute({
    sql: `SELECT p.rater_id, p.handle, p.login, p.display_name, t.reason, t.actor, t.at
          FROM presence_profiles p
          LEFT JOIN presence_takedowns t
            ON t.id = (SELECT MAX(id) FROM presence_takedowns WHERE rater_id = p.rater_id) AND t.action = 'down'
          WHERE p.visibility = 'public' OR t.id IS NOT NULL
          ORDER BY t.id IS NULL, p.handle LIMIT ?`,
    args: [LIST_LIMIT],
  });
  return r.rows.map((x) => ({
    raterId: String(x.rater_id),
    handle: String(x.handle),
    login: String(x.login),
    name: String(x.display_name || x.login),
    down: x.reason == null ? null : { reason: String(x.reason), actor: String(x.actor), at: String(x.at) },
  }));
}
