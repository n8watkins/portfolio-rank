// What the app itself keeps of the pages it renders: OpenNext's copies in R2
// (open-next.config.ts), behind the edge cache (./edge-cache.ts). Next.js looks here
// before it renders, so a page the edge has to ask for is often answered from here.
//
// A profile's copy is kept apart from the other pages', so that one purge reaches it:
//   - Under one name per site: the tag its pages carry at the edge (./edge-cache.ts
//     profileTag), whatever the spelling of the address. Whatever changes a profile
//     purges that tag (lib/edge-purge.ts, the hourly jobs), CachedPages.purgeTags in
//     ./index.ts drops this copy and then the edge's, and the next visitor gets the
//     page as it is now.
//   - In R2 only. The other pages are kept in each data center too (withRegionalCache),
//     where a purge from another one can't reach them. A delete in R2 holds everywhere
//     at once.
//
// Two spellings of an address can show different results (lib/tools/keys.ts saves them by
// address), so the copy says which page it was made for and answers for that page alone.
// Another spelling renders its own page, which takes the copy's place.
//
// revalidatePath and revalidateTag change nothing here: OpenNext needs a tag cache for
// them, and none is set up (open-next.config.ts).
import { computeCacheKey } from "@opennextjs/cloudflare/overrides/internal";
import type { withRegionalCache } from "@opennextjs/cloudflare/overrides/incremental-cache/regional-cache";
import { tagsFor } from "./edge-cache";

/** Where OpenNext keeps pages and fetches (its IncrementalCache). */
type Store = Parameters<typeof withRegionalCache>[0];

/** A profile page as Next.js names it: /route-cache/APP_PAGE/<hash of the route>/$/p/<address>. */
const PROFILE_PAGE = /^\/route-cache\/APP_PAGE\/[0-9a-f]{64}\/\$\/p\/([^/]+)$/;

/**
 * All that Next.js leaves escaped in that address: / # ? and \, and the "%" of one that was
 * escaped in the address itself (so an address with %252F in it is named like one with %2F).
 */
const ESCAPED = /%25(?=2f|23|3f|5c)|%2f|%23|%3f|%5c/gi;

/** The tag of the site whose profile page Next.js calls `key`, or null for any other page. */
export function siteOf(key: string): string | null {
  const slug = key.match(PROFILE_PAGE)?.[1];
  if (!slug) return null;
  const address = slug.replace(ESCAPED, (c) => decodeURIComponent(c));
  // Through the page's own path, so it is the very tag the page carries at the edge.
  return tagsFor(`/p/${encodeURIComponent(address)}`)[1] ?? null;
}

/** `store` for profile pages, one copy per site; `others` for every other page and for fetches. */
export function onePerSite(store: Store, others: Store): Store {
  const siteFor = (key: string, type: string = "cache") => (type === "cache" ? siteOf(key) : null);
  return {
    // The deploy fills R2 with the pages rendered at build time only when it finds the store's own name.
    name: store.name,
    async get(key, type) {
      const site = siteFor(key, type);
      if (!site) return others.get(key, type);
      const copy = await store.get(site, type);
      return (copy?.value as { madeFor?: string } | undefined)?.madeFor === key ? copy : null;
    },
    async set(key, value, type) {
      const site = siteFor(key, type);
      return site ? store.set(site, { ...value, madeFor: key } as typeof value, type) : others.set(key, value, type);
    },
    async delete(key) {
      const site = siteFor(key);
      return site ? store.delete(site) : others.delete(key);
    },
  };
}

/**
 * Drops the app's copy of each profile whose tag is in `tags` (the others are the edge's
 * alone). False when it can't tell where they are, and throws when R2 refuses, so
 * neither passes for done.
 */
export async function dropProfiles(env: CloudflareEnv, tags: string[]): Promise<boolean> {
  const sites = tags.filter((tag) => tag.startsWith("p:"));
  if (!sites.length) return true;
  const bucket = env.NEXT_INC_CACHE_R2_BUCKET;
  // The name R2IncrementalCache gives a copy: a build reads only what it wrote itself.
  const buildId = process.env.OPEN_NEXT_BUILD_ID;
  if (!bucket || !buildId) return false;
  await bucket.delete(sites.map((site) => computeCacheKey(site, { prefix: env.NEXT_INC_CACHE_R2_PREFIX, buildId })));
  return true;
}
