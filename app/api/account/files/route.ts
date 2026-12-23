import { NextResponse } from "next/server";
import { accountFiles } from "@/lib/account.mjs";
import { db, ensureSchema } from "@/lib/db";
import { presenceProfileEnabled } from "@/lib/presence/profile/flag";
import { PRIVATE, presenceAccount, viewerId } from "@/lib/presence/profile/server";

// The files of the signed-in account that its data download (GET /api/account,
// JSON) cannot hold, for /settings to link to.
// GET /api/account/files -> { profile, files: [{ label, name, url }], audits: [{ startedAt, pictures: [{ label, name, url }] }] }
//   profile   whether the account has a presence profile
//   files     its uploads, served by /api/presence/files/<id>
//   audits    its audits' screenshots, served by /api/presence/audit/shots, which opens them only to an account that may use audits
//   Nothing in it signed out or while the profile is switched off, when those routes answer 404.
export const dynamic = "force-dynamic";

const NONE = { profile: false, files: [], audits: [] };

export async function GET() {
  const id = presenceProfileEnabled() ? await viewerId() : null;
  if (!id) return NextResponse.json(NONE, { headers: PRIVATE });
  await ensureSchema();
  const all = await accountFiles(db(), id);
  const mayOpenAudits = typeof (await presenceAccount()) !== "string";
  return NextResponse.json({ ...all, audits: mayOpenAudits ? all.audits : [] }, { headers: PRIVATE });
}
