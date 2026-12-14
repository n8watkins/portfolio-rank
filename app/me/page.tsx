import type { Metadata } from "next";
import { Plus, Sparkles, Swords } from "lucide-react";
import { Badges } from "@/components/me/Badges";
import { EmptyState } from "@/components/ui/EmptyState";
import { btnPrimary, btnSecondary } from "@/components/ui/styles";
import { BADGES } from "@/lib/games/badges.mjs";
import { gamesEnabled } from "@/lib/games/server";
import { ROUTES } from "@/lib/nav";

// The visitor's own page. It showed their "Grade my portfolio" report until
// the old visitor grader was retired (owner, 2026-12-13); what is left is the
// way in (add a portfolio, or vote) and, while the games are on, the badges.
// Personal, so rendered per visit and never indexed.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Your portfolio - PortfolioRank", robots: { index: false } };

function Narrow({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto flex w-full max-w-2xl flex-col gap-5 px-4 py-10 sm:px-6 sm:py-14">{children}</div>;
}

export default function MePage() {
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
      {gamesEnabled() && (
        <Badges defs={(BADGES as { id: string; name: string; how: string; hue: number; target: number; counter: string }[]).map(({ id, name, how, hue, target, counter }) => ({ id, name, how, hue, target, counter }))} />
      )}
    </Narrow>
  );
}
