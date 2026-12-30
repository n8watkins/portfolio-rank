import { defineCloudflareConfig } from "@opennextjs/cloudflare";
import r2IncrementalCache from "@opennextjs/cloudflare/overrides/incremental-cache/r2-incremental-cache";
import { withRegionalCache } from "@opennextjs/cloudflare/overrides/incremental-cache/regional-cache";
import doQueue from "@opennextjs/cloudflare/overrides/queue/do-queue";
import queueCache from "@opennextjs/cloudflare/overrides/queue/queue-cache";
import { onePerSite } from "./worker/app-cache";

// ISR on Workers (https://opennext.js.org/cloudflare/caching): the home page
// (`export const revalidate = 300`) and its revalidated GitHub fetch are kept
// in R2, with the Cache API in front of it in each region, and the Durable
// Object queue renders a stale page again once, however many visitors ask for
// it. A profile is kept in R2 alone, one copy per site, so that a change to it
// can drop that copy (worker/app-cache.ts).
// No tag cache, so revalidateTag and revalidatePath do nothing on Workers: a
// profile that changed is purged with purgeProfile (lib/edge-purge.ts).
export default defineCloudflareConfig({
  incrementalCache: onePerSite(r2IncrementalCache, withRegionalCache(r2IncrementalCache, { mode: "long-lived" })),
  queue: queueCache(doQueue),
});
