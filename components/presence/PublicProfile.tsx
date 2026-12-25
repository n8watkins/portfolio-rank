import "./presence.css";
import { ReportProblem } from "@/components/profile/ReportProblem";
import { GH_PATH, SocialIcon } from "@/components/ui/social-icons";
import { siteUrl } from "@/lib/site";
import type { PublicPresenceScores, PublicPresenceView, SiteRank } from "@/lib/presence/profile/server";
import { LinksRow, Portrait, RankBlock, mono, sectionEyebrow } from "./parts";

// The public version of a presence profile (/u/<login>), shown only for a
// profile its owner made public: the photo, name, one line, links and the
// rank of their site. No uploads, no goals, no fix list, no finding.
// Of their audit it shows only numbers, and only the ones the owner ticked
// (lib/presence/audit/view.mjs publicScoreView): the overall score with "show
// my presence score", each surface's score with "show a score per surface".

const SURFACE_NAME: Record<string, string> = { site: "Site", github: "GitHub", photo: "Photo", together: "Everything together", linkedin: "LinkedIn", resume: "Resume" };
const DAY = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

function PublicScores({ scores }: { scores: PublicPresenceScores }) {
  const at = new Date(scores.auditedAt);
  return (
    <section aria-labelledby="public-presence-score" className="border-t border-edge pt-3.5" data-testid="public-presence-score">
      <h2 id="public-presence-score" className={`${mono} text-mute`}>
        Presence score{Number.isNaN(at.getTime()) ? "" : ` · audited ${DAY.format(at)}`}
      </h2>
      {scores.score != null && (
        <p className="mt-2 text-5xl font-bold leading-none tabular-nums tracking-tight" data-testid="public-score">
          {scores.score}
          <span className={`ml-1.5 ${mono} font-normal text-mute`}>of 100</span>
        </p>
      )}
      {scores.surfaces && scores.surfaces.length > 0 && (
        <ul aria-label="Score per surface" className="mt-3 border-t border-edge" data-testid="public-surfaces">
          {scores.surfaces.map((s) => (
            <li key={s.id} className="border-b border-edge py-2.5">
              <div className="flex items-baseline gap-2.5">
                <span className="text-[15px] font-semibold tracking-tight">{SURFACE_NAME[s.id] ?? s.id}</span>
                <span className="ml-auto text-xl font-bold leading-none tabular-nums tracking-tight">
                  {s.score}
                  <span className="sr-only"> out of 100</span>
                </span>
              </div>
              <div className="pp-scale mt-2" aria-hidden>
                <i style={{ width: `${Math.min(100, Math.max(0, s.score))}%` }} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function PublicProfile({ view, rank, scores, own }: { view: PublicPresenceView; rank: SiteRank | null; scores: PublicPresenceScores | null; own: boolean }) {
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
            <p className={`mt-2.5 flex items-start gap-1.5 ${mono} text-mute`}>
              <SocialIcon path={GH_PATH} className="mt-px h-3.5 w-3.5 shrink-0 fill-current" />
              <span className="min-w-0 [overflow-wrap:anywhere]">{view.login}</span>
            </p>
          </div>
        </div>
        <div className="mt-6 grid grid-cols-1 gap-4">
          {view.headline && <p className="text-[19px] leading-snug text-pretty [overflow-wrap:anywhere]">{view.headline}</p>}
          <LinksRow login={view.login} links={view.links} />
          {scores && <PublicScores scores={scores} />}
          {rank && <RankBlock rank={rank} />}
        </div>
        {!own && <ReportProblem profilePage url={`${siteUrl()}/u/${view.handle}`} domain={view.displayName} className="mt-10 border-t border-edge pt-2" />}
      </div>
    </div>
  );
}
