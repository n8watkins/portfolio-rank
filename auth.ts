import NextAuth, { type NextAuthConfig } from "next-auth";
import GitHub from "next-auth/providers/github";
import Credentials from "next-auth/providers/credentials";
import { db, ensureSchema } from "@/lib/db";
import { consumeToken } from "@/lib/signin/store.mjs";
import { fetchVerifiedAddresses, linkGithubAccount } from "@/lib/signin/link.mjs";
import { EMAIL_SIGNIN_ENABLED } from "@/lib/signin/flag";
import { authLogger } from "@/lib/log";
import { SESSION_VERSION, isCurrentSession } from "@/lib/session-version.mjs";
import { adminRaterId, revokedAt, sessionValid, signedInAt } from "@/lib/session-revocation.mjs";
import { recordSignup } from "@/lib/events/signup.mjs";
import { currentContext } from "@/lib/events/server";

// JWT sessions (no DB adapter). Two ways in:
// - GitHub: raterId is the stable GitHub identity (gh:<github numeric id>);
//   login is the GitHub login, for display only.
// - Email: a one-time link (lib/signin, POST /api/signin/email sends it, the
//   page /signin/email asks for one click so mail scanners can't use it up);
//   the "email-link" provider below consumes the link's token once, and
//   raterId is em:<random account id>; login is the address, shown only to
//   its owner. An address GitHub reports as verified for a GitHub account
//   makes the two one account (gh:<id>, lib/signin/link.mjs), in either order.
// Reads AUTH_GITHUB_ID / AUTH_GITHUB_SECRET / AUTH_SECRET from env.
declare module "next-auth" {
  interface Session {
    raterId?: string;
    login?: string;
    /** When the account was created (ISO 8601): GitHub's date, for MIN_GITHUB_ACCOUNT_AGE_DAYS, or the email account's. */
    accountCreatedAt?: string;
    /**
     * This is the admin's account (ADMIN_GITHUB_ID), so the menus show an
     * "Admin" link. Display only: every admin page and API checks again on
     * the server (lib/admin.ts requireAdmin).
     */
    isAdmin?: boolean;
    /** How the account signs in. */
    provider?: "github" | "email";
  }
}

/** The "email-link" provider: consumes a sign-in link's token once (lib/signin/store.mjs). */
const emailLink = Credentials({
  id: "email-link",
  name: "Email link",
  credentials: { token: {} },
  async authorize(credentials) {
    await ensureSchema();
    const out = await consumeToken(db(), String(credentials?.token ?? ""), { secret: process.env.AUTH_SECRET });
    const account = "account" in out ? out.account : null;
    if (!account) return null;
    // linked: the address is a GitHub account's verified one, so this is that account (lib/signin/link.mjs).
    return { id: account.id, email: account.email, createdAt: account.createdAt, login: account.login, linked: account.linked } as { id: string; email: string };
  },
});

/**
 * Whether a signed-in session may go on (lib/session-revocation.mjs): not
 * signed out by "Sign out everywhere" or account deletion, and for the
 * admin, signed in within ADMIN_SESSION_MS. If the database can't say, an
 * admin session ends (it signs in again) and anyone else's goes on.
 */
async function stillValid(token: Record<string, unknown>): Promise<boolean> {
  const raterId = typeof token.raterId === "string" ? token.raterId : null;
  if (!raterId) return true;
  const isAdmin = raterId === adminRaterId();
  try {
    await ensureSchema();
    return sessionValid(token, { revokedAt: await revokedAt(db(), raterId), isAdmin, now: Date.now() });
  } catch (e) {
    console.error(JSON.stringify({ event: "session_check_failed", admin: isAdmin, error: String((e as Error)?.message ?? e).slice(0, 200) }));
    return !isAdmin;
  }
}

/**
 * At a GitHub sign-in: the addresses GitHub reports as verified for this
 * account link to the email account of the same address, if any
 * (lib/signin/link.mjs). Only while email sign-in is on; never blocks signing in.
 */
async function linkEmailAccounts(token: Record<string, unknown>, accessToken: string | undefined) {
  if (!EMAIL_SIGNIN_ENABLED) return;
  try {
    const addresses = await fetchVerifiedAddresses(accessToken);
    if (!addresses.length) return;
    await ensureSchema();
    await linkGithubAccount(db(), {
      ghId: String(token.raterId),
      login: String(token.login),
      createdAt: typeof token.accountCreatedAt === "string" ? token.accountCreatedAt : undefined,
      addresses,
      secret: process.env.AUTH_SECRET,
    });
  } catch (e) {
    console.error(JSON.stringify({ event: "email_link_failed", error: String((e as Error)?.message ?? e).slice(0, 200) }));
  }
}

/** Records signup_completed for an account's first sign-in (lib/events/signup.mjs); never blocks signing in. */
async function countSignup(raterId: string, provider: "github" | "email") {
  try {
    await ensureSchema();
    await recordSignup(db(), { raterId, provider, ctx: await currentContext(), internal: raterId === adminRaterId(), secret: process.env.AUTH_SECRET ?? "" });
  } catch {
    // recordSignup logs its own failures.
  }
}

const config: NextAuthConfig = {
  // The email link only while email sign-in is on (lib/signin/flag.ts).
  providers: EMAIL_SIGNIN_ENABLED ? [GitHub, emailLink] : [GitHub],
  trustHost: true,
  // Sign-in and its errors open the site's own dialog (components/SignInModal),
  // never Auth.js's unstyled stock pages.
  pages: { signIn: "/?signin=1", error: "/?signin=1" },
  // Error type and a masked message only; see lib/log.ts.
  logger: authLogger,
  callbacks: {
    async jwt({ token, account, profile, user }) {
      if (account?.provider === "github" && profile) {
        token.sv = SESSION_VERSION;
        token.raterId = `gh:${profile.id}`;
        token.login = String(profile.login);
        if (typeof profile.created_at === "string") token.accountCreatedAt = profile.created_at;
        token.at = Date.now();
        token.provider = "github";
        await linkEmailAccounts(token, account.access_token);
      }
      if (account?.provider === "email-link" && user?.id && user.email) {
        token.sv = SESSION_VERSION;
        token.raterId = user.id;
        const linked = (user as { linked?: boolean }).linked === true;
        // Merged with a GitHub account: that account's login, as if signed in with GitHub.
        token.login = linked ? ((user as { login?: string | null }).login ?? user.email) : user.email;
        token.accountCreatedAt = (user as { createdAt?: string }).createdAt;
        token.at = Date.now();
        token.provider = linked ? "github" : "email";
      }
      // A sign-in just happened (account is only there then): an account's first one is a signup (lib/events/signup.mjs).
      if (account && typeof token.raterId === "string") await countSignup(token.raterId, account.provider === "github" ? "github" : "email");
      // Returning null ends the session (the cookie is cleared): a session
      // from before the current version is signed out, once.
      if (!isCurrentSession(token)) return null;
      // A session from before the sign-in time was kept counts from its issue time.
      token.at ??= signedInAt(token) ?? Date.now();
      return (await stillValid(token)) ? token : null;
    },
    session({ session, token }) {
      session.raterId = token.raterId as string | undefined;
      session.login = token.login as string | undefined;
      session.accountCreatedAt = token.accountCreatedAt as string | undefined;
      session.provider = (token.provider as "github" | "email" | undefined) ?? (String(token.raterId ?? "").startsWith("em:") ? "email" : "github");
      const admin = (process.env.ADMIN_GITHUB_ID ?? "").trim();
      session.isAdmin = /^\d{1,12}$/.test(admin) && token.raterId === `gh:${admin}`;
      return session;
    },
  },
};

// Auth.js takes the site's address (its callback URL is
// <address>/api/auth/callback/github) from AUTH_URL; the site has one address
// setting, SITE_URL (lib/site.ts, wrangler.jsonc), so it is copied over before
// each use. The function form runs per request, after the Worker has filled
// process.env. Without SITE_URL (`next dev`) Auth.js uses the request's host.
export const { handlers, auth, signIn, signOut } = NextAuth(() => {
  if (process.env.SITE_URL) process.env.AUTH_URL = process.env.SITE_URL;
  return config;
});
