import { NextResponse } from "next/server";
import { db, ensureSchema } from "@/lib/db";
import { sameOrigin } from "@/lib/polls/server";
import { FORMAT_EXT, FORMAT_TYPES } from "@/lib/presence/profile/files.mjs";
import { presenceProfileEnabled } from "@/lib/presence/profile/flag";
import { PRIVATE, loadOwnPresence, notFound, presenceAccount, refuse, viewerId } from "@/lib/presence/profile/server";
import { deleteObjects, getObject } from "@/lib/presence/profile/storage";
import { fileById, getProfile, mayReadFile, removeFile } from "@/lib/presence/profile/store.mjs";

// One uploaded file of a presence profile.
// GET    /api/presence/files/<id>  the file, to whoever may read it (lib/presence/profile/store.mjs
//        mayReadFile): its owner, or anyone for the photo in use on a public profile. Everything
//        else answers 404, the same as a file that does not exist, so an id tells nothing.
// DELETE /api/presence/files/<id>  the owner removes it: { profile }
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Params) {
  if (!presenceProfileEnabled()) return notFound();
  const { id } = await params;
  await ensureSchema();
  const file = await fileById(db(), id);
  if (!file) return notFound();
  const profile = await getProfile(db(), file.raterId);
  if (!mayReadFile({ file, profile, viewerId: await viewerId() })) return notFound();
  const bytes = await getObject(file.objectKey);
  if (!bytes) return notFound();
  const photo = file.slot === "photo";
  const ext = FORMAT_EXT[file.format as keyof typeof FORMAT_EXT] ?? "bin";
  // An export is stored as text, whatever the upload was called.
  const name = photo ? `photo.${ext}` : file.format === "linkedin-text" ? "linkedin-profile.txt" : file.name;
  return new NextResponse(bytes as unknown as BodyInit, {
    headers: {
      "content-type": FORMAT_TYPES[file.format as keyof typeof FORMAT_TYPES] ?? "application/octet-stream",
      "content-length": String(bytes.length),
      // A photo may be kept by the browser that asked for a few minutes; never by anything shared.
      "cache-control": photo ? "private, max-age=300" : "private, no-store",
      "content-disposition": `${photo ? "inline" : "attachment"}; filename="${name.replace(/[^\x20-\x7e]|["\\]/g, "_")}"`,
      "content-security-policy": "default-src 'none'; sandbox",
      "x-content-type-options": "nosniff",
      "x-robots-tag": "noindex",
    },
  });
}

export async function DELETE(req: Request, { params }: Params) {
  if (!presenceProfileEnabled()) return notFound();
  if (!sameOrigin(req)) return refuse(403, "bad_origin");
  const who = await presenceAccount();
  if (who === "signed_out") return refuse(401, "signin_required");
  if (who === "not_github") return refuse(403, "github_only");
  const { id } = await params;
  await ensureSchema();
  const key = await removeFile(db(), who.raterId, id);
  if (!key) return notFound();
  await deleteObjects([key]);
  return NextResponse.json({ profile: await loadOwnPresence(who) }, { headers: PRIVATE });
}
