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

/**
 * A place is provisional while fewer than this many people's votes have
 * counted for the site: it still sits mostly where its code checks put it.
 * A label for visitors, not a statistical confidence claim
 * (docs/COMMERCIALIZATION_PRD.md section 4.3). The rating's own "settled"
 * mark (lib/tiers.mjs SETTLED_FACEOFFS) is separate and unchanged.
 */
export const PROVISIONAL_BELOW = 5;

/** True while a place is provisional (fewer than PROVISIONAL_BELOW counted votes). */
export const isProvisional = (votes: number) => votes < PROVISIONAL_BELOW;

/** What "Provisional" means, said the same way on the board, the profile and How grading works. */
export const PROVISIONAL_NOTE = `Provisional: fewer than ${PROVISIONAL_BELOW} people's votes so far, so the place still comes mostly from code checks.`;
