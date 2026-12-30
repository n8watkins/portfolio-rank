import { cloudflareContext } from "@/lib/cloudflare-context";
import { BLOG_TAG, profileTag, purgeTwice } from "@/worker/edge-cache";

// Dropping kept pages from the app. The edge keeps profiles and the blog for a day
// (worker/edge-cache.ts), and the app keeps its own copy of a profile for five minutes
// (worker/app-cache.ts), so whatever changes what one of them shows purges its tag, and
// a profile shows the change to its next visitor. The purge runs inside the CachedPages
// entrypoint (worker/index.ts purgeTags), the only one that can reach the entries it
// stored at the edge; for a profile it drops the app's copy first. Best effort and never
// throws: off the Workers (next dev, the tests) there is nothing to purge, and a failed
// purge is logged and tried once more a little later (purgeTwice). Should that one fail
// too, the page refreshes when its day is up.

type Exports = { exports?: { CachedPages?: { purgeTags(tags: string[]): Promise<boolean> } } };

/** CachedPages.purgeTags takes at most this many tags a call. */
const BATCH = 100;

export async function purgeEdge(tags: string[]): Promise<boolean> {
  if (!tags.length) return true;
  const failed = (e: unknown) => {
    console.log(JSON.stringify({ event: "edge.purge_failed", tags: tags.slice(0, 5), error: String((e as Error)?.message ?? e).slice(0, 200) }));
    return false;
  };
  try {
    const { ctx } = await cloudflareContext();
    const cached = (ctx as unknown as Exports).exports?.CachedPages;
    if (!cached) return false;
    const purge = async () => {
      let ok = true;
      for (let i = 0; i < tags.length; i += BATCH) ok = (await cached.purgeTags(tags.slice(i, i + BATCH))) && ok;
      return ok || failed("purge refused");
    };
    return await purgeTwice(() => purge().catch(failed), (p) => ctx.waitUntil(p));
  } catch (e) {
    return failed(e);
  }
}

/** A profile changed (/add or a free tool checked its site, or its owner hid, showed or removed it). */
export const purgeProfile = (url: string) => purgeEdge([profileTag(url)]);

/** Several profiles changed at once: one purge for all of them. */
export const purgeProfiles = (urls: string[]) => purgeEdge([...new Set(urls.map(profileTag))]);

/** The blog's pages (a post was published or unpublished, or its time came). */
export const purgeBlog = () => purgeEdge([BLOG_TAG]);
