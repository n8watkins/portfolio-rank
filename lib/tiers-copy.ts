import { AI_VOTE_WEIGHT } from "@/lib/tiers.mjs";

// The sentences pages use for what AI votes still count, in one place so
// every page says the same true thing (RANKING.md "What a vote does").
//
// No AI vote is cast any more: the AI judge that voted in face-offs was
// removed on 2026-11-21 (its last vote is from 2026-11-10), and the AI
// comparison job is off (RANKING_AI_COMPARE, set nowhere). The judge's old
// votes are still in the vote log, so they still count: fully in the ELO
// board (the ratings table), and AI_VOTE_WEIGHT of a person's vote in the
// tier rating. Set AI_VOTE_WEIGHT to 0 and rebuild the tiers
// (scripts/refresh-tiers.mjs) and the tier sentence changes by itself.

/** What a vote of the old AI judge counts in the tier rating, in words: "a quarter of" for 0.25. */
const share = (w: number) => ({ 0.25: "a quarter of", 0.5: "half of", 1: "the same as" })[w] ?? `${w} of`;

/** For pages that show tiers (the ranked board, How grading works with tiers on). */
export const AI_VOTES_NOTE =
  AI_VOTE_WEIGHT > 0
    ? `No AI comparison runs. The votes an AI judge cast until November 2026 still count, each as ${share(AI_VOTE_WEIGHT)} a person's vote.`
    : "No AI comparison runs, and no AI vote counts.";

/** For the ELO board, where the old AI judge's votes count like a person's. */
export const ELO_AI_VOTES_NOTE = "An AI judge also voted until November 2026. Those votes still count on the leaderboard; none are cast now.";
