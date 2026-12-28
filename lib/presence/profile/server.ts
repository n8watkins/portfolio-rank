import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { requireAdmin } from "@/lib/admin";
import { db, ensureSchema } from "@/lib/db";
import { listClaims } from "@/lib/games/claims.mjs";
import { profilePath } from "@/lib/profile";
import { loadNextProfile } from "@/lib/profile-next/load";
import { accountTooNew } from "@/lib/rater";
import { publicScores } from "../audit/jobs.mjs";
import { publicScoreView } from "../audit/view.mjs";
import { presenceProfileEnabled } from "./flag";
import { hasInvite, isInvited, presenceOpen } from "./invites.mjs";
import { HANDLE, handleOf } from "./rules.mjs";
import { ensureProfile, filesOf, getProfile, isGithubAccount, ownerView, profileByHandle, publicView } from "./store.mjs";

// What the presence pages and API routes share: who is asking, their
// profile, and the PortfolioRank rank of a site they have proved is theirs.

export const PRIVATE = { "cache-control": "private, no-store" };

export type PresenceLink = { kind: string; url: string };
export type PresenceDocument = { id: string; format: string; name: string; bytes: number; textChars: number | null; kept: string[] | null; createdAt: string; url: string };
export type PresenceView = {
  login: string;
  handle: string;
  displayName: string;
  headline: string;
  photo: { source: "github" | "upload"; url: string; github: string; upload: { id: string; url: string } | null };
  links: PresenceLink[];
  visibility: "private" | "public";
  publicScore: boolean;
  publicSurfaces: boolean;
  linkedinGoal: string | null;
  targetRoles: string[];
  /** The reason the admin took the public page down, or null while it is not down. */
  takenDown: string | null;
  linkedin: PresenceDocument | null;
  resume: PresenceDocument | null;
};
export type PublicPresenceView = Pick<PresenceView, "login" | "handle" | "displayName" | "headline" | "links"> & { photo: { source: "github" | "upload"; url: string } };
/** The audit numbers a public profile shows, each present only when its owner ticked it. */
export type PublicPresenceScores = NonNullable<ReturnType<typeof publicScoreView>>;

/** A site's place on PortfolioRank, as its own profile page shows it. */
export type SiteRank = {
  url: string;
  host: string;
  href: string;
  /** The code score (points out of `max`), or null when nothing was measured or the grade is hidden. */
  score: { points: string; max: number; estimate: boolean } | null;
  /** The stored tier and the band its place falls in among `of` ranked sites. */
  tier: { letter: string; band: string | null; of: number | null } | null;
  /** With tiers shown: its place as a top percentage. */
  topPct: number | null;
};

export type PresenceAccount = {
  raterId: string;
  login: string;
  /** A GitHub account younger than MIN_GITHUB_ACCOUNT_AGE_DAYS that nobody invited: it may not start an audit. */
  tooNew?: boolean;
};
/** Why a visitor has no presence profile to use. */
export type NoPresence = "signed_out" | "not_github" | "not_invited";

export const notFound = () => NextResponse.json({ error: "not_found" }, { status: 404, headers: PRIVATE });
export const refuse = (status: number, error: string, extra: Record<string, unknown> = {}) => NextResponse.json({ error, ...extra }, { status, headers: PRIVATE });

/**
 * The signed-in GitHub account, invited or not, or why there is none:
 * "signed_out", or "not_github" for an email account (a presence profile
 * hangs off a GitHub login). For what a person may always do with what is
 * already theirs, also once an invitation is taken back: open it, download it
 * and remove it. Making anything new asks presenceAccount().
 */
export async function ownerAccount(): Promise<PresenceAccount | Exclude<NoPresence, "not_invited">> {
  const session = await auth();
  if (!session?.raterId) return "signed_out";
  const login = String(session.login ?? "");
  if (!isGithubAccount(session.raterId) || !HANDLE.test(handleOf(login))) return "not_github";
  return { raterId: session.raterId, login };
}

/**
 * The account that may use the profile and its audit, or why this visitor
 * may not: as ownerAccount(), or "not_invited" while the profile is by
 * invitation (./invites.mjs) and this account is not on the list. The admin
 * always gets in.
 */
export async function presenceAccount(): Promise<PresenceAccount | NoPresence> {
  const account = await ownerAccount();
  if (typeof account === "string") return account;
  if (!("error" in (await requireAdmin()))) return account;
  await ensureSchema();
  if (await isInvited(db(), account)) return account;
  if (!presenceOpen()) return "not_invited";
  return { ...account, tooNew: accountTooNew({ type: "human", accountCreatedAt: (await auth())?.accountCreatedAt }) };
}

/**
 * Whether presenceAccount() would let this visitor in, without using up an
 * invite: for showing a link, never for giving access.
 */
export async function mayUseProfile(): Promise<boolean> {
  const session = await auth();
  const login = String(session?.login ?? "");
  if (!session?.raterId || !isGithubAccount(session.raterId) || !HANDLE.test(handleOf(login))) return false;
  if (presenceOpen() || session.isAdmin) return true;
  await ensureSchema();
  return hasInvite(db(), { raterId: session.raterId, login });
}

/** Whether the signed-in GitHub account has a profile already, for the door of /me to point it to its files in settings. One read, and makes nothing. */
export async function hasOwnProfile(): Promise<boolean> {
  const account = await ownerAccount();
  if (typeof account === "string") return false;
  await ensureSchema();
  return Boolean(await getProfile(db(), account.raterId));
}

/** The API's answer to a visitor presenceAccount() turned away. */
export const refuseVisitor = (why: NoPresence) => (why === "signed_out" ? refuse(401, "signin_required") : refuse(403, why === "not_github" ? "github_only" : "not_invited"));

/** The viewer's rater id when signed in (any kind of account), else null. */
export async function viewerId(): Promise<string | null> {
  return (await auth())?.raterId ?? null;
}

/** The account's profile (made on first use) as its own page shows it. */
export async function loadOwnPresence(account: PresenceAccount): Promise<PresenceView> {
  await ensureSchema();
  const profile = await ensureProfile(db(), account);
  return ownerView(profile, await filesOf(db(), account.raterId)) as PresenceView;
}

/**
 * The public profile at /u/<handle> and the account it belongs to, or null
 * (the switch off, no such profile, a private one, or one taken down). `scores` is what the
 * owner chose to show of their latest audit (audit/view.mjs publicScoreView):
 * null unless they ticked "show my presence score" or "show a score per
 * surface", and never more than those numbers.
 */
export async function loadPublicPresence(handle: string): Promise<{ view: PublicPresenceView; raterId: string; scores: PublicPresenceScores | null } | null> {
  if (!presenceProfileEnabled()) return null;
  await ensureSchema();
  const profile = await profileByHandle(db(), handle);
  if (!profile || profile.visibility !== "public") return null;
  const view = publicView(profile, await filesOf(db(), profile.raterId)) as PublicPresenceView | null;
  if (!view) return null;
  const shows = profile.publicScore || profile.publicSurfaces;
  const scores = shows ? publicScoreView({ publicScore: profile.publicScore, publicSurfaces: profile.publicSurfaces }, await publicScores(db(), profile.raterId)) : null;
  return { view, raterId: profile.raterId, scores };
}

/**
 * The rank of the account's own site: the newest site it has a verified
 * claim on (lib/games/claims.mjs), read as that site's profile page reads it
 * (lib/profile-next/load.ts). `own` reads past a grade the owner hid, for
 * the owner's own page; the public page never does. Null when the account
 * has no verified site or the site has nothing to show.
 */
export async function loadSiteRank(raterId: string, { own }: { own: boolean }): Promise<SiteRank | null> {
  try {
    const claims = await listClaims(db(), raterId);
    const claim = claims.find((c: { status: string } | null) => c?.status === "verified");
    if (!claim) return null;
    const url = String(claim.url);
    const site = await loadNextProfile(url, own);
    if (!site || (!site.code && !site.tier.letter)) return null;
    let host = url;
    try {
      host = new URL(url).hostname.replace(/^www\./, "");
    } catch {}
    return {
      url,
      host,
      href: profilePath(url),
      score: site.code ? { points: site.code.points, max: site.code.max, estimate: Boolean(site.code.estimate) } : null,
      tier: site.code?.tier ? { letter: site.code.tier.letter, band: site.code.tier.band?.label ?? null, of: site.code.tier.of } : site.tier.letter ? { letter: site.tier.letter, band: null, of: site.tier.of } : null,
      topPct: site.tier.topPct,
    };
  } catch (e) {
    // The rank is an extra: a profile still renders when it cannot be read.
    console.error(JSON.stringify({ event: "presence_rank_failed", error: String((e as Error)?.message ?? e).slice(0, 200) }));
    return null;
  }
}
