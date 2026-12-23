import { NextResponse } from "next/server";
import { db, ensureSchema } from "@/lib/db";
import { getAuditLight } from "@/lib/presence/audit/jobs.mjs";
import { auditShot } from "@/lib/presence/audit/service";
import { AUDIT_ID } from "@/lib/presence/keys.mjs";
import { presenceProfileEnabled } from "@/lib/presence/profile/flag";
import { manifestPages } from "@/lib/presence/profile/pages.mjs";
import { type PresenceAccount, notFound, ownerAccount } from "@/lib/presence/profile/server";
import { getObject } from "@/lib/presence/profile/storage";

// One thing an audit's browser capture kept.
// GET /api/presence/audit/shots/<audit id>/<image id>
//   a picture (a screenshot of the account's own site, or a picture found on it), for the audit's page to show
//   beside the finding it is evidence for, and for the settings page to download
// GET /api/presence/audit/shots/<audit id>/page-copy-<n>
//   the copy of a page, always as a download: it is someone's own HTML, so it must never run as a page of this site
//   Both only to the account the audit belongs to, invited or not (an invitation is for making new things).
//   Signed out, someone else's audit, an unknown id and the switch off all answer the same 404, so an id tells nothing.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ audit: string; image: string }> };

// What an audit kept never changes; the browser that asked may keep it, nothing shared may.
const HEADERS = { "cache-control": "private, max-age=3600", "x-content-type-options": "nosniff", "x-robots-tag": "noindex" };

async function pageCopy(who: PresenceAccount, audit: string, id: string) {
  if (!AUDIT_ID.test(audit)) return null;
  await ensureSchema();
  const row = await getAuditLight(db(), audit);
  if (!row || row.raterId !== who.raterId) return null;
  const page = manifestPages(row.capture?.manifest).get(id);
  const bytes = page ? await getObject(page.key) : null;
  return page && bytes ? { bytes, name: page.key.slice(page.key.lastIndexOf("/") + 1) } : null;
}

export async function GET(_req: Request, { params }: Params) {
  if (!presenceProfileEnabled()) return notFound();
  const who = await ownerAccount();
  if (typeof who === "string") return notFound();
  const { audit, image } = await params;
  if (image.startsWith("page-copy-")) {
    const page = await pageCopy(who, audit, image);
    if (!page) return notFound();
    return new NextResponse(page.bytes as unknown as BodyInit, {
      headers: { ...HEADERS, "content-type": "application/octet-stream", "content-length": String(page.bytes.length), "content-disposition": `attachment; filename="${page.name}"` },
    });
  }
  const shot = await auditShot(who, audit, image);
  if (!shot || !shot.contentType.startsWith("image/")) return notFound();
  return new NextResponse(shot.bytes as unknown as BodyInit, {
    headers: { ...HEADERS, "content-type": shot.contentType, "content-length": String(shot.bytes.length), "content-disposition": "inline" },
  });
}
