import { NextResponse } from "next/server";
import { db, ensureSchema } from "@/lib/db";
import { profilePath } from "@/lib/profile";
import { toolsEnabled } from "@/lib/tools/server";
import { retiredGraderTarget } from "@/lib/retired-grader.mjs";

// The old visitor grader's report pages (/grade/<id>) are retired (owner,
// 2026-12-13: /add is the one way to get a report). A link to one still lands
// somewhere: on the graded site's profile while its job is on record, else on
// /add while TOOLS_ENABLED is on, or home (never a 404). /grade itself
// redirects in next.config.ts.
export const dynamic = "force-dynamic";

const JOB_ID = /^[A-Za-z0-9_-]{22}$/;

async function siteOf(id: string): Promise<string | null> {
  if (!JOB_ID.test(id)) return null;
  try {
    await ensureSchema();
    const r = await db().execute({ sql: "SELECT url FROM grade_jobs WHERE id = ?", args: [id] });
    return r.rows[0]?.url ? String(r.rows[0].url) : null;
  } catch {
    return null;
  }
}

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const url = await siteOf((await params).id);
  // Without a site: /add, or home while /add is off (lib/retired-grader.mjs).
  const fallback = retiredGraderTarget(toolsEnabled());
  return NextResponse.redirect(new URL(url ? profilePath(url) : fallback.destination, req.url), {
    status: url || fallback.permanent ? 308 : 307,
    headers: { "cache-control": "private, no-store", "x-robots-tag": "noindex, nofollow", "referrer-policy": "no-referrer" },
  });
}
