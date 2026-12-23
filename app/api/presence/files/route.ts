import { NextResponse } from "next/server";
import { db, ensureSchema } from "@/lib/db";
import { sameOrigin } from "@/lib/polls/server";
import { FORMAT_TYPES, SLOTS, UploadError, cleanFileName, readUpload } from "@/lib/presence/profile/files.mjs";
import { presenceProfileEnabled } from "@/lib/presence/profile/flag";
import { PRIVATE, type PresenceView, notFound, presenceAccount, refuse, refuseVisitor } from "@/lib/presence/profile/server";
import { deleteObjects, newFileKeys, putObject } from "@/lib/presence/profile/storage";
import { countUpload, ensureProfile, filesOf, getProfile, ownerView, putFile } from "@/lib/presence/profile/store.mjs";

// Uploads to the signed-in account's presence profile, one file per slot (a
// new one replaces the old one).
// POST /api/presence/files  multipart: slot = photo | linkedin | resume, file
//   photo     a JPEG or PNG, stored without its EXIF and other metadata; it becomes the photo in use
//   linkedin  LinkedIn's .zip export or its Profile.csv (only the profile tables' text is kept, the
//             rest is dropped unread and the upload itself is never stored), or the profile saved as a PDF
//   resume    a PDF
//   200 { profile }, 404 while the switch is off, 401 signin_required (also when the account was
//   deleted while the file was on its way: nothing is kept), 403 github_only | bad_origin,
//   400 { error, message } when the file is not one the slot takes (lib/presence/profile/files.mjs),
//   413 too_large, 429 daily_limit
export const dynamic = "force-dynamic";

/** The largest body read at all: the largest file any slot takes, and room for the form around it. */
const MAX_BODY = Math.max(...Object.values(SLOTS).flatMap((formats) => Object.values(formats))) + 64 * 1024;

export async function POST(req: Request) {
  if (!presenceProfileEnabled()) return notFound();
  if (!sameOrigin(req)) return refuse(403, "bad_origin");
  const who = await presenceAccount();
  if (typeof who === "string") return refuseVisitor(who);
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return refuse(413, "too_large", { message: "The file is too large." });

  // The profile exists before its first file does. It is made before the file is read, which can take
  // minutes: nothing after this makes one, so an account deleted meanwhile stays deleted.
  await ensureSchema();
  await ensureProfile(db(), who);
  const form = await req.formData().catch(() => null);
  const slot = String(form?.get("slot") ?? "");
  const file = form?.get("file");
  if (!Object.hasOwn(SLOTS, slot) || !(file instanceof Blob)) return refuse(400, "bad_upload", { message: "Choose a file to upload." });
  if (file.size > MAX_BODY) return refuse(413, "too_large", { message: "The file is too large." });

  if (!(await getProfile(db(), who.raterId))) return refuse(401, "signin_required");
  if (!(await countUpload(db(), who.raterId))) return refuse(429, "daily_limit", { message: "That is enough uploads for today. Try again tomorrow." });

  let upload;
  try {
    upload = await readUpload(slot, new Uint8Array(await file.arrayBuffer()));
  } catch (e) {
    if (e instanceof UploadError) return refuse(e.code === "too_large" ? 413 : 400, e.code, { message: e.message });
    throw e;
  }
  const { id, objectKey } = newFileKeys();
  await putObject(objectKey, upload.bytes, FORMAT_TYPES[upload.format as keyof typeof FORMAT_TYPES]);
  let put: { stored: boolean; replaced: string | null };
  try {
    put = await putFile(db(), {
      id,
      raterId: who.raterId,
      slot,
      format: upload.format,
      objectKey,
      name: cleanFileName(file instanceof File ? file.name : "", upload.format),
      bytes: upload.bytes.length,
      text: upload.text,
      kept: upload.kept,
    });
  } catch (e) {
    // No record points at it: take the stored bytes back out.
    await deleteObjects([objectKey]);
    throw e;
  }
  // The account may have gone before its record was written, or right after: then the new file goes too.
  const profile = put.stored ? await getProfile(db(), who.raterId) : null;
  await deleteObjects(profile ? [put.replaced] : [objectKey, put.replaced]);
  if (!profile) return refuse(401, "signin_required");
  return NextResponse.json({ profile: ownerView(profile, await filesOf(db(), who.raterId)) as PresenceView }, { headers: PRIVATE });
}
