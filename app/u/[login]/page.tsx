import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PublicProfile } from "@/components/presence/PublicProfile";
import { loadPublicPresence, loadSiteRank, viewerId } from "@/lib/presence/profile/server";

// The public version of a presence profile: /u/<GitHub login>. It exists only
// while PRESENCE_PROFILE_ENABLED is on and only for a profile its owner made
// public (lib/presence/profile/server.ts loadPublicPresence); a private
// profile, an unknown login and the switch off all answer the same 404, so
// the address tells nothing about who has a profile. Never indexed for now:
// the owner decides when public profiles may be found by search.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ login: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { login } = await params;
  const found = await loadPublicPresence(login);
  const robots = { index: false, follow: false };
  if (!found) return { title: "Profile not found - PortfolioRank", robots };
  const { displayName, headline, handle } = found.view;
  const title = `${displayName} - PortfolioRank`;
  // Their own words when they wrote some; only what the page itself shows.
  const description = headline || `${displayName}'s presence profile: who they are and where to find them.`;
  return {
    title,
    description,
    robots,
    // The site's own share image: a page that sets openGraph has to name it.
    openGraph: { type: "profile", siteName: "PortfolioRank", title, description, url: `/u/${handle}`, images: ["/opengraph-image"] },
    twitter: { card: "summary_large_image", title, description, images: ["/opengraph-image"] },
  };
}

export default async function PublicPresencePage({ params }: Params) {
  const { login } = await params;
  const found = await loadPublicPresence(login);
  if (!found) notFound();
  const [rank, viewer] = await Promise.all([loadSiteRank(found.raterId, { own: false }), viewerId()]);
  return <PublicProfile view={found.view} rank={rank} scores={found.scores} own={viewer === found.raterId} />;
}
