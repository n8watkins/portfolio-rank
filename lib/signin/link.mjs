// One person, one account: an email account and a GitHub account that share an
// address become one (AUTOMATION.md "Email sign-in", "Linking").
//
// The rule: an address links ONLY when GitHub itself reports it as verified for
// the account signing in (GET /user/emails, `verified: true`; the sign-in
// already asks for the user:email scope). A public profile email, or an
// address GitHub lists as unverified, never links. The email side is proved
// by the one-time link, so both ends are proved.
//
// Either order:
//   - email first, then GitHub: at the GitHub sign-in, an email account with
//     one of the verified addresses is merged into the GitHub account;
//   - GitHub first, then email: the GitHub sign-in recorded the verified
//     addresses (a keyed hash each, in github_emails), so the email sign-in
//     for one of them is the GitHub account at once.
// Either way the account that goes on is the GitHub one (gh:<id>): claims,
// admin and everything that needs GitHub keep working, and the email account
// row stays only as the pointer (email_accounts.linked_to).
//
// The merge keeps both accounts' data under the GitHub id:
//   votes          all kept; where both voted on the same pair, the GitHub
//                  vote stays and the email one is dropped, so a pair counts
//                  once per person (the tier ranking drops it at its next
//                  full rebuild, as for a deleted account)
//   likes, lists   all kept (a like both have is kept once); lists move
//   quizzes, visits, watched gems, badges, polls
//                  all kept; where both have the same row, the GitHub one stays
//   game counters  added together
//   draws, badge checks   the email account's are dropped (derived, redrawn)
// The admin's GitHub account is never linked: the admin pages stay behind a
// real GitHub sign-in (lib/admin.ts), not a mailbox.
import { addressHash, validEmail } from "../email/gate.mjs";

export const GH_PREFIX = "gh:";

/** The GitHub account the admin pages belong to, "gh:<id>", or null when none is set. */
export function adminGithubId(env = globalThis.process?.env) {
  const id = String(env?.ADMIN_GITHUB_ID ?? "").trim();
  return /^\d{1,12}$/.test(id) ? `${GH_PREFIX}${id}` : null;
}

/** The lower-case addresses a GitHub /user/emails answer reports as verified; nothing else counts. */
export function verifiedAddresses(list) {
  if (!Array.isArray(list)) return [];
  const out = new Set();
  for (const e of list) {
    if (!e || e.verified !== true) continue;
    const ok = validEmail(e.email);
    if (ok) out.add(ok.toLowerCase());
  }
  return [...out];
}

/**
 * The signing-in GitHub account's verified addresses, asked of GitHub with
 * its own access token. Any failure is "none": signing in never depends on it.
 * @param {string | undefined} accessToken
 * @param {{ fetchImpl?: typeof fetch, apiBase?: string }} [options]
 */
export async function fetchVerifiedAddresses(accessToken, { fetchImpl = fetch, apiBase = "https://api.github.com" } = {}) {
  if (!accessToken) return [];
  try {
    const res = await fetchImpl(`${apiBase}/user/emails`, {
      headers: { authorization: `Bearer ${accessToken}`, accept: "application/vnd.github+json", "user-agent": "portfoliorank" },
      signal: AbortSignal.timeout(5000),
    });
    return res.ok ? verifiedAddresses(await res.json()) : [];
  } catch {
    return [];
  }
}

/** [table, column, how] of what an account owns, in the order it is merged. */
const MOVES = [
  ["likes", "rater_id", "ignore"],
  ["poll_votes", "voter", "ignore"],
  ["quiz_plays", "player", "ignore"],
  ["quiz_guesses", "player", "ignore"],
  ["player_visits", "player", "ignore"],
  ["gem_watch", "player", "ignore"],
  ["badges", "player", "ignore"],
];

async function hasTable(db, table) {
  return (await db.execute({ sql: "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", args: [table] })).rows.length > 0;
}

/** The statements that move everything of `from` (em:<id>) onto `to` (gh:<id>). */
async function mergeStatements(db, from, to) {
  const s = [];
  // Votes: the same pair twice counts once, for the GitHub account.
  s.push({ sql: "DELETE FROM votes WHERE rater_id = ?1 AND pair_key IS NOT NULL AND pair_key IN (SELECT pair_key FROM votes WHERE rater_id = ?2)", args: [from, to] });
  s.push({ sql: "UPDATE votes SET rater_id = ?2 WHERE rater_id = ?1", args: [from, to] });
  s.push({ sql: "UPDATE lists SET owner = ?2 WHERE owner = ?1", args: [from, to] });
  for (const [table, column] of MOVES) {
    if (!(await hasTable(db, table))) continue;
    s.push({ sql: `UPDATE OR IGNORE ${table} SET ${column} = ?2 WHERE ${column} = ?1`, args: [from, to] });
    s.push({ sql: `DELETE FROM ${table} WHERE ${column} = ?1`, args: [from] });
  }
  if (await hasTable(db, "player_counters")) {
    s.push({ sql: "INSERT INTO player_counters (player, k, n) SELECT ?2, k, n FROM player_counters WHERE player = ?1 ON CONFLICT(player, k) DO UPDATE SET n = n + excluded.n", args: [from, to] });
    s.push({ sql: "DELETE FROM player_counters WHERE player = ?1", args: [from] });
  }
  for (const [table, column] of [["matchups", "rater_id"], ["badge_checks", "player"]]) {
    if (await hasTable(db, table)) s.push({ sql: `DELETE FROM ${table} WHERE ${column} = ?1`, args: [from] });
  }
  return s;
}

/**
 * Merges the email account `emailId` (the row id, without "em:") into the
 * GitHub account `ghId` ("gh:<id>"), all or nothing, and records it.
 * @param {any} db
 */
export async function mergeEmailAccount(db, emailId, ghId) {
  const statements = await mergeStatements(db, `em:${emailId}`, ghId);
  statements.push({ sql: "UPDATE email_accounts SET linked_to = ?1 WHERE id = ?2 AND linked_to IS NULL", args: [ghId, emailId] });
  await db.batch(statements, "write");
}

/**
 * A GitHub sign-in: remembers the account's verified addresses and merges any
 * email account that has one of them. Returns the addresses linked now.
 * @param {any} db
 * @param {{ ghId: string, login?: string, createdAt?: string, addresses: string[], secret?: string, now?: number, admin?: string | null }} p
 */
export async function linkGithubAccount(db, { ghId, login, createdAt, addresses, secret, now = Date.now(), admin = adminGithubId() }) {
  const linked = [];
  if (!ghId.startsWith(GH_PREFIX) || ghId === admin) return linked;
  for (const address of addresses) {
    const hash = addressHash(address, secret);
    const known = (await db.execute({ sql: "SELECT gh_id FROM github_emails WHERE email_hash = ?", args: [hash] })).rows[0];
    // An address already tied to another GitHub account stays with it.
    if (known && String(known.gh_id) !== ghId) continue;
    await db.execute({
      sql: `INSERT INTO github_emails (email_hash, gh_id, login, gh_created_at, verified_at) VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(email_hash) DO UPDATE SET login = excluded.login, gh_created_at = excluded.gh_created_at, verified_at = excluded.verified_at`,
      args: [hash, ghId, login ?? null, createdAt ?? null, new Date(now).toISOString()],
    });
    const acct = (await db.execute({ sql: "SELECT id, linked_to FROM email_accounts WHERE email_hash = ?", args: [hash] })).rows[0];
    if (acct && !acct.linked_to) {
      await mergeEmailAccount(db, String(acct.id), ghId);
      linked.push(address);
    }
  }
  return linked;
}

/**
 * An email sign-in's account row, resolved: the GitHub account it was
 * merged into, or merged now because GitHub already vouched for the address.
 * Returns null when it stays an email account.
 * @param {any} db
 * @param {{ id: string, email_hash?: string, linked_to?: string | null }} row   the email_accounts row (id without "em:")
 * @param {string} hash   the address's keyed hash
 * @returns {Promise<null | { id: string, login: string | null, createdAt: string | null }>}
 */
export async function resolveLinked(db, row, hash, { admin = adminGithubId() } = {}) {
  let ghId = row.linked_to ? String(row.linked_to) : null;
  if (!ghId) {
    const g = (await db.execute({ sql: "SELECT gh_id FROM github_emails WHERE email_hash = ?", args: [hash] })).rows[0];
    if (!g || String(g.gh_id) === admin) return null;
    ghId = String(g.gh_id);
    await mergeEmailAccount(db, String(row.id), ghId);
  }
  if (ghId === admin) return null;
  const who = (await db.execute({ sql: "SELECT login, gh_created_at FROM github_emails WHERE gh_id = ? ORDER BY verified_at DESC LIMIT 1", args: [ghId] })).rows[0];
  return { id: ghId, login: who?.login == null ? null : String(who.login), createdAt: who?.gh_created_at == null ? null : String(who.gh_created_at) };
}
