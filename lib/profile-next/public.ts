import { loadProfile, type Profile } from "@/lib/profile";
import { toolsEnabled } from "@/lib/tools/server";

/**
 * The profile the public page (app/p/[slug]) and its share card show, or null
 * for "not found": an address PortfolioRank doesn't know, one its owner
 * removed, a listed site that is not working (lib/hidden.mjs GONE_WHERE), and,
 * until "Add your portfolio" is launched (TOOLS_ENABLED), any site that is not
 * on the list: an added or discovered site has a page only with the tools on.
 */
export async function loadPublicProfile(url: string): Promise<Profile | null> {
  const p = await loadClaimableProfile(url);
  if (!p || p.gone) return null;
  return p;
}

/**
 * The profile its owner can claim (/api/owner/verify): the public page's rule, except that a listed site that
 * is not working stays claimable (lib/profile.ts `gone`: its owner's tools still find it). An added or
 * discovered site that is not on the list is claimable only with "Add your portfolio" on (TOOLS_ENABLED).
 */
export async function loadClaimableProfile(url: string): Promise<Profile | null> {
  const p = await loadProfile(url);
  if (!p) return null;
  if (!p.listed && !toolsEnabled()) return null;
  return p;
}
