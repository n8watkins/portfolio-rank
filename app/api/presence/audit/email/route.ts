import { NextResponse } from "next/server";
import { db, ensureSchema } from "@/lib/db";
import { validEmail } from "@/lib/email/gate.mjs";
import { readJsonBody } from "@/lib/grader/server";
import { sameOrigin } from "@/lib/polls/server";
import { rateLimit } from "@/lib/polls/store.mjs";
import { auditEmailOpen, setAuditEmail } from "@/lib/presence/audit/service";
import { presenceProfileEnabled } from "@/lib/presence/profile/flag";
import { PRIVATE, notFound, ownerAccount, presenceAccount, refuse, refuseVisitor } from "@/lib/presence/profile/server";

// The address to tell when the signed-in account's running audit ends
// (lib/presence/audit/ending.mjs): kept with that audit alone, erased when it is over.
// PUT    /api/presence/audit/email  { audit, email }   200 { email }
// DELETE /api/presence/audit/email  { audit }          200 { email: null }
//   400 bad_email, 409 not_running (that audit is over, or is not this account's),
//   429 slow_down, 503 email_unavailable (that address can't be emailed now)
//   404 while PRESENCE_PROFILE_ENABLED is off, 401 signin_required, 403 github_only | bad_origin,
//   and for PUT alone 403 not_invited
export const dynamic = "force-dynamic";

/** Changes of the address an account may make in an hour. */
const PER_HOUR = 10;

const over = () => refuse(409, "not_running", { message: "That audit is already over: the result is on this page." });

async function start(req: Request, account: typeof presenceAccount | typeof ownerAccount) {
  if (!presenceProfileEnabled()) return { error: notFound() };
  if (!sameOrigin(req)) return { error: refuse(403, "bad_origin") };
  const who = await account();
  if (typeof who === "string") return { error: refuseVisitor(who) };
  const body = await readJsonBody(req);
  return { who, audit: String(body?.audit ?? ""), typed: body?.email };
}

export async function PUT(req: Request) {
  const { who, audit, typed, error } = await start(req, presenceAccount);
  if (!who) return error;
  const email = validEmail(typed);
  if (!email) return refuse(400, "bad_email", { message: "Enter an email address like you@example.com." });
  await ensureSchema();
  if (!(await rateLimit(db(), `presence-audit-email:${who.raterId}`, { limit: PER_HOUR, windowMs: 3600_000 })).ok) {
    return refuse(429, "slow_down", { message: "That is a lot of changes. Try again in an hour." });
  }
  if (!(await auditEmailOpen(email))) return refuse(503, "email_unavailable", { message: "We can't email that address right now. The result will be on this page." });
  if (!(await setAuditEmail(who, audit, email))) return over();
  return NextResponse.json({ email }, { headers: PRIVATE });
}

/** Always allowed, however often, and also once an invitation is taken back: taking an address back must never be refused. */
export async function DELETE(req: Request) {
  const { who, audit, error } = await start(req, ownerAccount);
  if (!who) return error;
  if (!(await setAuditEmail(who, audit, null))) return over();
  return NextResponse.json({ email: null }, { headers: PRIVATE });
}
