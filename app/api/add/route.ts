import { randomUUID } from "crypto";
import { NextResponse } from "next/server";
import { db, ensureSchema } from "@/lib/db";
import { PRIVATE, fail, keyed } from "@/lib/grader/server";
import { exclusionFor, gate, remember, reserve } from "@/lib/tools/server";
import { exclusionMessage } from "@/lib/excluded-sites.mjs";
import { runAllChecks } from "@/lib/tools/run";
import { EXISTS_TIMEOUT_MS, siteExists } from "@/lib/tools/exists.mjs";
import { siteHop } from "@/lib/ownership/hop";
import { seenForAdd } from "@/lib/discovery/sites.mjs";
import { OWNER_REMOVED_MESSAGE, removalOf } from "@/lib/ownership/same-site.mjs";
import { rateLimit } from "@/lib/polls/store.mjs";
import { profilePath } from "@/lib/profile";
import { purgeProfile } from "@/lib/edge-purge";
import { contextOf, track } from "@/lib/events/server";
import { RUBRIC_VERSION } from "@/pipeline/rubric.mjs";

// "Add your portfolio" (/add): one address, every check at once, then the
// portfolio's profile (docs/TOOLS.md "Add your portfolio").
//
// POST /api/add { url, turnstileToken }
//   200 { url, listed, path, already?, checks? }
//       already "listed" (on the list) or "added" (added before, or joining
//       the list with its next daily update): nothing runs, path is its
//       profile. Otherwise path is the new profile. A site discovery had and
//       nobody added is checked and added like a new one; one left off the
//       list is only checked (docs/TOOLS.md "What happens to an added site").
//   400 bad_request | <address error> { message }
//   403 bad_origin | turnstile_failed
//   404 not_found (TOOLS_ENABLED is off)
//   409 owner_removed { message }: its verified owner removed the site, under
//       this spelling or another one of the same site (or asked to, the
//       removal still held, for a site that isn't listed: a listed one
//       answers "listed" until the removal applies); nothing runs or is saved
//   409 excluded { kind, message }: PortfolioRank took the site off its list
//       (data/excluded.json: down, gone, a duplicate, not a portfolio, an
//       owner's request; lib/excluded-sites.mjs), under any spelling; nothing
//       runs or is saved
//   422 unreachable | not_ok | not_html | empty | parked | redirects_away |
//       redirect_loop { message }: the site isn't really there (one GET,
//       lib/tools/exists.mjs); nothing is saved or added
//   429 rate_limited | add_limit | daily_limit { scope, resetAt }
//
// Adding is welcome (owner, 2026-11-13: free data), so the only cap of its
// own is against spam: ADDS_PER_DAY by account, or by address when signed
// out. This is the one way a visitor gets a report on a site (owner,
// 2026-12-13): code checks only, nothing calls an AI
// (tests/gemini-reach.test.mjs). The nightly capture measures the added site
// next, and it joins the face-offs once the owner OKs it (pipeline/added.mjs).
//
// Lighthouse runs while the visitor waits (about a minute): Workers can't
// finish it in the background after answering. Past the day's speed checks
// it is skipped, and the profile names only the checks that have a result.
//
// Measurement (lib/events): an address that gets this far records
// grade_started, then grade_completed when its checks come back or
// grade_failed with the reason (a cap, the site not really there, the
// checks unable to load it). Already listed or already added starts nothing.
export const dynamic = "force-dynamic";

const DAY = 24 * 60 * 60 * 1000;
/** Adds a day: per account when signed in, per address when not. */
const ADDS_PER_DAY = { account: 25, ip: 5 };

export async function POST(req: Request) {
  const g = await gate(req, "add");
  if (g instanceof Response) return g;
  await ensureSchema();

  // Removed by its verified owner, under any spelling of the site (lib/ownership/same-site.mjs):
  // refused before anything is checked or written. A removal still in its hold is the owner's
  // to cancel, so a listed site answers as listed until it applies (a stranger learns nothing).
  const removal = await removalOf(db(), [g.url]);
  const refuse = () => fail("owner_removed", 409, { message: OWNER_REMOVED_MESSAGE });
  if (removal === "removed") return refuse();

  // Already on PortfolioRank: say so, with its profile.
  if (g.listed) return NextResponse.json({ url: g.listed, listed: true, path: profilePath(g.listed), already: "listed" }, { headers: PRIVATE });
  if (removal === "held") return refuse();
  // Taken off the list by PortfolioRank (data/excluded.json): never added again, under any spelling.
  const ex = exclusionFor(g.url);
  if (ex) return fail("excluded", 409, { kind: ex.kind, message: exclusionMessage(ex) });
  const stands = await seenForAdd(db(), g.url);
  if (stands === "added" || stands === "joining") return NextResponse.json({ url: g.url, listed: false, path: profilePath(g.url), already: "added" }, { headers: PRIVATE });

  // One attempt, one key: its start and its end are each counted once.
  const attempt = randomUUID();
  const started = Date.now();
  const ctx = contextOf(req);
  const event = { actor: g.player, site: g.url, stage: "add", rubric: RUBRIC_VERSION };
  await track(ctx, { ...event, name: "grade_started", key: ["add", attempt] });
  const failed = (reason: string) => track(ctx, { ...event, name: "grade_failed", key: ["add", attempt], reason, durationMs: Date.now() - started });

  // Against spam: 25 adds a day per account, 5 per address signed out.
  const signedIn = /^(gh|em):/.test(g.player);
  const limit = signedIn
    ? await rateLimit(db(), `add:a:${keyed("visitor", g.player)}`, { limit: ADDS_PER_DAY.account, windowMs: DAY })
    : await rateLimit(db(), `add:ip:${keyed("ip", g.ip || "none")}`, { limit: ADDS_PER_DAY.ip, windowMs: DAY });
  if (!limit.ok) {
    await failed("add_limit");
    const message = signedIn ? `That's ${ADDS_PER_DAY.account} sites added today. Try again tomorrow.` : `That's ${ADDS_PER_DAY.ip} sites added today. Sign in to add more.`;
    return fail("add_limit", 429, { message }, { "retry-after": String(limit.retryAfterSec) });
  }

  // Really there: one GET, 200 with HTML that isn't a parked or for-sale page.
  const exists = await siteExists({ url: g.url, hop: siteHop(EXISTS_TIMEOUT_MS) });
  if (!exists.ok) {
    await failed(String(exists.reason));
    return fail(String(exists.reason), 422, { message: exists.message });
  }

  const refused = await reserve(g, "page");
  if (refused) {
    await failed("daily_limit");
    return refused;
  }
  let run: Awaited<ReturnType<typeof runAllChecks>>;
  try {
    run = await runAllChecks({ url: g.url, siteKey: g.siteKey }, g);
  } catch (e) {
    await failed("error");
    throw e;
  }
  if (!run.quick.ok && !run.share.ok) {
    await failed("unreachable");
    return NextResponse.json({ error: "unreachable", message: run.quick.message ?? "We couldn't load that page." }, { status: 422, headers: PRIVATE });
  }
  await remember(g, true);
  // Its profile is there at once, also for an address that answered "not found" just before (lib/edge-purge.ts).
  await purgeProfile(g.url);
  await track(ctx, { ...event, name: "grade_completed", key: ["add", attempt], durationMs: Date.now() - started });

  return NextResponse.json(
    {
      url: g.url,
      listed: false,
      path: profilePath(g.url),
      checks: { quick: run.quick.ok, share: run.share.ok, speed: run.speedSkipped ? "skipped" : Boolean(run.mobile?.ok || run.desktop?.ok) },
    },
    { headers: PRIVATE }
  );
}
