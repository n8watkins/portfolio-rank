import { NextResponse } from "next/server";
import { adminErrorStatus, requireAdminPost } from "@/lib/admin";
import { db, ensureSchema } from "@/lib/db";
import { cleanText } from "@/lib/presence/profile/rules.mjs";
import { REASON_MAX, allowAgain, listPublicPages, takeDown } from "@/lib/presence/profile/takedown.mjs";

// Taking a public profile page (/u/<login>) down and allowing it again, from
// /admin/presence, for the admin only. Every decision is kept with who made
// it and when (lib/presence/profile/takedown.mjs).
//   POST /api/admin/presence-takedowns
//        { action: "take_down", raterId, reason } | { action: "allow", raterId }
//        200 { pages }, 400 bad_request | no_reason, 404 unknown_profile
export const dynamic = "force-dynamic";
const PRIVATE = { "cache-control": "private, no-store" };
const answer = (body: Record<string, unknown>, status = 200) => NextResponse.json(body, { status, headers: PRIVATE });

export async function POST(req: Request) {
  const who = await requireAdminPost(req);
  if ("error" in who) return answer({ error: who.error }, adminErrorStatus(who.error));
  const body = (await req.json().catch(() => null)) as { action?: unknown; raterId?: unknown; reason?: unknown } | null;
  const raterId = body?.raterId;
  if (typeof raterId !== "string" || !/^gh:\d{1,12}$/.test(raterId) || (body?.action !== "take_down" && body?.action !== "allow")) return answer({ error: "bad_request" }, 400);
  const reason = typeof body.reason === "string" ? cleanText(body.reason, REASON_MAX) : "";
  if (body.action === "take_down" && !reason) return answer({ error: "no_reason" }, 400);
  await ensureSchema();
  const actor = `admin:${who.login}`;
  if (body.action === "allow") await allowAgain(db(), { raterId, actor });
  else if (!(await takeDown(db(), { raterId, reason, actor }))) return answer({ error: "unknown_profile" }, 404);
  return answer({ pages: await listPublicPages(db()) });
}
