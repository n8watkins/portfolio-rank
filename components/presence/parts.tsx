import { FileText, Globe, Video } from "lucide-react";
import { GH_PATH, LI_PATH, SocialIcon, X_PATH } from "@/components/ui/social-icons";
import { linkLabel } from "@/lib/presence/profile/rules.mjs";
import type { PresenceLink, PresenceView, SiteRank } from "@/lib/presence/profile/server";

// The parts of a presence profile that only show things, shared by the
// owner's page (./PresenceProfile.tsx) and the public one (app/u/[login]).
// No state and no browser APIs, so they render on the server too.

export const mono = "font-mono text-xs";
export const sectionEyebrow = "font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-accent";
/** A ledger row's first line: name, where it is read from, state. On a phone the middle one takes its own line. */
export const ledgerHead = "flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 sm:flex-nowrap";
export const ledgerSrc = "order-last min-w-0 basis-full [overflow-wrap:anywhere] sm:order-none sm:flex-1 sm:basis-0";
export const sectionTitle = "mt-1.5 text-[26px] font-bold leading-[1.1] tracking-tight text-balance lg:text-[32px]";

/** The photo in its frame, four to five, with the corner marks. */
export function Portrait({ src, alt, className = "" }: { src: string; alt: string; className?: string }) {
  return (
    <div className={`relative ${className}`}>
      <div className="relative aspect-[4/5] overflow-hidden rounded-md bg-raised shadow-[var(--pp-photo-shadow)]">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={src} alt={alt} className="absolute inset-0 h-full w-full object-cover" />
      </div>
      <i className="pp-corner pp-corner-tl" aria-hidden />
      <i className="pp-corner pp-corner-tr" aria-hidden />
      <i className="pp-corner pp-corner-bl" aria-hidden />
      <i className="pp-corner pp-corner-br" aria-hidden />
    </div>
  );
}

function LinkIcon({ kind }: { kind: string }) {
  const cls = "h-3.5 w-3.5 shrink-0 text-mute";
  if (kind === "github") return <SocialIcon path={GH_PATH} className={`${cls} fill-current`} />;
  if (kind === "linkedin") return <SocialIcon path={LI_PATH} className={`${cls} fill-current`} />;
  if (kind === "x") return <SocialIcon path={X_PATH} className={`${cls} fill-current`} />;
  if (kind === "youtube") return <Video className={cls} aria-hidden />;
  if (kind === "resume") return <FileText className={cls} aria-hidden />;
  return <Globe className={cls} aria-hidden />;
}

const KIND_NAME: Record<string, string> = { github: "GitHub", linkedin: "LinkedIn", x: "X", youtube: "YouTube", site: "Site" };

/** Every link of a profile, the GitHub account first; `children` are extra items (the owner's "add" links). */
export function LinksRow({ login, links, children }: { login: string; links: PresenceLink[]; children?: React.ReactNode }) {
  const all: PresenceLink[] = [{ kind: "github", url: `https://github.com/${login}` }, ...links];
  return (
    <ul aria-label="Links" className={`flex flex-wrap items-center gap-x-4 gap-y-1 ${mono} text-ink/85`}>
      {all.map((link) => (
        <li key={link.url} className="min-w-0">
          <a
            href={link.url}
            target="_blank"
            rel="noopener noreferrer nofollow"
            className="inline-flex min-h-8 max-w-full items-center gap-1.5 underline-offset-4 hover:underline"
          >
            <LinkIcon kind={link.kind} />
            <span className="sr-only">{KIND_NAME[link.kind] ?? "Link"}: </span>
            <span className="min-w-0 [overflow-wrap:anywhere]">{linkLabel(link)}</span>
          </a>
        </li>
      ))}
      {children}
    </ul>
  );
}

/** The owner's site on PortfolioRank: its code score, tier and where it sits in the list. */
export function RankBlock({ rank }: { rank: SiteRank }) {
  const of = rank.tier?.of ?? null;
  return (
    <div className="border-t border-edge pt-3.5">
      <p className={`${mono} text-mute`}>
        <a href={rank.href} className="underline underline-offset-4 hover:text-ink">
          {rank.host}
        </a>{" "}
        on PortfolioRank
      </p>
      <div className="mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        {rank.score && (
          <p className="text-3xl font-bold tabular-nums tracking-tight">
            {rank.score.estimate ? "~" : ""}
            {rank.score.points}
            <span className={`ml-1 ${mono} font-normal text-mute`}>
              of {rank.score.max} <span className="sr-only">points, </span>code score{rank.score.estimate ? ", an estimate" : ""}
            </span>
          </p>
        )}
        <p className={`flex flex-wrap items-center gap-x-1.5 ${mono} text-mute`}>
          {rank.tier && <b className="font-bold text-accent">tier {rank.tier.letter}</b>}
          {rank.tier?.band && (
            <>
              <span aria-hidden>·</span>
              <span>{rank.tier.band.toLowerCase()}</span>
            </>
          )}
          {of != null && (
            <>
              <span aria-hidden>·</span>
              <span>of {of.toLocaleString("en-US")} ranked</span>
            </>
          )}
        </p>
      </div>
      {rank.topPct != null && (
        <>
          <div className="pp-track mt-2" aria-hidden>
            <i style={{ left: `${Math.min(100, Math.max(0, rank.topPct))}%` }} />
          </div>
          <div className={`flex justify-between ${mono} text-[10.5px] text-mute`} aria-hidden>
            <span>#1</span>
            <span>{of != null ? `#${of.toLocaleString("en-US")}` : "last"}</span>
          </div>
        </>
      )}
    </div>
  );
}

export type Surface = {
  key: "site" | "github" | "photo" | "together" | "linkedin" | "resume";
  name: string;
  /** Where it is read from, or what is missing. */
  src: string;
  state: "ready" | "needs" | "waits";
  /** For a surface that needs its owner: where on the page to give it. */
  cta?: { label: string; href: string };
};

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

/** The six surfaces an audit reads, and whether each has what it needs from the owner. Nothing here is a score. */
export function surfacesOf(p: PresenceView): Surface[] {
  const site = p.links.find((l) => l.kind === "site");
  const real = p.photo.source === "upload";
  const out: Surface[] = [
    site
      ? { key: "site", name: "Site", src: hostOf(site.url), state: "ready" }
      : { key: "site", name: "Site", src: "no site linked yet", state: "needs", cta: { label: "Add your site", href: "#links" } },
    { key: "github", name: "GitHub", src: `github.com/${p.login}`, state: "ready" },
    real
      ? { key: "photo", name: "Photo", src: "the photo you uploaded", state: "ready" }
      : { key: "photo", name: "Photo", src: "your GitHub avatar", state: "needs", cta: { label: "Use a real photo of you", href: "#asks" } },
    { key: "together", name: "Everything together", src: "the same you, everywhere", state: "waits" },
    p.linkedin
      ? { key: "linkedin", name: "LinkedIn", src: p.linkedin.name, state: "ready" }
      : { key: "linkedin", name: "LinkedIn", src: "not shown to us yet", state: "needs", cta: { label: "Show us your LinkedIn", href: "#linkedin" } },
    p.resume
      ? { key: "resume", name: "Resume", src: p.resume.name, state: "ready" }
      : { key: "resume", name: "Resume", src: "not added yet", state: "needs", cta: { label: "Add your resume", href: "#resume" } },
  ];
  return out;
}
