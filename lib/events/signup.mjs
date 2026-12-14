// signup_completed (lib/events/core.mjs): an account's first sign-in. Sessions
// are JWTs with no account table for GitHub, so "first" is worked out here:
// the event's id is the account's (one per account, ever, within the
// retention), and an account that already has votes, likes, lists or claims
// signed in before this was measured, so it records nothing. An account that
// signed in before but did none of those counts once, at its next sign-in.
import { recordEvent } from "./core.mjs";

/** Whether `raterId` already did something that needs an account (or a practice vote moved to it). */
export async function hasHistory(db, raterId) {
  const res = await db.execute({
    sql: `SELECT 1 FROM votes WHERE rater_id = ?1
          UNION ALL SELECT 1 FROM likes WHERE rater_id = ?1
          UNION ALL SELECT 1 FROM lists WHERE owner = ?1
          UNION ALL SELECT 1 FROM claims WHERE owner = ?1
          LIMIT 1`,
    args: [raterId],
  });
  return res.rows.length > 0;
}

/**
 * Records signup_completed for a sign-in of `raterId` by `provider` ("github"
 * or "email") unless the account has a history. Never throws.
 * @param {*} db
 * @param {{ raterId: string, provider: string, ctx?: { ua: string|null, mobileHint?: string, session?: string|null, source?: string|null } | null,
 *   internal?: boolean, now?: Date, secret?: string }} o
 */
export async function recordSignup(db, { raterId, provider, ctx = null, internal = false, now = new Date(), secret }) {
  try {
    if (!raterId || (await hasHistory(db, raterId))) return { recorded: false };
    return await recordEvent(
      db,
      {
        name: "signup_completed",
        key: ["account", raterId],
        at: now,
        actor: raterId,
        stage: provider,
        ua: ctx?.ua ?? null,
        mobileHint: ctx?.mobileHint ?? "",
        session: ctx?.session ?? null,
        source: ctx?.source ?? null,
        internal,
      },
      { secret }
    );
  } catch (e) {
    console.log(JSON.stringify({ event: "events.record_failed", name: "signup_completed", error: String(e?.message ?? e).slice(0, 200) }));
    return { recorded: false };
  }
}
