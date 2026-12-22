import { NextResponse } from "next/server";
import { adminErrorStatus, requireAdminPost } from "@/lib/admin";
import { db, ensureSchema } from "@/lib/db";
import { addInvite, listInvites, removeInvite } from "@/lib/presence/profile/invites.mjs";

// The presence profile's invite list (/admin/presence), for the admin only.
//   POST /api/admin/presence-invites { action: "add" | "remove", login }
//        200 { invites }, 400 bad_login | bad_request
export const dynamic = "force-dynamic";
const PRIVATE = { "cache-control": "private, no-store" };

export async function POST(req: Request) {
  const who = await requireAdminPost(req);
  if ("error" in who) return NextResponse.json({ error: who.error }, { status: adminErrorStatus(who.error), headers: PRIVATE });
  const body = (await req.json().catch(() => null)) as { action?: unknown; login?: unknown } | null;
  if (typeof body?.login !== "string" || (body.action !== "add" && body.action !== "remove")) return NextResponse.json({ error: "bad_request" }, { status: 400, headers: PRIVATE });
  await ensureSchema();
  if (body.action === "remove") await removeInvite(db(), body.login);
  else if (!(await addInvite(db(), body.login))) return NextResponse.json({ error: "bad_login" }, { status: 400, headers: PRIVATE });
  return NextResponse.json({ invites: await listInvites(db()) }, { headers: PRIVATE });
}
