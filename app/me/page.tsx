import type { Metadata } from "next";
import { Plus, Sparkles, Swords } from "lucide-react";
import { BadgesLink } from "@/components/me/BadgesLink";
import { PresenceGate } from "@/components/presence/PresenceGate";
import { PresenceProfile } from "@/components/presence/PresenceProfile";
import { EmptyState } from "@/components/ui/EmptyState";
import { btnPrimary, btnSecondary } from "@/components/ui/styles";
import { gamesEnabled } from "@/lib/games/server";
import { ROUTES } from "@/lib/nav";
import { auditStatus } from "@/lib/presence/audit/service";
import { presenceProfileEnabled } from "@/lib/presence/profile/flag";
import { presenceOpen } from "@/lib/presence/profile/invites.mjs";
import { hasOwnProfile, loadOwnPresence, loadSiteRank, presenceAccount } from "@/lib/presence/profile/server";
import { siteUrl } from "@/lib/site";

// The visitor's own page. It showed their "Grade my portfolio" report until
// the old visitor grader was retired (owner, 2026-12-13); what is left is the
// way in (add a portfolio, or vote) and, while the games are on, a line to the badges (Play, Badges tab).
// Personal, so rendered per visit and never indexed.
//
// With PRESENCE_PROFILE_ENABLED on (lib/presence/profile/flag.ts) this address
// is the signed-in visitor's presence profile instead (components/presence):
// photo, one line, links, LinkedIn and resume uploads, private or public, and
// their presence audit (lib/presence/audit/service.ts): start one, watch it
// run, read the result.
// Off, which is how production runs until the owner turns it on, the page is
// exactly the one below.
export const dynamic = "force-dynamic";

const PROFILE_TITLE = "Presence profile - PortfolioRank";
const PROFILE_DESCRIPTION = "One page for your site, GitHub, photo, LinkedIn and resume, with an audit of how it all comes across. For developers for now, and private until you make it public.";

export function generateMetadata(): Metadata {
  if (!presenceProfileEnabled()) return { title: "Your portfolio - PortfolioRank", robots: { index: false } };
  // The same words for everyone, so a link to this page shows what it is and nothing about who sent it.
  return {
    title: PROFILE_TITLE,
    description: PROFILE_DESCRIPTION,
    robots: { index: false },
    // The site's own share image: a page that sets openGraph has to name it.
    openGraph: { type: "website", siteName: "PortfolioRank", title: PROFILE_TITLE, description: PROFILE_DESCRIPTION, url: "/me", images: ["/opengraph-image"] },
    twitter: { card: "summary_large_image", title: PROFILE_TITLE, description: PROFILE_DESCRIPTION, images: ["/opengraph-image"] },
  };
}

function Narrow({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto flex w-full max-w-2xl flex-col gap-5 px-4 py-10 sm:px-6 sm:py-14">{children}</div>;
}

/** /me with the presence profile on: the visitor's profile, or the way in for a visitor who has none. */
async function PresencePage() {
  const account = await presenceAccount();
  if (typeof account === "string") return <PresenceGate reason={account} open={presenceOpen()} hasProfile={account === "not_invited" && (await hasOwnProfile())} />;
  const [profile, rank, audit] = await Promise.all([loadOwnPresence(account), loadSiteRank(account.raterId, { own: true }), auditStatus(account)]);
  return <PresenceProfile initial={profile} initialAudit={audit} rank={rank} publicBase={siteUrl()} addHref={ROUTES.add ?? null} />;
}

export default function MePage() {
  if (presenceProfileEnabled()) return <PresencePage />;
  return (
    <Narrow>
      <h1 className="sr-only">Your portfolio</h1>
      <EmptyState
        icon={Sparkles}
        title={ROUTES.add ? "Add your portfolio to see it here" : "Your portfolio page opens soon"}
        className="w-full"
        action={
          <div className="flex flex-wrap justify-center gap-2">
            {ROUTES.add && (
              <a href={ROUTES.add} className={btnPrimary}>
                <Plus className="h-4 w-4" aria-hidden /> Add your portfolio
              </a>
            )}
            {ROUTES.faceoff && (
              <a href={ROUTES.faceoff} className={ROUTES.add ? btnSecondary : btnPrimary}>
                <Swords className="icon-shake h-4 w-4" aria-hidden /> Vote in a face-off
              </a>
            )}
          </div>
        }
      >
        {ROUTES.add
          ? "Add your portfolio's link to get its checks, its profile and what to fix first."
          : "Soon you can add your portfolio's link and see its checks and what to fix first. Until then, your votes decide who rises."}
      </EmptyState>
      {gamesEnabled() && <BadgesLink href="/play?mode=badges" />}
    </Narrow>
  );
}
