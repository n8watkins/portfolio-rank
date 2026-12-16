import "./presence.css";
import { GH_PATH, SocialIcon } from "@/components/ui/social-icons";
import type { PublicPresenceView, SiteRank } from "@/lib/presence/profile/server";
import { LinksRow, Portrait, RankBlock, mono, sectionEyebrow } from "./parts";

// The public version of a presence profile (/u/<login>), shown only for a
// profile its owner made public: the photo, name, one line, links and the
// rank of their site. No uploads, no goals, no fix list. A presence score is
// not shown here until the audit exists and the owner has turned it on.

export function PublicProfile({ view, rank, own }: { view: PublicPresenceView; rank: SiteRank | null; own: boolean }) {
  return (
    <div className="presence-theme presence-page">
      <div className="mx-auto w-full max-w-[720px] px-4 pb-20 pt-6 sm:px-6 lg:pt-12">
        {own && (
          <p className={`mb-6 rounded-lg border border-edge-strong bg-card px-3 py-2.5 ${mono} leading-relaxed`} data-testid="own-public-note">
            This is your public page, as anyone with the link sees it.{" "}
            <a href="/me#privacy" className="pp-link">
              Change who can see it
            </a>
          </p>
        )}
        <div className="grid grid-cols-[104px_minmax(0,1fr)] items-end gap-4 sm:grid-cols-[176px_minmax(0,1fr)] sm:gap-7">
          <Portrait src={view.photo.url} alt={`${view.displayName}'s photo`} />
          <div className="min-w-0 pb-0.5">
            <p className={sectionEyebrow}>Presence profile</p>
            <h1 className="mt-2 break-words text-[34px] font-bold leading-[0.98] tracking-tight sm:text-5xl">{view.displayName}</h1>
            <p className={`mt-2.5 flex items-center gap-1.5 ${mono} text-mute`}>
              <SocialIcon path={GH_PATH} className="h-3.5 w-3.5 shrink-0 fill-current" />
              <span className="truncate">{view.login}</span>
            </p>
          </div>
        </div>
        <div className="mt-6 grid grid-cols-1 gap-4">
          {view.headline && <p className="text-[19px] leading-snug text-pretty">{view.headline}</p>}
          <LinksRow login={view.login} links={view.links} />
          {rank && <RankBlock rank={rank} />}
        </div>
      </div>
    </div>
  );
}
