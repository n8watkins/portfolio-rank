import type React from "react";
import { ArrowDown, ArrowUp, Minus, Trophy } from "lucide-react";
import { medalFor } from "@/lib/ranking/places.mjs";

// Small marks shared by the leaderboard, reports, cards and Play.

export const TIER_STYLE: Record<string, string> = {
  S: "bg-fill text-on-fill",
  A: "bg-accent-soft text-accent ring-1 ring-inset ring-accent/25",
  B: "bg-raised text-ink ring-1 ring-inset ring-edge-strong",
  C: "bg-raised text-ink ring-1 ring-inset ring-edge",
  D: "bg-raised text-mute ring-1 ring-inset ring-edge",
};

/** A grade tier (S to D) as a square badge. */
export function TierBadge({ tier, size = "md" }: { tier: string; size?: "md" | "lg" }) {
  const s = size === "lg" ? "h-16 w-16 rounded-2xl text-3xl" : "h-8 w-8 rounded-lg text-sm";
  return (
    <span role="img" aria-label={`Tier ${tier}`} className={`grid shrink-0 place-items-center font-bold ${s} ${TIER_STYLE[tier] ?? TIER_STYLE.C}`}>
      <span aria-hidden>{tier}</span>
    </span>
  );
}

const MEDAL: Record<string, { name: string; ring: string; fill: string }> = {
  gold: { name: "Gold", ring: "#e9b949", fill: "linear-gradient(145deg, #fde68a, #e9b949 55%, #b7861c)" },
  silver: { name: "Silver", ring: "#b9bec8", fill: "linear-gradient(145deg, #f4f5f7, #c3c8d1 55%, #8d94a1)" },
  bronze: { name: "Bronze", ring: "#c48a5c", fill: "linear-gradient(145deg, #f3c9a4, #c48a5c 55%, #8f5a33)" },
};

/**
 * The first three places get a gold, silver or bronze medal, one each; the
 * rest a plain number ("=4" when tied). `place` is the row's position in the
 * board's order (lib/ranking/places.mjs) and defaults to `rank` where ranks
 * are never shared; `rank` is the number shown, which tied rows share. A
 * shared rank without its own `place` (the ranked board's ties: the same
 * rating and code score) gets no medal, as no one of the tie is ahead.
 */
export function RankBadge({ rank, place, tied, size = "md" }: { rank: number; place?: number; tied?: boolean; size?: "md" | "lg" }) {
  const medal = place != null ? medalFor(place) : tied ? null : medalFor(rank);
  const m = medal ? MEDAL[medal] : null;
  if (!m) return <span className="text-sm font-bold tabular-nums text-mute">{tied ? `=${rank}` : rank}</span>;
  const s = size === "lg" ? "h-10 w-10" : "h-8 w-8";
  return (
    <span
      className={`inline-grid shrink-0 place-items-center rounded-full ${s}`}
      style={{ background: m.fill, boxShadow: `0 0 0 2px var(--color-card), 0 0 0 3.5px ${m.ring}, 0 6px 14px -4px ${m.ring}` }}
      role="img"
      aria-label={`${m.name} trophy, rank ${tied ? "=" : ""}${rank}`}
      title={`#${rank}`}
    >
      <Trophy className={size === "lg" ? "h-5 w-5" : "h-4 w-4"} style={{ color: "#2a1d06" }} strokeWidth={2.2} aria-hidden />
    </span>
  );
}

/** Rank movement: green up, red down, a dash for no change. */
export function Movement({ move, period = "this week", className = "" }: { move: number; period?: string; className?: string }) {
  if (move === 0)
    return (
      <span role="img" className={`inline-flex items-center text-mute ${className}`} aria-label={`No change ${period}`}>
        <Minus className="h-3.5 w-3.5" aria-hidden />
      </span>
    );
  const up = move > 0;
  const Icon = up ? ArrowUp : ArrowDown;
  return (
    <span
      role="img"
      className={`inline-flex items-center gap-0.5 text-xs font-semibold tabular-nums ${up ? "text-up" : "text-down"} ${className}`}
      aria-label={`${up ? "Up" : "Down"} ${Math.abs(move)} ${period}`}
    >
      <Icon className="h-3.5 w-3.5" aria-hidden />
      <span aria-hidden>{Math.abs(move)}</span>
    </span>
  );
}

// ---------------------------------------------------------------------------
// Tiers by ELO (lib/tiers.mjs, RANKING_V2 only): the full ladder SSS, S+ ... D,
// with a typeset plus or minus. TierBadge above stays exactly as it is for
// Gemini's letters while RANKING_V2 is off.
// ---------------------------------------------------------------------------

/** The tile of each letter family; SSS and S+ add a frame (ELO_TIER_FRAME). A, the top 30%, gets a strong gold ring. */
const ELO_TIER_STYLE: Record<string, string> = {
  SSS: "text-[#2a1d06]",
  S: "bg-fill text-on-fill",
  A: "bg-accent-soft text-accent ring-2 ring-inset ring-accent/80 shadow-[0_4px_14px_-6px_var(--color-accent)]",
  B: "bg-raised text-ink ring-1 ring-inset ring-edge-strong",
  C: "bg-raised text-ink ring-1 ring-inset ring-edge",
  D: "bg-raised text-mute ring-1 ring-inset ring-edge",
};

const ELO_TIER_FRAME: Record<string, React.CSSProperties> = {
  SSS: {
    background: "linear-gradient(145deg, #fde68a, #e9b949 55%, #b7861c)",
    boxShadow: "0 0 0 2px var(--color-card), 0 0 0 3.5px #e9b949, 0 6px 16px -6px rgba(233, 185, 73, 0.75)",
  },
  "S+": { boxShadow: "0 0 0 2px var(--color-card), 0 0 0 3.5px var(--color-fill)" },
};

const ELO_SIZE = {
  xs: { box: "h-7 w-7 rounded-lg", letter: "text-sm", sss: "text-[9.5px] tracking-tighter" },
  md: { box: "h-8 w-8 rounded-lg", letter: "text-sm", sss: "text-[11px] tracking-tighter" },
  hero: { box: "h-12 w-12 rounded-[13px]", letter: "text-2xl", sss: "text-sm tracking-tight" },
  lg: { box: "h-16 w-16 rounded-2xl", letter: "text-3xl", sss: "text-xl tracking-tight" },
} as const;

const MOD_NAME: Record<string, string> = { "+": "plus", "-": "minus" };

/** A tier by ELO (SSS, S+ ... D) as a square badge: the letter with a typeset plus or minus beside it (a real minus sign). */
export function EloTierBadge({ tier, size = "md" }: { tier: string; size?: keyof typeof ELO_SIZE }) {
  const z = ELO_SIZE[size];
  const family = tier === "SSS" ? "S" : tier[0];
  const mod = tier !== "SSS" && tier.length === 2 ? tier[1] : "";
  const look = tier === "SSS" ? ELO_TIER_STYLE.SSS : (ELO_TIER_STYLE[family] ?? ELO_TIER_STYLE.C);
  return (
    <span
      role="img"
      aria-label={`Tier ${tier === "SSS" ? "SSS" : family}${mod ? ` ${MOD_NAME[mod]}` : ""}`}
      title={`Tier ${tier.replace(/-$/, "−")}`}
      className={`grid shrink-0 place-items-center font-bold leading-none ${z.box} ${look}`}
      style={ELO_TIER_FRAME[tier]}
    >
      {tier === "SSS" ? (
        <span aria-hidden className={z.sss}>
          SSS
        </span>
      ) : (
        <span aria-hidden className={`inline-flex items-center ${z.letter}`}>
          {family}
          {mod && <span className="-translate-y-[0.06em] pl-[0.03em] text-[0.8em]">{mod === "+" ? "+" : "−"}</span>}
        </span>
      )}
    </span>
  );
}

/**
 * A report's letter: Gemini's grade drawn exactly as TierBadge while
 * RANKING_V2 is off; with tiers by ELO (`elo`), the tier by ELO
 * (EloTierBadge), or a blank square that says "No tier" when there is none.
 */
export function LetterBadge({ tier, elo = false, size = "md" }: { tier: string | null | undefined; elo?: boolean; size?: "md" | "lg" }) {
  if (!elo) return <TierBadge tier={tier ?? ""} size={size} />;
  if (tier) return <EloTierBadge tier={tier} size={size} />;
  const s = size === "lg" ? "h-16 w-16 rounded-2xl" : "h-8 w-8 rounded-lg";
  return <span role="img" aria-label="No tier" className={`shrink-0 ring-1 ring-inset ring-edge ${s}`} />;
}
