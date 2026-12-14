import { randomBytes } from "crypto";
import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { db, ensureSchema } from "@/lib/db";
import { sameOrigin } from "@/lib/polls/server";
import { MAX_VERIFIED, controlProof, getClaim, openClaim, otherControlOwner, ownerState, pagesAccount, setClaimStatus, verifiedCount } from "@/lib/games/claims.mjs";
import { PRIVATE, fail, overLimit, rateLimited } from "@/lib/games/server";
import { VERIFY_TIMEOUT_MS, VERIFY_TRIES_PER_HOUR, checkProof, verificationFileUrl, verificationPath, verificationTag } from "@/lib/ownership/verify.mjs";
import { siteHop } from "@/lib/ownership/hop";
import { loadClaimableProfile } from "@/lib/profile-next/public";
import { codeClaimsEnabled } from "@/lib/claims/flag.mjs";
import { accountTooNew, guardConfig } from "@/lib/rater";
import { contextOf } from "@/lib/events/server";

// Prove you own a portfolio with code you deploy (lib/ownership/verify.mjs),
// while claims on the profile (CLAIMS_ENABLED) or "Add your portfolio"
// (TOOLS_ENABLED) are on (lib/claims/flag.mjs; 404 otherwise). Only for a
// listed portfolio (also one that is not working: its owner's tools still
// find it) or, with TOOLS_ENABLED on, one added through /add
// (lib/profile-next/public.ts loadClaimableProfile); any other address,
// a discovered site that is not listed included, is unknown_portfolio.
// Signed in with GitHub.
// Every 200 also carries rules: { minAccountAgeDays, maxVerified }, the
// review rule below, for the panel's words (components/profile-next/ClaimPanel.tsx).
//
// GET  /api/owner/verify?url=<address>
//   This account's claim on the site, without opening one (the profile asks
//   on every visit, so looking never starts a claim):
//   200 { claim: <as below> | null, others }  others: another account has
//       proven the site is theirs (never which one)
//
// POST /api/owner/verify { url, method }
//   method "start"  opens the claim and returns its token and both ways to
//                   use it; a GitHub Pages site of the signed-in account
//                   (<login>.github.io) is verified at once, with no fetch
//   method "file"   checks /portfoliorank-<token>.txt at the site root
//   method "meta"   checks <meta name="portfoliorank-verification"
//                   content="<token>"> on the home page
//   "file" and "meta" make one fetch (5 s, at most 3 redirects on the same
//   site), at most 5 tries an hour per account.
//   200 { claim, others, reason? } with claim.verified true once proven;
//       reason (not proven) "not_found" | "off_site" | "too_many_redirects" |
//       "unreachable" | "timeout"
//   400 bad_request | unknown_portfolio, 401 signin_required,
//   403 bad_origin, 404 not_found (both switches off), 429 rate_limited
//
// claim.status: "pending" (not proven yet), "verified", "review" (proven,
// but a person checks it first: the GitHub account is younger than
// MIN_GITHUB_ACCOUNT_AGE_DAYS, or it already verified MAX_VERIFIED sites on
// its own, the same rule as /api/owner/claims; claim.review says which:
// "new_account", "limit", or "manual" for a review asked for on /claim) or
// "rejected" (a review found no proof; proving it with the code still
// verifies it).
// A verified owner can then re-check the site, hide its grade and remove it
// (/api/recheck, /api/owner/actions).
export const dynamic = "force-dynamic";
const HOUR = 60 * 60 * 1000;

type Claim = { id: number; url: string; owner: string; status: string; method: string | null; token: string; note: string | null };

/** Why a claim waits for a person (the hold's note, written below): a new account, the limit, or a review asked for by hand. */
const reviewWhy = (c: Claim) => (c.status !== "review" ? null : /younger than/.test(c.note ?? "") ? "new_account" : /automatic limit/.test(c.note ?? "") ? "limit" : "manual");

async function shape(c: Claim) {
  const verified = c.status === "verified" && (await controlProof(db(), { url: c.url, owner: c.owner }));
  // A claim verified only by a link from the page (the older flow) still needs the code here.
  const status = verified ? "verified" : c.status === "review" || c.status === "rejected" ? c.status : "pending";
  return {
    url: c.url,
    status,
    verified,
    method: verified ? c.method : null,
    review: reviewWhy(c),
    token: c.token,
    file: { path: verificationPath(c.token), url: verificationFileUrl(c.url, c.token), content: c.token },
    meta: { tag: verificationTag(c.token) },
    state: await ownerState(db(), c.url),
  };
}

/** The review rule's numbers, for the panel's words: 0 days when the account age rule is off. */
const rules = () => ({ minAccountAgeDays: guardConfig().minAccountAgeDays ?? 0, maxVerified: MAX_VERIFIED });

async function signedIn() {
  const s = await auth();
  return s?.raterId?.startsWith("gh:") && s.login ? { id: s.raterId, login: s.login, tooNew: accountTooNew({ type: "human", accountCreatedAt: s.accountCreatedAt }) } : null;
}

export async function GET(req: Request) {
  if (!codeClaimsEnabled()) return fail("not_found", 404);
  const me = await signedIn();
  if (!me) return fail("signin_required", 401);
  const asked = (new URL(req.url).searchParams.get("url") ?? "").slice(0, 500);
  if (!asked) return fail("bad_request", 400);
  await ensureSchema();
  const profile = await loadClaimableProfile(asked);
  if (!profile) return fail("unknown_portfolio", 400);
  const claim = (await getClaim(db(), { url: profile.url, owner: me.id })) as Claim | undefined;
  return NextResponse.json({ claim: claim ? await shape(claim) : null, others: await otherControlOwner(db(), { url: profile.url, owner: me.id }), rules: rules() }, { headers: PRIVATE });
}

export async function POST(req: Request) {
  if (!codeClaimsEnabled()) return fail("not_found", 404);
  if (!sameOrigin(req)) return fail("bad_origin", 403);
  const me = await signedIn();
  if (!me) return fail("signin_required", 401);
  let body: { url?: unknown; method?: unknown };
  try {
    body = await req.json();
  } catch {
    return fail("bad_request", 400);
  }
  const asked = typeof body?.url === "string" ? body.url.slice(0, 500) : "";
  const method = String(body?.method ?? "start");
  if (!asked || !["start", "file", "meta"].includes(method)) return fail("bad_request", 400);
  await ensureSchema();
  const profile = await loadClaimableProfile(asked);
  if (!profile) return fail("unknown_portfolio", 400);
  const url = profile.url;
  const owner = me.id;
  const now = new Date();
  const answer = async (c: Claim, extra: Record<string, unknown> = {}) =>
    NextResponse.json({ claim: await shape(c), others: await otherControlOwner(db(), { url, owner }), rules: rules(), ...extra }, { headers: PRIVATE });
  let claim = (await openClaim(db(), { url, owner, login: me.login, token: randomBytes(16).toString("base64url"), now })) as Claim;
  if (claim.status === "verified" && (await controlProof(db(), { url, owner }))) return answer(claim);

  // The proof holds. From a GitHub account younger than MIN_GITHUB_ACCOUNT_AGE_DAYS,
  // or past the automatic limit, a person confirms it first (the rule /api/owner/claims keeps too).
  const proven = async (proof: string) => {
    const atLimit = (await verifiedCount(db(), owner)) >= MAX_VERIFIED;
    const hold = me.tooNew ? `proof ${proof}; the GitHub account is younger than ${guardConfig().minAccountAgeDays} days` : atLimit ? `proof ${proof}; over the automatic limit of ${MAX_VERIFIED}` : null;
    // Already waiting for that review: proving it again changes nothing.
    if (hold && claim.status === "review") return claim;
    return (await setClaimStatus(db(), { claim, status: hold ? "review" : "verified", method: proof, note: hold, actor: owner, now, event: contextOf(req) })) as Claim;
  };

  if (method === "start") {
    // GitHub says who owns a github.io site: no fetch needed.
    if (pagesAccount(url) === me.login.toLowerCase()) claim = await proven("github_pages");
    return answer(claim);
  }

  const over = await overLimit([{ key: `verify:${owner}`, limit: VERIFY_TRIES_PER_HOUR, windowMs: HOUR }]);
  if (over) return rateLimited(over);
  const result = await checkProof({ url, token: claim.token, method: method as "file" | "meta", hop: siteHop(VERIFY_TIMEOUT_MS) });
  if (!result.ok) return answer(claim, { reason: result.reason });
  claim = await proven(method);
  return answer(claim);
}
