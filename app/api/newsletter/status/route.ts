import { NextResponse } from "next/server";
import { newsletterStatus } from "@/lib/newsletter/server";

// GET /api/newsletter/status -> { on } while the newsletter is off, or
// { on: true, readers } while it is live (NEWSLETTER_ENABLED and the owner's
// switch): readers is Kit's confirmed count once it reaches PUBLIC_COUNT_MIN,
// else null (lib/newsletter/count.mjs). The sign-up forms ask once per page
// load (components/newsletter/useNewsletterOn.ts) instead of reading it at
// render time, because the blog's pages and profiles are cached at the edge
// for days and a switch must take effect within a minute. Browsers keep the
// answer 60 seconds; the count behind it is at most five minutes old and
// never makes a page view wait on Kit (lib/newsletter/server.ts
// subscriberCount). The API is never cached at the edge (worker/edge-cache.ts).
export const dynamic = "force-dynamic";

export async function GET() {
  const body = await newsletterStatus().catch(() => ({ on: false }));
  return NextResponse.json(body, { headers: { "cache-control": "public, max-age=60", "x-robots-tag": "noindex" } });
}
