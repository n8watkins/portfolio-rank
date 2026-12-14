import { NextResponse } from "next/server";
import { db, ensureSchema } from "@/lib/db";
import { rateLimit } from "@/lib/polls/store.mjs";
import { clientIp, currentVoter, sameOrigin } from "@/lib/polls/server";
import { networkOf } from "@/lib/grader/caps.mjs";
import { PRIVATE, readJsonBody } from "@/lib/grader/server";
import { adminRaterId } from "@/lib/session-revocation.mjs";
import { keyedHash } from "@/lib/events/core.mjs";
import { MAX_BODY, takeClientEvent } from "@/lib/events/intake.mjs";
import { contextOf } from "@/lib/events/server";

// The browser's measurement events (lib/events/client.ts track): the few the
// server never sees happen, such as a home page view served from the cache
// or a fix prompt copied. Everything else is recorded by the route that
// does the work.
//
// POST /api/events { name, id, session, stage?, source?, site?, durationMs? }
//   200 { ok: true, recorded }   recorded false: already counted (same id)
//   400 bad_request | bad_field | bad_name | bad_id | bad_session |
//       bad_stage | bad_source | bad_site | bad_duration
//   403 bad_origin
//   429 rate_limited (Retry-After)
//   503 unavailable
// The checks and limits are lib/events/intake.mjs's. Sets no cookie: the
// visitor is named only by an id the browser already has (the practice-vote
// cookie or the session), hashed, and the network only as a keyed hash in a
// rate-limit counter kept at most a day.
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "bad_origin" }, { status: 403, headers: PRIVATE });
  const body = await readJsonBody(req, MAX_BODY);
  await ensureSchema();
  const client = db();
  const voter = await currentVoter({ create: false });
  const ip = clientIp(req);
  const ctx = contextOf(req);
  const secret = process.env.AUTH_SECRET ?? "";
  const out = await takeClientEvent({
    db: client,
    body,
    ua: ctx.ua ?? "",
    mobileHint: ctx.mobileHint,
    actor: voter?.voter ?? null,
    internal: Boolean(voter && voter.voter === adminRaterId()),
    // No address (no cf-connecting-ip): one shared bucket, never no limit.
    network: keyedHash("network", networkOf(ip) || ip || "none", secret),
    rateLimit: (key: string, opts: { limit: number; windowMs: number; now: number }) => rateLimit(client, key, opts),
    secret,
  });
  return NextResponse.json(out.body, { status: out.status, headers: { ...PRIVATE, ...(out.headers ?? {}) } });
}
