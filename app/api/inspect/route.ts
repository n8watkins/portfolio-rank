import { NextResponse } from "next/server";
import { cached } from "@/lib/cache";
import { isKnownPortfolio } from "@/lib/roster";
import { CHECK_KINDS } from "@/lib/freshness.mjs";
import { inspectPage, type Inspection } from "@/lib/inspect";

// The polish check of a listed site (lib/inspect.ts), read through the cache.
export async function GET(req: Request) {
  const url = new URL(req.url).searchParams.get("url");
  // Roster-only: prevents using this endpoint as an SSRF proxy.
  if (!url || !isKnownPortfolio(url)) {
    return NextResponse.json({ ok: false, error: "unknown_url" }, { status: 403 });
  }
  // When the polish check runs again (lib/freshness.mjs): measured again on
  // "Re-measure" or after 30 days (the share image and favicon can break
  // without the page changing); a site that couldn't be reached is tried
  // again after an hour.
  const data = await cached<Inspection>(
    "inspect",
    url,
    {
      ttlMs: CHECK_KINDS.polish.maxAgeMs,
      isFailure: (d) => !d.ok,
      failureTtlMs: CHECK_KINDS.polish.failureRetryMs,
      freshness: { kind: "polish", url },
    },
    () => inspectPage(url)
  );
  return NextResponse.json(data);
}
