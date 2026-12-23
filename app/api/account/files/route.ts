import { NextResponse } from "next/server";
import { accountFiles } from "@/lib/account.mjs";
import { db, ensureSchema } from "@/lib/db";
import { presenceProfileEnabled } from "@/lib/presence/profile/flag";
import { PRIVATE, viewerId } from "@/lib/presence/profile/server";

// The files of the signed-in account that its data download (GET /api/account,
// JSON) cannot hold, for /settings to link to. Invited or not: they are the
// person's own.
// GET /api/account/files -> { profile, publicPage, files: [{ label, name, url }], audits: [{ startedAt, pictures: [{ label, name, url }], pages: [{ label, name, url }] }] }
//   profile   whether the account has a presence profile
//   publicPage  the path of its public page (/u/<handle>), or null while it is private
//   files     its uploads, served (and removed, with DELETE) by /api/presence/files/<id>
//   audits    its audits' screenshots and page copies, served by /api/presence/audit/shots
//   Nothing in it signed out or while the profile is switched off, when those routes answer 404.
export const dynamic = "force-dynamic";

const NONE = { profile: false, publicPage: null, files: [], audits: [] };

export async function GET() {
  const id = presenceProfileEnabled() ? await viewerId() : null;
  if (!id) return NextResponse.json(NONE, { headers: PRIVATE });
  await ensureSchema();
  return NextResponse.json(await accountFiles(db(), id), { headers: PRIVATE });
}
