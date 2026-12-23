import { NextResponse } from "next/server";
import { validEmail } from "@/lib/email/gate.mjs";
import { readJsonBody } from "@/lib/grader/server";
import { sameOrigin } from "@/lib/polls/server";
import { auditEmailOpen, auditStatus, startAudit } from "@/lib/presence/audit/service";
import { presenceProfileEnabled } from "@/lib/presence/profile/flag";
import { PRIVATE, notFound, presenceAccount, refuse, refuseVisitor } from "@/lib/presence/profile/server";

// The signed-in account's presence audit (lib/presence/audit/service.ts).
// The audit runs outside any request; these only queue it and read its rows.
// GET  /api/presence/audit?after=<seq>
//      { running, result, changes, failed, history, limit }: the audit running now with the steps after
//      `after` (leave it out for all of them), the latest result, what changed since the one before, the
//      latest failure when it is newer than any result, the history of scores, and today's limit.
//      The page polls this while an audit runs.
//      `running` also has the address to email when it ends, for its owner alone.
// POST /api/presence/audit   { email? }: an address to tell once when this audit ends (./email changes it while it runs)
//      202 { id } and the audit is queued, 409 running { id } when one already is (one at a time),
//      429 daily_limit (this account's) or site_limit (everyone's, lib/presence/audit/budget.mjs), 400 nothing_to_audit (no site, no upload: only possible for a profile with nothing),
//      400 bad_email, 503 email_unavailable (that address can't be emailed now): nothing was started,
//      503 no_runner when it could not be started (nothing is counted against the day)
//   404 while PRESENCE_PROFILE_ENABLED is off, 401 signin_required, 403 github_only | not_invited | bad_origin, and for POST account_too_new
export const dynamic = "force-dynamic";

async function account() {
  const who = await presenceAccount();
  if (typeof who === "string") return { error: refuseVisitor(who) };
  return { who };
}

export async function GET(req: Request) {
  if (!presenceProfileEnabled()) return notFound();
  const { who, error } = await account();
  if (!who) return error;
  const raw = new URL(req.url).searchParams.get("after");
  const after = raw != null && /^\d{1,6}$/.test(raw) ? Number(raw) : -1;
  return NextResponse.json(await auditStatus(who, { after }), { headers: PRIVATE });
}

const MESSAGES = {
  nothing_to_audit: "There is nothing to audit yet. Add your site or upload your resume first.",
  daily_limit: "That is today's audits used. Fix a few things and audit again tomorrow.",
  site_limit: "Today's audits are all taken. Come back tomorrow: your profile is saved and ready.",
  no_runner: "The audit could not be started. Nothing was counted against today's limit: try again in a minute.",
  running: "An audit of your profile is already running.",
};

export async function POST(req: Request) {
  if (!presenceProfileEnabled()) return notFound();
  if (!sameOrigin(req)) return refuse(403, "bad_origin");
  const { who, error } = await account();
  if (!who) return error;
  if (who.tooNew) return refuse(403, "account_too_new", { message: "Your GitHub account is too new to run an audit. Your profile is saved: come back once the account is a month old." });
  const typed = (await readJsonBody(req))?.email;
  const notifyEmail = typed == null || typed === "" ? null : validEmail(typed);
  if (typed && !notifyEmail) return refuse(400, "bad_email", { message: "That doesn't look like an email address. Check it, or start without one." });
  if (notifyEmail && !(await auditEmailOpen(notifyEmail))) return refuse(503, "email_unavailable", { message: "We can't email that address right now. Start without it: the result will be on this page." });
  const out = await startAudit(who, { notifyEmail });
  if ("error" in out) {
    const status = { nothing_to_audit: 400, running: 409, daily_limit: 429, site_limit: 429, no_runner: 503 }[out.error];
    return refuse(status, out.error, { message: MESSAGES[out.error], ...(out.error === "running" ? { id: out.id } : {}) });
  }
  return NextResponse.json({ id: out.id }, { status: 202, headers: PRIVATE });
}
