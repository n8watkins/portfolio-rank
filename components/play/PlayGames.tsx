"use client";

import { Badges, type BadgeDef } from "@/components/me/Badges";
import { FaceOff } from "@/components/play/FaceOff";
import { GuessPercentile } from "@/components/play/GuessPercentile";
import { useBadgeToasts } from "@/components/play/BadgeToasts";
import { useClientSession } from "@/lib/session-client";

/** The game in play, with the "Badge earned" toast (GAMES_V2 only). */
export function PlayGames({ mode, games, quizId, intro, badges }: { mode: "faceoff" | "guess" | "badges"; games: boolean; quizId: string | null; intro: boolean; badges: BadgeDef[] }) {
  const session = useClientSession();
  const { check, toast } = useBadgeToasts(games, session === null, mode === "faceoff");
  return (
    <>
      {mode === "badges" && games ? (
        <Badges defs={badges} expanded />
      ) : mode === "guess" && games ? (
        <GuessPercentile quizId={quizId} guest={session === null} onBadgeCheck={check} />
      ) : (
        <>
          <h2 className="mb-3 text-xl font-bold tracking-tight sm:mb-5 sm:text-2xl md:[@media(max-height:960px)]:mb-3">Which one would you hire from?</h2>
          <FaceOff games={games} intro={intro} onBadgeCheck={check} />
        </>
      )}
      {toast}
    </>
  );
}
