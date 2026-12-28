import { NextResponse } from "next/server";
import { db, ensureSchema } from "@/lib/db";
import { sameOrigin } from "@/lib/polls/server";
import { presenceProfileEnabled } from "@/lib/presence/profile/flag";
import { cleanPatch } from "@/lib/presence/profile/rules.mjs";
import { PRIVATE, type PresenceView, loadOwnPresence, notFound, ownerAccount, presenceAccount, refuse, refuseVisitor } from "@/lib/presence/profile/server";
import { filesOf, getProfile, ownerView, updateProfile } from "@/lib/presence/profile/store.mjs";

// The signed-in GitHub account's own presence profile (lib/presence/profile).
// GET   /api/presence/profile          { profile }, made on first use
// PATCH /api/presence/profile { displayName?, headline?, links?: string[], visibility?, photoSource?,
//                               publicScore?, publicSurfaces?, linkedinGoal?, targetRoles?: string[] }
//       { profile } with the change applied; only the fields sent change.
//       An account whose invitation was taken back may still send { visibility: "private" }, alone.
//   404 while PRESENCE_PROFILE_ENABLED is off, 401 signin_required, 403 github_only | bad_origin,
//   403 taken_down when the change would make public a page the admin took down,
//   400 with the rule that refused it (lib/presence/profile/rules.mjs cleanPatch)
export const dynamic = "force-dynamic";

/** Whether a change is { visibility: "private" } and nothing else. */
const onlyMakesPrivate = (body: unknown) => body !== null && typeof body === "object" && Object.keys(body).length === 1 && (body as { visibility?: unknown }).visibility === "private";

/** Takes down the public page of an account whose invitation was taken back: the one change it can still make. */
async function makePrivate() {
  const owner = await ownerAccount();
  if (typeof owner === "string") return refuseVisitor(owner);
  await ensureSchema();
  if (!(await getProfile(db(), owner.raterId))) return refuseVisitor("not_invited");
  const profile = await updateProfile(db(), owner.raterId, { visibility: "private" });
  return NextResponse.json({ profile: ownerView(profile, await filesOf(db(), owner.raterId)) as PresenceView }, { headers: PRIVATE });
}

export async function GET() {
  if (!presenceProfileEnabled()) return notFound();
  const who = await presenceAccount();
  if (typeof who === "string") return refuseVisitor(who);
  return NextResponse.json({ profile: await loadOwnPresence(who) }, { headers: PRIVATE });
}

export async function PATCH(req: Request) {
  if (!presenceProfileEnabled()) return notFound();
  if (!sameOrigin(req)) return refuse(403, "bad_origin");
  const body = await req.json().catch(() => null);
  const who = await presenceAccount();
  if (who === "not_invited" && onlyMakesPrivate(body)) return makePrivate();
  if (typeof who === "string") return refuseVisitor(who);
  const current = await loadOwnPresence(who);
  const checked = cleanPatch(body, { login: who.login, hasUpload: Boolean(current.photo.upload) });
  if ("error" in checked) return refuse(400, String(checked.error), "index" in checked ? { index: checked.index } : {});
  if (current.takenDown && checked.patch.visibility === "public") return refuse(403, "taken_down");
  await ensureSchema();
  const profile = await updateProfile(db(), who.raterId, checked.patch);
  return NextResponse.json({ profile: ownerView(profile, await filesOf(db(), who.raterId)) as PresenceView }, { headers: PRIVATE });
}
