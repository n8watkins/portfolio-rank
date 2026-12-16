import { NextResponse } from "next/server";
import { auditShot } from "@/lib/presence/audit/service";
import { presenceProfileEnabled } from "@/lib/presence/profile/flag";
import { notFound, presenceAccount } from "@/lib/presence/profile/server";

// One picture an audit's browser capture took (a screenshot of the account's
// own site, or a picture found on it), for the audit's page to show beside
// the finding it is evidence for.
// GET /api/presence/audit/shots/<audit id>/<image id>
//   the picture, to the account the audit belongs to and no one else. Signed out, someone else's audit,
//   an unknown id and the switch off all answer the same 404, so an id tells nothing.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ audit: string; image: string }> };

export async function GET(_req: Request, { params }: Params) {
  if (!presenceProfileEnabled()) return notFound();
  const who = await presenceAccount();
  if (typeof who === "string") return notFound();
  const { audit, image } = await params;
  const shot = await auditShot(who, audit, image);
  if (!shot || !shot.contentType.startsWith("image/")) return notFound();
  return new NextResponse(shot.bytes as unknown as BodyInit, {
    headers: {
      "content-type": shot.contentType,
      "content-length": String(shot.bytes.length),
      // An audit's pictures never change; the browser that asked may keep them, nothing shared may.
      "cache-control": "private, max-age=3600",
      "content-disposition": "inline",
      "x-content-type-options": "nosniff",
      "x-robots-tag": "noindex",
    },
  });
}
