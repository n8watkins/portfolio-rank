import { cache } from "react";
import { db } from "@/lib/db";
import type { Profile } from "@/lib/profile";
import { loadPublicProfile } from "./public";
import { freshFactsFor } from "@/lib/fresh-facts.mjs";
import { loadCodeChecks, loadProfileTier } from "@/lib/tiers-view";
import { formatPoints } from "@/lib/check-points.mjs";
import { peekTierMeta } from "@/lib/tiers-db.mjs";
import { codeTier } from "./code-tier.mjs";
import { rankBand, type RankBand } from "./rank-band.mjs";
import { TIER_LADDER, tierLabel } from "@/lib/tiers.mjs";
import { fullPagePreview, heroOf, mobileOf, mshotsUrl, shotBases } from "@/lib/shots";
import { hasPhoneFrame } from "@/lib/shot-url";
import { claimsEnabled, codeClaimsEnabled } from "@/lib/claims/flag.mjs";
import { psiKey } from "@/lib/tools/keys";
import { profileReport, shareImageUrl } from "./report.mjs";
import { claimCopy } from "./claim-copy.mjs";
import { addedState, type AddedState } from "./added.mjs";
import { addedReview } from "@/lib/reviews/added.mjs";
import { exclusionFor } from "@/lib/tools/server";

// Everything the profile (app/p/[slug]) shows, read once per
// render (React cache: the page and its metadata share one load): the profile
// (lib/profile.ts), its tier and votes, the pictures of the site, the report
// made from the saved checks (./report.mjs) and what claiming offers
// (./claim-copy.mjs). Nothing here names who is looking, so the page is
// cached at the edge per site.

/** One picture of the site for the screenshots: a tall full-page image that pans, or the top screenful (a still). */
export type ShotView = {
  src: string;
  width: number;
  height: number;
  tall: boolean;
  /** The site's own share image standing in for a capture not taken yet (an added site): not a screenshot. */
  share?: boolean;
};

export type NextTier = {
  /**
   * The tier letter as shown (a real minus sign), or null: tiers are not shown (RANKING_V2 off), the site has none, or
   * its letter is below the ones shown in public (lib/tiers.mjs PUBLIC_THROUGH). `ranked` tells the last two apart.
   */
  letter: string | null;
  /** The tier (SSS, S+ ... C-), which picks the badge. */
  tier: string | null;
  /** "Strong", "Solid"... */
  word: string | null;
  votes: number;
  elo: number;
  /** The starting rank came from the code measurements. */
  seeded: boolean;
  /** Tiers by ELO are shown at all (RANKING_V2). */
  tiersShown: boolean;
  /** With tiers shown, the site has a place in the ranking, whether or not its letter is shown; false when its owner hid the grade. */
  ranked: boolean;
  /** With tiers shown, its place as a top percentage and the portfolios ranked, as /top counts them; else null. */
  topPct: number | null;
  of: number | null;
  /** The site is in the face-offs (listed); an added site that is not shows "?" as today's profile does. */
  inFaceoffs: boolean;
};

/**
 * The code score: the points the saved checks add up to, as shown everywhere (lib/check-points.mjs formatPoints:
 * one decimal when not whole, never rounded up to the maximum), out of `max`. The same number today's profile shows.
 */
export type CodeScore = {
  points: string;
  max: number;
  /**
   * The tier the ranking system stored for the site (./code-tier.mjs: tier_ratings.tier), shown with tiers on or off,
   * and the band its place falls in among the `of` ranked sites of the daily meta (./rank-band.mjs; null before the
   * first daily run); null for a site outside the library.
   */
  tier: { tier: string; letter: string; band: RankBand | null; of: number | null } | null;
  /**
   * An added site not captured yet: the items only a capture measures count at the library's typical value
   * (lib/check-points.mjs), so the score is shown as an estimate.
   */
  estimate?: boolean;
};

export type NextProfile = {
  p: Profile;
  tier: NextTier;
  /** Null when nothing was measured or the owner hid the grade. */
  code: CodeScore | null;
  shots: { desktop: ShotView; phone: ShotView | null; thumb: string };
  socials: { github: string | null; linkedin: string | null; x: string | null };
  own: { image: string | null; title: string };
  report: ReturnType<typeof profileReport> | null;
  claim: ReturnType<typeof claimCopy>;
  /** CLAIMS_ENABLED: the claim runs on the profile (components/profile-next/ClaimPanel.tsx). */
  claimsInline: boolean;
  recheck: boolean;
  /** A site that is not listed: how far it is, added by someone or not (./added.mjs); null for a listed site. */
  added: AddedState | null;
  /** The owner hid the grade from everyone else. Read without `includeHidden`, the grade fields above are then empty. */
  hiddenByOwner: boolean;
};

/** What the code score is out of (lib/check-points.mjs CHECK_POINTS add up to it). */
const CODE_MAX = 100;

const parse = (v: unknown): Record<string, unknown> | null => {
  if (v == null || v === "") return null;
  if (typeof v === "object") return v as Record<string, unknown>;
  try {
    const o = JSON.parse(String(v));
    return o && typeof o === "object" ? o : null;
  } catch {
    return null;
  }
};

/** An https profile link scraped from the page, or null (a javascript: or http: link is never shown). */
const httpsLink = (v: unknown) => (typeof v === "string" && /^https:\/\//i.test(v) ? v : null);

/** A saved result and when it was saved (the cache row's `at`, ms), as lib/cache.ts stores it. */
type Saved = { v: Record<string, unknown> | null; at: number | null };

/**
 * `includeHidden` reads a grade the owner hid as if it were shown. Only the
 * report download passes it, and only after proving the requester is the
 * site's verified owner (app/report/print/route.ts); every page leaves it off,
 * so nobody else ever sees a hidden grade. (A boolean, not an options object,
 * so React's `cache` keys the two reads apart.)
 */
export const loadNextProfile = cache(async (url: string, includeHidden: boolean = false): Promise<NextProfile | null> => {
  const loaded = await loadPublicProfile(url);
  if (!loaded) return null;
  // `p.hideGrade` drives every read below; the owner's own report reads past it, and the flag is kept in `hiddenByOwner`.
  const p = includeHidden && loaded.hideGrade ? { ...loaded, hideGrade: false } : loaded;
  const client = db();
  const [row, rows, bases, full, review] = await Promise.all([
    client.execute({ sql: "SELECT ai_rubric, facts, shot_key, status, retry_at FROM portfolios WHERE url = ?", args: [url] }).then((r) => r.rows[0]),
    client
      .execute({ sql: "SELECT k, v, at FROM cache WHERE k IN (?, ?, ?)", args: [`inspect:${url}`, psiKey("mobile", url), psiKey("desktop", url)] })
      .then((r) => r.rows),
    shotBases([url]),
    fullPagePreview(url).catch(() => null),
    // An added site's place in the owner's review (pipeline/added.mjs); a listed site has none to read.
    p.listed ? null : addedReview(client, url),
  ]);
  const saved = (k: string): Saved => {
    const r = rows.find((x) => String(x.k) === k);
    return r ? { v: parse(r.v), at: Number.isFinite(Number(r.at)) ? Number(r.at) : null } : { v: null, at: null };
  };
  const grade = p.hideGrade ? null : parse(row?.ai_rubric);
  // The daily tier meta (one row), shared by the code score's medians and the stored tier's place.
  const [t, meta] = await Promise.all([loadProfileTier(url, row?.ai_rubric ?? null, p.hideGrade), peekTierMeta(client)]);
  // The code score is shown with tiers on or off: the tier's own copy when tiers are shown, else made now (two reads by key).
  // Beside it, the tier the ranking system stored for the site (one read by key), with tiers on or off.
  const [check, stored] = await Promise.all([
    t ? t.check : loadCodeChecks(url, row?.ai_rubric ?? null, p.hideGrade, meta).then((c) => c?.check ?? null),
    p.hideGrade ? null : codeTier(client, url, meta),
  ]);
  const code: CodeScore | null =
    check && Number.isFinite(check.total)
      ? {
          points: formatPoints(check.total, CODE_MAX),
          max: CODE_MAX,
          tier: stored ? { tier: stored.tier, letter: tierLabel(stored.tier), band: rankBand(stored.place, stored.of), of: stored.of } : null,
        }
      : null;

  // The newest measured facts when they are at least as new a measuring version as the grade's copy (lib/fresh-facts.mjs);
  // an added site's from its free checks.
  const facts = freshFactsFor(grade, row?.facts) ?? parse(grade?.facts) ?? parse(row?.facts) ?? (p.saved.quick?.ok ? parse(p.saved.quick.facts) : null);
  const inspect = saved(`inspect:${url}`);
  const psi = saved(psiKey("mobile", url));
  const psiDesktop = saved(psiKey("desktop", url));
  // The first five seconds and the design readings come from the newest capture's own facts (a grade's copy of the facts may predate them).
  const captured = parse(row?.facts);
  const firstFive = captured?.first_five ?? null;
  const design = captured?.design ?? null;
  // Where the capture's own pictures are served from (the first five seconds' pictures): the images bucket, under the site's key.
  const imagesBase = String(process.env.IMAGES_BASE_URL ?? "").replace(/\/+$/, "");
  const picturesBase = imagesBase && row?.shot_key ? `${imagesBase}/${String(row.shot_key)}` : null;
  const report = p.hideGrade
    ? null
    : profileReport({ url, inspect: inspect.v, facts, psi: psi.v, psiDesktop: psiDesktop.v, firstFive, design, inspectAt: inspect.at, psiAt: psi.at, psiDesktopAt: psiDesktop.at, picturesBase });

  const base = bases.get(url);
  const ins = inspect.v?.ok === true ? inspect.v : null;
  const ownImage = ins?.ogImageLoads === true ? shareImageUrl(ins.ogImage, ins.finalUrl ?? url) : null;
  // Before its first capture (an added site), the site's own share image when it loads, as a posted link shows it;
  // else mShots' picture of the page.
  const desktop: ShotView = full
    ? { src: full.desktop.src, width: full.desktop.width, height: full.desktop.height, tall: full.desktop.height > full.desktop.topHeight }
    : base
      ? { src: heroOf(base), width: 1440, height: 900, tall: false }
      : ownImage
        ? { src: ownImage, width: 1200, height: 630, tall: false, share: true }
        : { src: mshotsUrl(url, 1200), width: 1440, height: 900, tall: false };
  // A capture whose phone view was missing has no phone picture (lib/shot-url.ts): the laptop alone, never a broken image.
  const phone: ShotView | null = full
    ? full.phone
      ? { src: full.phone.src, width: full.phone.width, height: full.phone.height, tall: full.phone.height > full.phone.topHeight }
      : null
    : base && hasPhoneFrame(base)
      ? { src: mobileOf(base), width: 390, height: 844, tall: false }
      : null;

  const ladder = t?.shown ? TIER_LADDER.find((x) => x.tier === t.shown) : null;
  const goodAt = (r: { ok?: unknown; at: number } | null) => (r?.ok ? r.at : null);
  const hasCapture = Boolean(row?.shot_key && String(row.status ?? "") === "live");
  // A site we took off the lists is refused by /add, and no list update brings it: neither is said of it.
  const forAdd = p.forAdd !== "added" && !p.listed && exclusionFor(url) ? "taken_off" : (p.forAdd ?? undefined);
  const added = addedState({
    listed: Boolean(p.listed),
    forAdd,
    captured: hasCapture,
    failedUntil: row && String(row.status ?? "") !== "live" && row.retry_at != null ? String(row.retry_at) : null,
    review,
    addedAt: p.addedAt,
    checkedAt: {
      quick: goodAt(p.saved.quick),
      share: goodAt(p.saved.share),
      inspect: ins ? inspect.at : null,
      mobile: goodAt(p.saved.mobile),
      desktop: goodAt(p.saved.desktop),
    },
  });
  return {
    p,
    tier: {
      letter: t?.shown ? tierLabel(t.shown) : null,
      tier: t?.shown ?? null,
      word: ladder?.name ?? null,
      // With tiers shown (RANKING_V2) the tier's real votes; otherwise the ELO and votes today's profile shows (the ratings row).
      votes: t ? t.votes : p.standing.faceoffs,
      elo: t ? t.elo : p.standing.elo,
      seeded: Boolean(t?.seeded),
      tiersShown: t != null,
      ranked: Boolean(t?.hasTier),
      topPct: t?.shown ? t.top : null,
      of: t?.shown ? t.of : null,
      // A site added through "Add your portfolio" is not in the face-offs until the owner OKs it and it is listed.
      inFaceoffs: Boolean(p.listed),
    },
    // Before an unlisted site's first capture its score counts the unmeasured items at the library's typical value: an estimate.
    code: code && added && !hasCapture ? { ...code, estimate: true } : code,
    shots: { desktop, phone, thumb: full ? full.desktop.thumb : desktop.src },
    socials: ins ? { github: httpsLink(ins.githubUrl), linkedin: httpsLink(ins.linkedinUrl), x: httpsLink(ins.xUrl) } : { github: null, linkedin: null, x: null },
    // The site's own share card, as a posted link to it shows: its share image (only one that loads, over https) and its title.
    own: {
      image: ownImage,
      title: [ins?.ogTitle, ins?.title].map((v) => (typeof v === "string" ? v.trim() : "")).find(Boolean) ?? p.name,
    },
    report,
    claim: claimCopy({ code: codeClaimsEnabled(), inline: claimsEnabled() }),
    // CLAIMS_ENABLED: the claim runs on the profile itself (./ClaimPanel.tsx) instead of a link to /claim.
    claimsInline: claimsEnabled(),
    // "Check again" is the verified owner's re-check (app/api/recheck), which exists only with claims by code on.
    recheck: codeClaimsEnabled(),
    added,
    hiddenByOwner: loaded.hideGrade,
  };
});
