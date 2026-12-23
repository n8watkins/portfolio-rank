import { NextResponse } from "next/server";
import { presenceProfileEnabled } from "@/lib/presence/profile/flag";
import { mayUseProfile, notFound } from "@/lib/presence/profile/server";

// GET /api/presence/access  { access: boolean }: whether the signed-in account
// would get into the presence profile, for the account menu's link
// (lib/presence/profile/useProfileAccess.ts). It only looks: it makes no
// profile and uses no invite. The browser may keep the answer for 10 minutes,
// so moving around the site does not ask again; /me checks for itself.
//   404 while PRESENCE_PROFILE_ENABLED is off
export const dynamic = "force-dynamic";

export async function GET() {
  if (!presenceProfileEnabled()) return notFound();
  return NextResponse.json({ access: await mayUseProfile() }, { headers: { "cache-control": "private, max-age=600" } });
}
