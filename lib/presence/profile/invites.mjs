// @ts-check
// Who may use the presence profile and its audit while it is by invitation
// (owner, 2026-12-22). The list is in the database, never in this public
// repository; the owner edits it at /admin/presence.
//
// An invite is written for a GitHub login, the only thing the owner knows
// about a person beforehand. The first account that uses it is written into
// it, and from then on the invite is that account's: a login that is renamed
// and registered again by someone else opens nothing.
import { HANDLE, handleOf } from "./rules.mjs";

/** Open to every GitHub account only when PRESENCE_OPEN is exactly "true"; anything else means by invitation. */
export const presenceOpen = (/** @type {Record<string, string | undefined>} */ env = process.env) => /^true$/i.test(String(env.PRESENCE_OPEN ?? ""));

/**
 * Whether this account is on the list. Binds an unused invite to it.
 * @param {any} db
 * @param {{ raterId: string, login: string }} account
 */
export async function isInvited(db, { raterId, login }, { now = Date.now() } = {}) {
  const mine = await db.execute({ sql: "SELECT 1 FROM presence_invites WHERE rater_id = ?", args: [raterId] });
  if (mine.rows.length) return true;
  const r = await db.execute({
    sql: "UPDATE presence_invites SET rater_id = ?, used_at = ? WHERE login = ? AND rater_id IS NULL",
    args: [raterId, new Date(now).toISOString(), handleOf(login)],
  });
  return r.rowsAffected > 0;
}

/**
 * Whether isInvited() would say yes, without binding the invite: one read.
 * @param {any} db
 * @param {{ raterId: string, login: string }} account
 */
export async function hasInvite(db, { raterId, login }) {
  const r = await db.execute({
    sql: "SELECT 1 FROM presence_invites WHERE rater_id = ? OR (login = ? AND rater_id IS NULL) LIMIT 1",
    args: [raterId, handleOf(login)],
  });
  return r.rows.length > 0;
}

/**
 * Invites a GitHub login. Returns the login as stored, or null when it is not
 * one. Someone already on the list stays as they are.
 * @param {any} db
 * @param {unknown} login
 */
export async function addInvite(db, login, { now = Date.now() } = {}) {
  const handle = handleOf(String(login ?? "").trim().replace(/^@/, ""));
  if (!HANDLE.test(handle)) return null;
  await db.execute({ sql: "INSERT OR IGNORE INTO presence_invites (login, added_at) VALUES (?, ?)", args: [handle, new Date(now).toISOString()] });
  return handle;
}

/**
 * Takes an invite back. The person's profile and audits stay stored: they can make nothing new, and can still
 * download and remove what is theirs from the settings page (./server.ts ownerAccount).
 */
export async function removeInvite(/** @type {any} */ db, /** @type {unknown} */ login) {
  const r = await db.execute({ sql: "DELETE FROM presence_invites WHERE login = ?", args: [handleOf(String(login ?? ""))] });
  return r.rowsAffected > 0;
}

/** @returns {Promise<{ login: string, addedAt: string, usedAt: string | null }[]>} newest first */
export async function listInvites(/** @type {any} */ db) {
  const r = await db.execute("SELECT login, added_at, used_at FROM presence_invites ORDER BY added_at DESC, login");
  return r.rows.map((/** @type {any} */ x) => ({ login: String(x.login), addedAt: String(x.added_at), usedAt: x.used_at == null ? null : String(x.used_at) }));
}
