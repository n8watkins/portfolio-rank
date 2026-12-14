"use client";

import { useEffect, useState } from "react";
import { ArrowRight, Award } from "lucide-react";

/**
 * "Your badges: 5 of 18", a small line on /me that links to the Badges tab
 * on Play (GAMES_V2). The count fills in from /api/badges; the line is there
 * at once, so nothing moves.
 */
export function BadgesLink({ href }: { href: string }) {
  const [count, setCount] = useState<{ earned: number; of: number } | null>(null);
  useEffect(() => {
    let alive = true;
    fetch("/api/badges", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((b: { badges: { earned: boolean }[] } | null) => {
        if (alive && b) setCount({ earned: b.badges.filter((x) => x.earned).length, of: b.badges.length });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  return (
    <a href={href} className="card card-hover group flex min-h-14 items-center gap-3 px-4 py-3 text-sm font-semibold">
      <Award className="h-4 w-4 shrink-0 text-mute" aria-hidden />
      <span className="min-w-0 flex-1">
        Your badges
        <span className="ml-2 font-normal text-mute tabular-nums">{count ? `${count.earned} of ${count.of}` : " "}</span>
      </span>
      <ArrowRight className="nudge h-4 w-4 shrink-0 text-accent" aria-hidden />
    </a>
  );
}
