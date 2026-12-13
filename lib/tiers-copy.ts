// The sentence pages use for what counts as a vote, in one place so every
// page says the same true thing (RANKING.md "What a vote does").
//
// Only people's votes count (owner, 2026-12-13, docs/DECISIONS.md): the AI
// judge that voted in face-offs until 2026-11-10 was removed on 2026-11-21,
// the AI comparison job was retired on 2026-12-13, and the judge's old votes
// move neither the tier rating (lib/ranking/vote-log.mjs reads people's
// votes only) nor the ELO board (rebuilt from people's votes by
// scripts/retire-ai-ranking.mjs, which also deletes the old rows).

/** For every page that says what moves a place: the ranked board, the ELO board and How grading works. */
export const PEOPLE_VOTES_NOTE = "No AI vote counts and no AI comparison runs: only people's votes move a place.";
