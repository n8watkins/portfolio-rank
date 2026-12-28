import {
  Bookmark,
  Calendar,
  Check,
  ChevronDown,
  ClipboardCheck,
  Cookie,
  Cpu,
  FileText,
  FolderCode,
  Gauge as GaugeIcon,
  Heart,
  Image as ImageIcon,
  Info,
  ListChecks,
  Lock,
  Mail,
  Monitor,
  Palette,
  Plus,
  Search,
  Share2,
  ShieldCheck,
  Smartphone,
  SquareArrowOutUpRight,
  Timer,
  TriangleAlert,
  X,
} from "lucide-react";
import { LikeButton } from "@/components/LikeButton";
import { ShareButton } from "@/components/ShareButton";
import { AddToListButton } from "@/components/AddToListButton";
import { EloTierBadge } from "@/components/ui/badges";
import {
  GH_PATH,
  LI_PATH,
  SocialIcon,
  X_PATH,
} from "@/components/ui/social-icons";
import type { NextProfile } from "@/lib/profile-next/load";
import { noWaysWords } from "@/lib/profile-next/report.mjs";
import { SITE_HOST, SITE_URL } from "@/lib/site";
import { BASE_ELO } from "@/lib/elo";
import { PROVISIONAL_BELOW, isProvisional } from "@/lib/tiers-copy";
import { ROUTES } from "@/lib/nav";
import { AddedSteps } from "./AddedSteps";
import { CheckAgain } from "./CheckAgain";
import { ClaimPanel } from "./ClaimPanel";
import { FloatingBar } from "./FloatingBar";
import { Rail } from "./Rail";
import { Shots } from "./Shots";
import { SpeedTabs } from "./SpeedTabs";
import { TileLink } from "./TileLink";
import { Toc, type TocItem } from "./Toc";
import { Ways, type WayCard } from "./Ways";
import s from "./profile-next.module.css";
import r from "./report.module.css";

// The profile (app/p/[slug]), round seven of the owner's preview and the
// profile since 2026-12-08, built from what the product measures today. The hero (name, role,
// address, the ELO and votes, the code score, the actions, the screenshots),
// and the bar it folds into. Under it the report: "Ways to improve" (each
// recommendation said once, with a tick box, copied as a prompt), then a
// section each for the first five seconds, the basics, the projects, the
// speed and the design, which show what was measured without repeating the
// sentence; then the two share cards and Claim. The long explanations (what
// the cookie check saw, what to do about each Lighthouse finding) are folded
// under a one-line summary (<details>, so they open without script). On wide
// screens a plain table of contents sits to the left, a third of the way
// down the window; phones have the section buttons instead. On very wide
// screens the maker's card sits to the right (./Rail.tsx); below that it is
// the last thing on the page, with the newsletter's sign-up on top while the
// newsletter is live. Nothing here depends on who is looking: Like, lists, the
// owner's "Check again" and the newsletter's switch load in the browser.

const ROOT_ID = "pn-root";
const HERO_ID = "pn-hero";

type Report = NonNullable<NextProfile["report"]>;
type Section = Report["sections"][number];
type Check = { id: string; label: string; st: string; value: string };
type FiveView = {
  id: string;
  name: string;
  chips: { icon: string; text: string }[];
  says: string | null;
  checks: Check[];
  /** `src` null: the screen had nothing on it at all, and an empty screen is drawn for it. */
  pictures: { src: string | null; label: string; alt: string }[];
  note: string | null;
};
type Detail = {
  id: string;
  st: string;
  title: string;
  text: string | null;
  rows: { k: string; v: string }[];
};
type BasicsData = {
  tiles: { id: string; icon: string; label: string; st: string }[];
  share: { st: string; image: string | null; text: string } | null;
  details: Detail[];
};
type LinkCard = {
  url: string;
  name: string;
  address: string;
  word: string;
  st: string;
};
type ProjectsData = {
  links: {
    ok: number;
    bad: number;
    blocked: number;
    tested: number;
    headline: string;
    bar: string | null;
    notes: string[];
    items: LinkCard[] | null;
  } | null;
  none: { title: string; text: string; notes: string[] } | null;
  builtWith: string | null;
};
type Finding = {
  id: string;
  title: string;
  tip: string;
  savings: string | null;
};
type Device = {
  id: string;
  name: string;
  scores: { key: string; label: string; value: number; st: string }[];
  metrics: { id: string; label: string; value: string; st: string }[];
  how: string;
  method: string | null;
  slow: Finding[];
  access: Finding[];
  testUrl: string;
};
type DesignData = {
  colours: { hex: string; share: number }[];
  contrast: {
    st: string;
    headline: string;
    worst: { fg: string; bg: string; ratio: string; text: string } | null;
    unchecked: string | null;
  } | null;
  theme: { dark: boolean; other: boolean; text: string | null } | null;
  motion: { word: string; text: string } | null;
};

const ST_CLASS: Record<string, string> = {
  yes: s.stYes,
  no: s.stNo,
  warn: s.stWarn,
  info: s.stInfo,
};
const ST_WORD: Record<string, string> = {
  yes: "Passes",
  no: "Fails",
  warn: "Needs a look",
  info: "For information",
};

function Status({ st }: { st: string }) {
  const Icon =
    st === "yes"
      ? Check
      : st === "no"
        ? X
        : st === "warn"
          ? TriangleAlert
          : Info;
  return (
    <span
      className={`${s.st} ${ST_CLASS[st] ?? s.stInfo}`}
      role="img"
      aria-label={ST_WORD[st] ?? ""}
    >
      <Icon aria-hidden />
    </span>
  );
}

const SECTION_ICON: Record<string, typeof ClipboardCheck> = {
  first5: Timer,
  basics: ClipboardCheck,
  projects: FolderCode,
  speed: GaugeIcon,
  design: Palette,
};
const SECTION_SUB: Record<string, string> = {
  first5: "What a visitor sees before they decide to stay",
  speed: "Google Lighthouse",
};
const BASICS_ICON: Record<string, typeof Mail> = {
  resume: FileText,
  mail: Mail,
  search: Search,
  lock: Lock,
  calendar: Calendar,
  cookie: Cookie,
};
const CHIP_ICON: Record<string, typeof Mail> = { net: GaugeIcon, cpu: Cpu };

const anchor = (id: string) => `pn-${id}`;

/** A section's verdict: "2 to fix" or "All good". */
function Pill({ fixes, short = false }: { fixes: number; short?: boolean }) {
  if (!fixes)
    return (
      <span className={`${r.pill} ${r.pillOk}`}>
        {short ? (
          <>
            <Check aria-hidden />
            <span className={s.vh}>All good</span>
          </>
        ) : (
          "All good"
        )}
      </span>
    );
  return (
    <span className={`${r.pill} ${r.pillBad}`}>
      {fixes}
      {short ? <span className={s.vh}> to fix</span> : " to fix"}
    </span>
  );
}

// ---------------------------------------------------------------- actions

function Actions({ d, where }: { d: NextProfile; where: "hero" | "bar" }) {
  const { p, socials } = d;
  const bar = where === "bar";
  const links = bar
    ? []
    : [
        socials.github && {
          href: socials.github,
          label: "GitHub",
          path: GH_PATH,
        },
        socials.linkedin && {
          href: socials.linkedin,
          label: "LinkedIn",
          path: LI_PATH,
        },
        // Two at most, so the actions stay on one line on a phone.
        !(socials.github && socials.linkedin) &&
          socials.x && { href: socials.x, label: "X", path: X_PATH },
      ].filter((l): l is { href: string; label: string; path: string } =>
        Boolean(l),
      );
  return (
    <div
      className={`${s.acts} ${bar ? s.actsBar : s.actsHero}`}
      role="group"
      aria-label="Actions"
    >
      {links.map((l) => (
        <a
          key={l.label}
          className={s.act}
          href={l.href}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={l.label}
          title={l.label}
        >
          <SocialIcon path={l.path} className="h-[17px] w-[17px]" />
        </a>
      ))}
      {p.listed && (
        <>
          <LikeButton
            url={p.url}
            name={p.name}
            hydrate={!bar}
            buttonClassName={`${s.act} ${s.like}`}
          >
            <Heart aria-hidden />
          </LikeButton>
          {/* Bookmark sits beside Like, Share and Visit in the hero and in the bar alike. */}
          <AddToListButton
            url={p.url}
            className={s.listWrap}
            buttonClassName={s.act}
            ariaLabel={`Bookmark ${p.name} in a list`}
          >
            <Bookmark aria-hidden />
          </AddToListButton>
        </>
      )}
      {/* An added site's page is shared too: its owner's way to show it. */}
      <ShareButton
        url={`${SITE_URL}${p.path}`}
        reportOf={p.url}
        title={p.name}
        buttonClassName={s.act}
        ariaLabel="Share"
      >
        <Share2 aria-hidden />
      </ShareButton>
      <a
        className={s.visit}
        href={p.visitUrl}
        target="_blank"
        rel="noopener"
        aria-label="Visit portfolio"
      >
        <span className={s.u}>
          Visit<span className={s.vp}> portfolio</span>
        </span>
        <SquareArrowOutUpRight aria-hidden />
      </a>
    </div>
  );
}

// ---------------------------------------------------------------- the tier

/** Nothing brings the site to the face-offs as it stands: nobody added it, or it was left off the lists or taken off them (lib/profile-next/added.mjs). */
const staysOut = (d: NextProfile) => ["not_added", "left_off", "taken_off"].includes(d.added?.stage ?? "");

/** Under "Not ranked yet": how the site comes to the face-offs, if it does. */
function toFaceoffs(d: NextProfile): string {
  if (d.added?.review === "declined") return "It was not added to the face-offs.";
  if (d.added?.review === "approved")
    return "A person has looked at it. It joins the face-offs with the next daily list update, where its code score puts it.";
  if (staysOut(d)) return "It is not in the face-offs.";
  if (d.added?.stage === "joining") return "It joins the face-offs with the next daily list update.";
  return d.code
    ? "It gets a rank only after a person has looked at it, starting where its code score puts it."
    : "Its code score comes with its first measure; a person then looks at it before it gets a rank.";
}

function Tier({ d }: { d: NextProfile }) {
  const t = d.tier;
  // A site that is not in the face-offs, added through "Add your portfolio" or not: "?", as today's profile shows it.
  if (!t.inFaceoffs) {
    return (
      <div className={s.tierx}>
        <span className={s.tierQ} aria-hidden>
          ?
        </span>
        <div>
          <p className={s.tierK}>Rank</p>
          <p className={s.tierV}>Not ranked yet</p>
        </div>
        <span />
        <a
          className={s.tierInfo}
          href="/grading"
          aria-label="How ranking works"
          title="How ranking works"
        >
          <Info aria-hidden />
        </a>
        <p className={s.tierP}>{toFaceoffs(d)}</p>
        <CodeScore code={d.code} />
      </div>
    );
  }
  const code = <CodeScore code={d.code} letterAbove={Boolean(t.tier)} />;
  const votes = t.votes.toLocaleString("en-US");
  // With tiers shown (RANKING_V2) the letter, as designed; otherwise what today's profile shows: the ELO, printed
  // as it prints it, and its votes. A ranked site whose letter is below the ones shown in public has its ELO here
  // and its tier beside the code score. One whose owner hid the grade shows neither: the ELO says where it stands too.
  const hidden = t.tiersShown && d.p.hideGrade;
  // A place with fewer than PROVISIONAL_BELOW counted votes says so, as the leaderboard explains it (lib/tiers-copy.ts).
  const provisional = isProvisional(t.votes) ? ` Provisional: placed by its code checks until ${PROVISIONAL_BELOW} people's votes have counted.` : "";
  // Its place and the pool it is ranked in, as /top and the portfolio of the day state them.
  const place = t.tier && t.topPct != null && t.of ? `Top ${t.topPct}% of ${t.of.toLocaleString("en-US")} ranked portfolios. ` : "";
  const text = hidden
    ? "Its owner chose not to show where it stands. It stays listed and in the face-offs."
    : t.ranked
      ? place +
        (t.seeded
          ? "Started here from the code measurements; people's votes move it from here."
          : "Placed by people's votes in face-offs; they move it from here.") + provisional
      : t.tiersShown
        ? "Not ranked yet. Its place will come from the code checks of its page; people's votes move it from there."
        : `Every site starts at an ELO of ${BASE_ELO}; it moves as people vote in face-offs.`;
  return (
    <div className={`${s.tierx} ${t.tier ? "" : s.tierElo}`}>
      {t.tier && <EloTierBadge tier={t.tier} size="hero" />}
      <div>
        <p className={s.tierK}>{t.tier || hidden ? "Tier" : "ELO"}</p>
        <p className={s.tierV}>{t.tier ? t.word : hidden ? "Hidden by its owner" : t.elo}</p>
      </div>
      <div className={s.tierVotes}>
        <b>{votes}</b>
        <span>{t.votes === 1 ? "vote so far" : "votes so far"}</span>
      </div>
      <a
        className={s.tierInfo}
        href="/grading"
        aria-label="How ranking works"
        title="How ranking works"
      >
        <Info aria-hidden />
      </a>
      <p className={s.tierP}>{text}</p>
      {code}
    </div>
  );
}

/**
 * The code score under the ELO: the points the saved checks add up to, out of 100 (lib/check-points.mjs), the
 * number a site's rank starts from. Beside it, for a site in the library, the tier the ranking system stored for
 * it (lib/profile-next/code-tier.mjs) and the band its place is in, from "Top 10%" to "Bottom 25%", coloured from
 * good to weak (lib/profile-next/rank-band.mjs), with tiers on or off; not again when the tier block above
 * already shows the letter (RANKING_V2 on). A site outside the library shows the score alone.
 */
function CodeScore({ code, letterAbove = false }: { code: NextProfile["code"]; letterAbove?: boolean }) {
  if (!code) return null;
  const tier = letterAbove ? null : code.tier;
  return (
    <div className={s.code} data-code-score={code.points} data-code-tier={tier?.tier} data-code-estimate={code.estimate ? "" : undefined}>
      <div>
        <p className={s.tierK}>{code.estimate ? "Estimated code score" : "Code score"}</p>
        <p className={s.tierV}>
          {code.estimate && <span className={s.vh}>about </span>}
          {code.points}
          <small> / {code.max}</small>
        </p>
      </div>
      {tier && (
        <div className={s.codeTier}>
          <EloTierBadge tier={tier.tier} size="md" />
          <div>
            <p className={s.tierK}>Tier</p>
            <p className={s.tierV}>
              {tier.band ? (
                <>
                  <span className={s.band} data-rank-band={tier.band.id}>
                    {tier.band.label}
                  </span>
                  {tier.of != null && <small> of {tier.of.toLocaleString("en-US")}</small>}
                </>
              ) : (
                tier.letter
              )}
            </p>
          </div>
        </div>
      )}
      <p className={s.tierP}>
        {code.estimate
          ? "An estimate: the checks that need the browser visit count at the typical value of the listed sites until it is measured."
          : tier
            ? "Points and tier from the automated checks, the same for every site; people's votes will refine the tier."
            : "Points from the automated checks, the same for every site."}
      </p>
    </div>
  );
}

// ---------------------------------------------------------------- First five seconds

/** One device's first screen: the conditions as chips, the pictures when the capture stored them, the biggest text, then the checks. */
function FiveCard({ v }: { v: FiveView }) {
  const Icon = v.id === "desktop" ? Monitor : Smartphone;
  return (
    <div className={r.dev} data-device={v.id}>
      <h3 className={r.devH}>
        <Icon aria-hidden />
        {v.name}
      </h3>
      <ul className={r.cchips} aria-label="How it was loaded">
        {v.chips.map((c) => {
          const ChipIcon =
            c.icon === "screen" ? Icon : (CHIP_ICON[c.icon] ?? Info);
          return (
            <li key={c.text} className={r.cchip}>
              <ChipIcon aria-hidden />
              {c.text}
            </li>
          );
        })}
      </ul>
      {v.pictures.length > 0 && (
        <div
          className={`${r.frames} ${v.pictures.length === 1 ? r.framesOne : ""}`}
        >
          {v.pictures.map((pic) => (
            <figure key={pic.label} className={r.frame}>
              <figcaption>{pic.label}</figcaption>
              {pic.src ? (
                // eslint-disable-next-line @next/next/no-img-element -- the capture's own picture, from the images bucket
                <img src={pic.src} alt={pic.alt} loading="lazy" />
              ) : (
                <div className={r.frameBlank} role="img" aria-label={pic.alt} />
              )}
            </figure>
          ))}
        </div>
      )}
      <p className={`${r.quote}${v.says ? "" : ` ${r.quoteNone}`}`}>
        {v.says ? `“${v.says}”` : "Nothing readable yet"}
      </p>
      <ul className={r.checks}>
        {v.checks.map((c) => (
          <li key={c.id} data-check={c.id}>
            <Status st={c.st} />
            <span>{c.label}</span>
            <b>{c.value}</b>
          </li>
        ))}
      </ul>
      {v.note && <p className={r.note}>{v.note}</p>}
    </div>
  );
}

function FirstFiveBody({
  views,
  notes,
}: {
  views: FiveView[];
  notes: string[];
}) {
  return (
    <>
      <div className={`${r.two}${views.length === 1 ? ` ${r.twoOne}` : ""}`}>
        {views.map((v) => (
          <FiveCard key={v.id} v={v} />
        ))}
      </div>
      {notes.map((n) => (
        <p key={n} className={r.note}>
          {n}
        </p>
      ))}
    </>
  );
}

// ---------------------------------------------------------------- Basics

function ShareImageCard({
  share,
}: {
  share: NonNullable<BasicsData["share"]>;
}) {
  return (
    <div
      className={`${r.sharecard}${share.st === "no" ? ` ${r.bad}` : ""}${share.image ? "" : ` ${r.sharecardBare}`}`}
      data-tile="share"
    >
      {share.image && (
        // eslint-disable-next-line @next/next/no-img-element -- the site's own share image, at its own address
        <img
          src={share.image}
          alt="The site's own share image."
          loading="lazy"
          referrerPolicy="no-referrer"
        />
      )}
      <div>
        <b>
          <Status st={share.st} />
          Share image
        </b>
        <p>{share.text}</p>
      </div>
    </div>
  );
}

/** The end of a folded line's summary: "Details" and an arrow that turns when it is open. */
function More() {
  return (
    <span className={r.discMore}>
      Details
      <ChevronDown aria-hidden />
    </span>
  );
}

function BasicsBody({ data }: { data: BasicsData }) {
  const tiles = (
    <ul className={r.tiles}>
      {data.tiles.map((t) => {
        const Icon = BASICS_ICON[t.icon];
        return (
          <li
            key={t.id}
            className={`${r.tile}${t.st === "no" ? ` ${r.bad}` : ""}`}
            data-tile={t.id}
          >
            {Icon ? (
              <Icon aria-hidden />
            ) : (
              <SocialIcon path={GH_PATH} className="h-[17px] w-[17px]" />
            )}
            <span>{t.label}</span>
            <Status st={t.st} />
          </li>
        );
      })}
    </ul>
  );
  const share = data.share ? <ShareImageCard share={data.share} /> : null;
  return (
    <>
      {/* Failures first: a share image that is missing leads, one that loads follows the tiles. */}
      {data.share?.st === "no" ? (
        <>
          {share}
          {data.tiles.length > 0 && tiles}
        </>
      ) : (
        <>
          {data.tiles.length > 0 && tiles}
          {share}
        </>
      )}
      {/* Exactly what a check saw, folded under its one line: closed to begin with, opened without script. */}
      {data.details.map((d) => (
        <details
          key={d.id}
          className={`${r.disc} ${r.detail}${d.st === "no" ? ` ${r.bad}` : ""}`}
          data-detail={d.id}
        >
          <summary>
            <b>{d.title}</b>
            <More />
          </summary>
          <div className={r.discBody}>
            {d.rows.length > 0 && (
              <dl>
                {d.rows.map((row) => (
                  <div key={`${row.k}${row.v}`}>
                    <dt>{row.k}</dt>
                    <dd>{row.v}</dd>
                  </div>
                ))}
              </dl>
            )}
            {d.text && <p>{d.text}</p>}
          </div>
        </details>
      ))}
    </>
  );
}

// ---------------------------------------------------------------- Projects

const PROJ_CLASS: Record<string, string> = { yes: r.projOk, no: r.bad };

function ProjectsBody({ data }: { data: ProjectsData }) {
  const { links, none, builtWith } = data;
  return (
    <>
      {none && (
        <>
          <div className={r.noproj}>
            <Status st="no" />
            <div>
              <b>{none.title}</b>
              <p>{none.text}</p>
            </div>
          </div>
          {none.notes.map((n) => (
            <p key={n} className={r.note}>
              {n}
            </p>
          ))}
        </>
      )}
      {links && (
        <>
          <div className={r.meter}>
            <p>
              <b>{links.headline}</b>
              {links.bar && <span>{links.bar}</span>}
            </p>
            {links.tested + links.blocked > 0 && (
              <span className={r.bar} aria-hidden>
                {Array.from({ length: links.bad }, (_, i) => (
                  <i key={`b${i}`} className={r.barBad} />
                ))}
                {Array.from({ length: links.blocked }, (_, i) => (
                  <i key={`w${i}`} />
                ))}
                {Array.from({ length: links.ok }, (_, i) => (
                  <i key={`o${i}`} className={r.barOk} />
                ))}
              </span>
            )}
          </div>
          {/* The links themselves, when the capture stored them: each opens in a new tab, and passes no ranking credit. */}
          {links.items && (
            <ul className={r.pgrid}>
              {links.items.map((l) => (
                <li key={l.url}>
                  <a
                    className={`${r.proj} ${PROJ_CLASS[l.st] ?? ""}`}
                    href={l.url}
                    target="_blank"
                    rel="noopener noreferrer nofollow ugc"
                  >
                    <b title={l.name}>{l.name}</b>
                    {l.name !== l.address && (
                      <small title={l.address}>{l.address}</small>
                    )}
                    <span className={r.projSt}>
                      <Status st={l.st} />
                      {l.word}
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          )}
          {links.notes.map((n) => (
            <p key={n} className={r.note}>
              {n}
            </p>
          ))}
        </>
      )}
      {builtWith && (
        <p className={r.built}>
          <span>Built with</span>
          <b>{builtWith}</b>
        </p>
      )}
    </>
  );
}

// ---------------------------------------------------------------- Speed

const RING: Record<string, string> = {
  yes: "var(--color-up)",
  warn: "var(--warn)",
  no: "var(--color-down)",
};

function Ring({ n, label, st }: { n: number; label: string; st: string }) {
  const size = 76;
  const rad = size / 2 - 5;
  const c = 2 * Math.PI * rad;
  return (
    <div className={r.ring}>
      <span className={r.gauge}>
        <svg
          viewBox={`0 0 ${size} ${size}`}
          role="img"
          aria-label={`${label} ${n} of 100`}
        >
          <circle
            cx={size / 2}
            cy={size / 2}
            r={rad}
            fill="none"
            stroke="var(--color-edge)"
            strokeWidth="6"
          />
          <circle
            className={r.arc}
            cx={size / 2}
            cy={size / 2}
            r={rad}
            fill="none"
            stroke={RING[st] ?? RING.warn}
            strokeWidth="6"
            strokeLinecap="round"
            strokeDasharray={`${(c * n) / 100} ${c}`}
            transform={`rotate(-90 ${size / 2} ${size / 2})`}
          />
        </svg>
        <span className={r.gaugeN} aria-hidden>
          {n}
        </span>
      </span>
      <span className={r.ringL}>{label}</span>
    </div>
  );
}

function Findings({ title, items }: { title: string; items: Finding[] }) {
  if (!items.length) return null;
  return (
    <div className={r.finds}>
      <h3>{title}</h3>
      <ul>
        {items.map((f) => {
          const line = (
            <>
              <Status st="warn" />
              <b>
                {f.title}
                {f.savings && <span>{f.savings}</span>}
              </b>
            </>
          );
          // One line each: the finding and what it would save; what to do about it is folded under it.
          return (
            <li key={f.id} data-finding={f.id}>
              {f.tip ? (
                <details className={r.disc}>
                  <summary>
                    {line}
                    <More />
                  </summary>
                  <p className={r.discBody}>{f.tip}</p>
                </details>
              ) : (
                <div className={r.findLine}>{line}</div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

const METRIC_CLASS: Record<string, string> = {
  yes: r.mYes,
  warn: r.mWarn,
  no: r.mNo,
};

/** One device's Lighthouse result: the four rings, the five timings, how it was measured, then what was found. */
function DevicePanel({ d }: { d: Device }) {
  return (
    <>
      <div className={r.rings}>
        {d.scores.map((sc) => (
          <Ring key={sc.key} n={sc.value} label={sc.label} st={sc.st} />
        ))}
      </div>
      {d.metrics.length > 0 && (
        <dl className={r.metrics}>
          {d.metrics.map((m) => (
            <div key={m.id} className={METRIC_CLASS[m.st] ?? ""}>
              <dt>{m.label}</dt>
              <dd>{m.value}</dd>
            </div>
          ))}
        </dl>
      )}
      <p className={r.note}>
        {d.how}
        {d.method ? ` ${d.method}` : ""}{" "}
        <a
          className={r.run}
          href={d.testUrl}
          target="_blank"
          rel="noopener noreferrer"
        >
          Run it{" "}
          <span className={r.nowrap}>
            yourself
            <SquareArrowOutUpRight aria-hidden />
          </span>
        </a>
      </p>
      <Findings title="What slows it down" items={d.slow} />
      <Findings title="Accessibility and search" items={d.access} />
    </>
  );
}

function SpeedBody({ devices }: { devices: Device[] }) {
  if (devices.length === 1) {
    return (
      <>
        <p className={r.onlyDev}>
          {devices[0].name} only: the other device has no stored result yet.
        </p>
        <DevicePanel d={devices[0]} />
      </>
    );
  }
  return (
    <SpeedTabs
      tabs={devices.map((d) => ({
        id: d.id,
        name: d.name,
        panel: <DevicePanel d={d} />,
      }))}
    />
  );
}

// ---------------------------------------------------------------- Design

/** A colour the page may paint with: only "#rrggbb" (the reading's own format). */
const safeHex = (v: unknown) =>
  typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v : null;

/** Whether dark text reads better than light on a colour (its perceived brightness). */
const lightBg = (hex: string) => {
  const v = parseInt(hex.slice(1), 16);
  return (
    (0.299 * (v >> 16) + 0.587 * ((v >> 8) & 255) + 0.114 * (v & 255)) / 255 >
    0.55
  );
};

const pct = (share: number) =>
  share >= 1 ? `${Math.round(share)}%` : "under 1%";

function DesignBody({ data }: { data: DesignData }) {
  const shown = data.colours.filter((c) => safeHex(c.hex));
  const { contrast, theme, motion } = data;
  const fg = safeHex(contrast?.worst?.fg);
  const bg = safeHex(contrast?.worst?.bg);
  return (
    <>
      {shown.length > 0 && (
        <div
          className={r.swatches}
          role="img"
          aria-label={`Main colours: ${shown.map((c) => `${c.hex} ${pct(c.share)}`).join(", ")}`}
        >
          {shown.map((c) => (
            <i
              key={c.hex}
              title={`${c.hex}, ${pct(c.share)}`}
              style={{
                background: c.hex,
                flexGrow: Math.max(c.share, 5),
                color: lightBg(c.hex) ? "#111" : "#fff",
              }}
            >
              {c.share >= 8 ? `${Math.round(c.share)}%` : ""}
            </i>
          ))}
        </div>
      )}
      <div className={r.facts}>
        {contrast && (
          <div
            className={`${r.fact}${contrast.st === "no" ? ` ${r.bad}` : ""}`}
            data-fact="contrast"
          >
            <small>Text contrast</small>
            <div className={r.aaRow}>
              {fg && bg ? (
                <span
                  className={r.aa}
                  style={{ color: fg, background: bg }}
                  role="img"
                  aria-label={`text colour ${fg} on ${bg}`}
                >
                  Aa
                </span>
              ) : (
                <Status st={contrast.st} />
              )}
              <div>
                <b>{contrast.headline}</b>
                {contrast.worst && <p>{contrast.worst.ratio}</p>}
              </div>
            </div>
            {contrast.worst && <p>{contrast.worst.text}</p>}
            {contrast.unchecked && <p>{contrast.unchecked}</p>}
          </div>
        )}
        {theme && (
          <div className={r.fact} data-fact="theme">
            <small>Light or dark</small>
            <div className={r.mode}>
              <span className={theme.dark ? r.modeDark : r.modeLight}>
                {theme.dark ? "Dark" : "Light"}
              </span>
              {theme.other && (
                <span className={theme.dark ? r.modeLight : r.modeDark}>
                  {theme.dark ? "Light" : "Dark"}
                </span>
              )}
            </div>
            {theme.text && <p>{theme.text}</p>}
          </div>
        )}
        {motion && (
          <div className={r.fact} data-fact="motion">
            <small>Motion</small>
            <b>{motion.word}</b>
            <p>{motion.text}</p>
          </div>
        )}
      </div>
    </>
  );
}

// ---------------------------------------------------------------- the report

/** The body for each kind of section (lib/profile-next/report.mjs SECTION_BUILDERS). A new section adds its kind here. */
function SectionBody({ sec }: { sec: Section }) {
  const data = sec.data as Record<string, unknown>;
  if (sec.kind === "first5")
    return (
      <FirstFiveBody
        views={data.views as FiveView[]}
        notes={(data.notes as string[]) ?? []}
      />
    );
  if (sec.kind === "basics")
    return <BasicsBody data={data as unknown as BasicsData} />;
  if (sec.kind === "projects")
    return <ProjectsBody data={data as unknown as ProjectsData} />;
  if (sec.kind === "speed")
    return <SpeedBody devices={data.devices as Device[]} />;
  if (sec.kind === "design")
    return <DesignBody data={data as unknown as DesignData} />;
  return null;
}

function ReportSections({ d, report }: { d: NextProfile; report: Report }) {
  const { sections, ways, checkedOn } = report;
  const nameOf = new Map(sections.map((x) => [x.id, x.name]));
  const cards: WayCard[] = ways.map((w) => ({
    id: w.id,
    section: w.section,
    sectionName: nameOf.get(w.section) ?? "",
    title: w.title,
    detail: w.detail,
    prompt: w.prompt,
    scores: w.scores,
  }));
  const method = (
    <p className={r.method}>
      {checkedOn ? `Checked ${checkedOn} by code` : "Checked by code"}, the same
      checks for every site.{" "}
      <span className={r.nowrap}>
        <a className={r.methodA} href="/grading">
          How we check
        </a>
        {" · "}
        <CheckAgain url={d.p.url} enabled={d.recheck} claimHref={d.claimsInline ? "#pn-claim" : undefined} />
      </span>
    </p>
  );
  return (
    <>
      <section
        className={`${r.panel} ${r.ways}`}
        id={anchor("top")}
        aria-labelledby="pn-ways-h"
      >
        <Ways
          ways={cards}
          url={report.url}
          checkedOn={checkedOn}
          method={method}
          none={noWaysWords(sections)}
        />
        {/* Phones: a button per section. Wide screens have the table of contents instead. */}
        <nav className={r.jump} aria-label="Sections">
          {sections.map((sec) => {
            const Icon = SECTION_ICON[sec.id] ?? ClipboardCheck;
            return (
              <TileLink
                key={sec.id}
                target={anchor(sec.id)}
                className={r.jumpA}
              >
                <span className={`${r.jumpIc} ${r[`ink-${sec.id}`] ?? ""}`}>
                  <Icon aria-hidden />
                </span>
                <b>{sec.name}</b>
                <Pill fixes={sec.fixes} short />
              </TileLink>
            );
          })}
        </nav>
      </section>
      {sections.map((sec) => {
        const Icon = SECTION_ICON[sec.id] ?? ClipboardCheck;
        return (
          <section
            key={sec.id}
            className={`${r.panel} ${r.sec}`}
            id={anchor(sec.id)}
            aria-labelledby={`${anchor(sec.id)}-h`}
            data-section={sec.id}
          >
            <div className={r.sh}>
              <span className={`${r.shIc} ${r[`ink-${sec.id}`] ?? ""}`}>
                <Icon aria-hidden />
              </span>
              <h2 className={r.shH} id={`${anchor(sec.id)}-h`}>
                {sec.name}
                {SECTION_SUB[sec.id] && <small>{SECTION_SUB[sec.id]}</small>}
              </h2>
              <Pill fixes={sec.fixes} />
            </div>
            <div className={r.sb}>
              <SectionBody sec={sec} />
            </div>
          </section>
        );
      })}
    </>
  );
}

// ---------------------------------------------------------------- share and claim

/**
 * "Share this profile" with PortfolioRank's own card and "Share the portfolio" with the site's own share image,
 * side by side, and Claim under them. Share posts the current profile's address, whose share image is not this
 * card yet: nothing here promises what a posted link shows.
 */
function ShareAndClaim({
  d,
  cardImage,
}: {
  d: NextProfile;
  cardImage: string;
}) {
  const { p, tier, own } = d;
  return (
    <section
      className={`${r.panel} ${r.sec}`}
      id={anchor("share")}
      aria-label="Share and claim"
    >
      <div className={r.shares}>
        <div className={r.shareCol}>
          <figure className={r.og}>
            {/* eslint-disable-next-line @next/next/no-img-element -- the card is our own generated PNG */}
            <img
              src={cardImage}
              width={1200}
              height={630}
              alt={`A card for ${p.name}${tier.tier ? `: tier ${tier.letter}, ${tier.word}` : ""}, with a picture of the site`}
              loading="lazy"
            />
            <figcaption>
              <small>{SITE_HOST}</small>
              <b>{p.name} on PortfolioRank</b>
            </figcaption>
          </figure>
          <h2 className={r.shareH}>Share this profile</h2>
          <p className={r.shareP}>
            Its page on PortfolioRank, with PortfolioRank&apos;s card.
          </p>
          <ShareButton
            url={`${SITE_URL}${p.path}`}
            reportOf={p.url}
            title={p.name}
            buttonClassName={`${s.ctaShare} ${r.shareMain}`}
          >
            <Share2 aria-hidden />
            Share profile
          </ShareButton>
        </div>
        <div className={r.shareCol}>
          <figure className={r.og}>
            {own.image ? (
              // eslint-disable-next-line @next/next/no-img-element -- the site's own share image, at its own address
              <img
                src={own.image}
                alt={`${p.domain}'s own share image`}
                loading="lazy"
                referrerPolicy="no-referrer"
              />
            ) : (
              <div className={r.ogNone}>
                <ImageIcon aria-hidden />
                No share image
              </div>
            )}
            <figcaption>
              <small>{p.domain}</small>
              <b>{own.title}</b>
            </figcaption>
          </figure>
          <h2 className={r.shareH}>Share the portfolio</h2>
          <p className={r.shareP}>Their own site, with their own card.</p>
          <ShareButton
            url={p.visitUrl}
            title={p.name}
            buttonClassName={s.ctaShare}
          >
            <Share2 aria-hidden />
            Share portfolio
          </ShareButton>
        </div>
      </div>
      {d.claimsInline ? (
        // CLAIMS_ENABLED: the whole claim, and then the owner's tools, right here.
        <ClaimPanel
          url={p.url}
          domain={p.domain}
          can={d.claim.can}
          steps={d.claim.steps}
          recheck={d.recheck}
        />
      ) : (
        <div className={r.claimrow}>
          <div>
            <h2 className={r.shareH}>Is this your portfolio?</h2>
            <p className={r.shareP}>{d.claim.can}</p>
            <p className={r.claimSteps}>{d.claim.steps}</p>
          </div>
          <a
            className={s.ctaClaim}
            href={`/claim?url=${encodeURIComponent(p.url)}`}
          >
            <ShieldCheck aria-hidden />
            Claim
          </a>
        </div>
      )}
      {ROUTES.add && (
        <div className={r.claimrow}>
          <div>
            <h2 className={r.shareH}>Have a portfolio of your own?</h2>
            <p className={r.shareP}>Add it for free: the same checks, a page like this one, and a place in the face-offs.</p>
          </div>
          <a className={s.ctaShare} href={ROUTES.add}>
            <Plus aria-hidden />
            Add yours
          </a>
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- the page

export function ProfileNext({
  d,
  cardImage,
}: {
  d: NextProfile;
  cardImage: string;
}) {
  const { p, tier, shots, report } = d;
  const role = p.tagline;
  const shown = report && report.sections.length > 0 ? report : null;
  // Each entry with the icon its section's heading has, in the section's own colour.
  const toc: TocItem[] = shown
    ? [
        {
          id: anchor("top"),
          label: "Ways to improve",
          icon: <ListChecks aria-hidden />,
        },
        ...shown.sections.map((sec) => {
          const Icon = SECTION_ICON[sec.id] ?? ClipboardCheck;
          return {
            id: anchor(sec.id),
            label: sec.name,
            icon: <Icon aria-hidden />,
            ink: r[`ink-${sec.id}`],
          };
        }),
        { id: anchor("share"), label: "Share", icon: <Share2 aria-hidden /> },
      ]
    : [];
  return (
    <div id={ROOT_ID} className={s.root}>
      <FloatingBar rootId={ROOT_ID} heroId={HERO_ID}>
        <span
          className={s.pbarThumb}
          style={{ backgroundImage: `url("${shots.thumb}")` }}
        />
        <span className={s.pbarN}>
          <span className={s.pbarR1}>
            {tier.tier && <EloTierBadge tier={tier.tier} size="xs" />}
            <b>{p.name}</b>
          </span>
          <small>
            {role ? (
              <>
                {role}
                <span className={s.pbarAddr}> · {p.domain}</span>
              </>
            ) : (
              p.domain
            )}
          </small>
        </span>
        <Actions d={d} where="bar" />
      </FloatingBar>
      <div className={s.prof}>
        <div className={`${r.layout}${shown ? "" : ` ${r.layoutBare}`}`}>
          {shown && <Toc items={toc} />}
          <div className={r.main}>
            <section className={s.hero} id={HERO_ID} aria-labelledby="pn-name">
              <div
                className={s.heroBg}
                aria-hidden
                style={{ backgroundImage: `url("${shots.thumb}")` }}
              />
              <div className={s.heroId}>
                <h1 className={s.name} id="pn-name">
                  {p.name}
                </h1>
                {role && <p className={s.role}>{role}</p>}
                <a
                  className={s.addr}
                  href={p.visitUrl}
                  target="_blank"
                  rel="noopener"
                  title={p.domain}
                >
                  <span>{p.domain}</span>
                  <SquareArrowOutUpRight className={s.icS} aria-hidden />
                </a>
                <Tier d={d} />
                <Actions d={d} where="hero" />
              </div>
              <div className={s.heroShot}>
                <Shots
                  desktop={shots.desktop}
                  phone={shots.phone}
                  domain={p.domain}
                  url={p.url}
                />
              </div>
            </section>
            {d.added && <AddedSteps added={d.added} url={p.removing ? null : p.url} />}
            {shown ? (
              <ReportSections d={d} report={shown} />
            ) : (
              <p className={s.hidden}>
                {p.hideGrade
                  ? "The owner of this portfolio chose to hide its report."
                  : staysOut(d)
                    ? "No measurements of this site are saved."
                    : "No measurements of this site are saved yet. They are taken when the site is captured."}
              </p>
            )}
            <ShareAndClaim d={d} cardImage={cardImage} />
          </div>
          <Rail />
        </div>
      </div>
    </div>
  );
}
