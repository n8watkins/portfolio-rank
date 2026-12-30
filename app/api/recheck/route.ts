import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { markForced } from "@/lib/freshness.mjs";
import { db, ensureSchema } from "@/lib/db";
import { PRIVATE, fail, keyed, readJsonBody, sameOrigin } from "@/lib/grader/server";
import { controlProof } from "@/lib/games/claims.mjs";
import { siteKeyOf } from "@/lib/grader/url.mjs";
import { networkOf } from "@/lib/grader/caps.mjs";
import { clientIp } from "@/lib/polls/server";
import { codeClaimsEnabled } from "@/lib/claims/flag.mjs";
import { reservePage, runAllChecks } from "@/lib/tools/run";
import { purgeProfile } from "@/lib/edge-purge";
import { quickKey } from "@/lib/tools/keys";
import { contextOf, track } from "@/lib/events/server";
import { RUBRIC_VERSION } from "@/pipeline/rubric.mjs";

// "Re-check my site" on a portfolio's profile (with claims by code on, lib/claims/flag.mjs): the verified owner (signed in,
// proven by POST /api/owner/verify, lib/games/claims.mjs) runs every check again, at most once an hour
// per portfolio, within the tools' daily caps (lib/tools/caps.mjs). The
// results replace the saved ones, so the profile's fix list updates. The
// owner's own Lighthouse run is a single run: it is shown at once and never
// replaces a stored average of two or three runs (lib/psi-store.mjs). So the re-check
// also asks for a re-measure (lib/freshness.mjs markForced, as the admin's
// Re-measure does): the next daily prewarm measures the site first, with two
// runs a device, and the speed numbers update within a day.
//
// GET  /api/recheck?url=<listed address>  { owner, nextAt }
// Measurement (lib/events): each re-check records portfolio_rechecked, and
// fix_verified once for every code check that failed in the saved results
// before it (the ones the profile's fix list is built from) and passes now.
// A site with no saved results before has nothing to compare, so no
// fix_verified.
//
// POST /api/recheck { url }  200 { ok, nextAt } | 403 not_owner | 429 too_soon { nextAt } | daily_limit
export const dynamic = "force-dynamic";

const HOUR = 60 * 60 * 1000;
const lastKey = (url: string) => `recheck:${siteKeyOf(url)}`;

async function ownerOf(url: string): Promise<string | null> {
  const session = await auth();
  const owner = session?.raterId;
  // Only an owner proven with code they deployed (the verification file or
  // meta tag) or by GitHub Pages: a link from the page to a GitHub profile
  // isn't enough (lib/ownership/verify.mjs, lib/games/claims.mjs controlProof).
  if (!owner || !(await controlProof(db(), { url, owner }))) return null;
  return owner;
}

async function nextAt(url: string): Promise<string | null> {
  const r = (await db().execute({ sql: "SELECT at FROM cache WHERE k = ?", args: [lastKey(url)] })).rows[0];
  const at = r ? Number(r.at) + HOUR : 0;
  return at > Date.now() ? new Date(at).toISOString() : null;
}

/** The code checks in the site's saved results (lib/tools/run.ts saves them; the profile's fix list reads them), or null. */
async function savedChecks(siteKey: string): Promise<Record<string, boolean | null> | null> {
  const row = (await db().execute({ sql: "SELECT v FROM cache WHERE k = ?", args: [quickKey(siteKey)] })).rows[0];
  if (!row) return null;
  try {
    const v = JSON.parse(String(row.v)) as { ok?: boolean; checks?: Record<string, boolean | null> | null };
    return v.ok && v.checks ? v.checks : null;
  } catch {
    return null;
  }
}

export async function GET(req: Request) {
  if (!codeClaimsEnabled()) return fail("not_found", 404);
  const url = new URL(req.url).searchParams.get("url") ?? "";
  await ensureSchema();
  const owner = url ? await ownerOf(url) : null;
  return NextResponse.json({ owner: Boolean(owner), nextAt: owner ? await nextAt(url) : null }, { headers: PRIVATE });
}

export async function POST(req: Request) {
  if (!codeClaimsEnabled()) return fail("not_found", 404);
  if (!sameOrigin(req)) return fail("bad_origin", 403);
  const body = await readJsonBody(req);
  const url = typeof body?.url === "string" ? body.url : "";
  if (!url) return fail("bad_request", 400);
  await ensureSchema();
  const owner = await ownerOf(url);
  if (!owner) return fail("not_owner", 403, { message: "Only the portfolio's verified owner can re-check it." });
  // One re-check an hour per portfolio: the lease row is taken only when it is older than an hour.
  const now = Date.now();
  const took = await db().execute({
    sql: `INSERT INTO cache (k, v, at) VALUES (?, '', ?) ON CONFLICT(k) DO UPDATE SET at = excluded.at WHERE cache.at <= ?`,
    args: [lastKey(url), now, now - HOUR],
  });
  if (took.rowsAffected === 0) return fail("too_soon", 429, { nextAt: await nextAt(url), message: "You can re-check once an hour." });
  const net = networkOf(clientIp(req));
  const who = { visitor: keyed("visitor", owner), network: net ? keyed("network", net) : "", network48: "" };
  const page = await reservePage(who);
  if (!page.ok) return fail("daily_limit", 429, { scope: page.scope, resetAt: page.resetAt, message: "Today's checks are used up. They reset at midnight Pacific time." });
  const siteKey = siteKeyOf(url);
  const before = await savedChecks(siteKey);
  const run = await runAllChecks({ url, siteKey }, who);
  // Keyed by the re-check's own lease time: one re-check, one event each.
  const ctx = contextOf(req);
  const event = { actor: owner, site: url, rubric: RUBRIC_VERSION };
  await track(ctx, { ...event, name: "portfolio_rechecked", key: ["recheck", siteKey, now], durationMs: Date.now() - now });
  const after = run.quick.ok ? run.quick.checks ?? null : null;
  if (before && after) {
    for (const [check, passed] of Object.entries(after)) {
      if (passed === true && before[check] === false) await track(ctx, { ...event, name: "fix_verified", key: ["recheck", siteKey, now, check], reason: check });
    }
  }
  // Lighthouse (and the other checks that follow the same rule) is due again for the next daily run, first in its queue.
  await markForced(db(), url);
  // Its profile shows the new results at once (lib/edge-purge.ts).
  await purgeProfile(url);
  return NextResponse.json({ ok: true, nextAt: new Date(now + HOUR).toISOString(), message: "Re-checked. Speed numbers and screenshots update within a day." }, { headers: PRIVATE });
}
