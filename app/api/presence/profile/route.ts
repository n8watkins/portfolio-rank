import { NextResponse } from "next/server";
import { db, ensureSchema } from "@/lib/db";
import { sameOrigin } from "@/lib/polls/server";
import { presenceProfileEnabled } from "@/lib/presence/profile/flag";
import { cleanPatch } from "@/lib/presence/profile/rules.mjs";
import { PRIVATE, type PresenceView, loadOwnPresence, notFound, presenceAccount, refuse } from "@/lib/presence/profile/server";
import { filesOf, ownerView, updateProfile } from "@/lib/presence/profile/store.mjs";

// The signed-in GitHub account's own presence profile (lib/presence/profile).
// GET   /api/presence/profile          { profile }, made on first use
// PATCH /api/presence/profile { displayName?, headline?, links?: string[], visibility?, photoSource?,
//                               publicScore?, publicSurfaces?, linkedinGoal?, targetRoles?: string[] }
//       { profile } with the change applied; only the fields sent change
//   404 while PRESENCE_PROFILE_ENABLED is off, 401 signin_required, 403 github_only | bad_origin,
//   400 with the rule that refused it (lib/presence/profile/rules.mjs cleanPatch)
export const dynamic = "force-dynamic";

async function account() {
  const who = await presenceAccount();
  if (who === "signed_out") return { error: refuse(401, "signin_required") };
  if (who === "not_github") return { error: refuse(403, "github_only") };
  return { who };
}

export async function GET() {
  if (!presenceProfileEnabled()) return notFound();
  const { who, error } = await account();
  if (!who) return error;
  return NextResponse.json({ profile: await loadOwnPresence(who) }, { headers: PRIVATE });
}

export async function PATCH(req: Request) {
  if (!presenceProfileEnabled()) return notFound();
  if (!sameOrigin(req)) return refuse(403, "bad_origin");
  const { who, error } = await account();
  if (!who) return error;
  const current = await loadOwnPresence(who);
  const body = await req.json().catch(() => null);
  const checked = cleanPatch(body, { login: who.login, hasUpload: Boolean(current.photo.upload) });
  if ("error" in checked) return refuse(400, String(checked.error), "index" in checked ? { index: checked.index } : {});
  await ensureSchema();
  const profile = await updateProfile(db(), who.raterId, checked.patch);
  return NextResponse.json({ profile: ownerView(profile, await filesOf(db(), who.raterId)) as PresenceView }, { headers: PRIVATE });
}
