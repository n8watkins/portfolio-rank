# Ranking: code checks first, then people's votes

How PortfolioRank ranks portfolios and gives them a tier letter.
The owner's rule (2026-12-08): "It's code-only ranking at the start. And eventually people can vote... That's the whole point of the website."
Every portfolio starts from its Code checks score: code checks of the page, its speed and its share card set its first place and its letter.
People's face-off votes refine that place from there.
What is out is AI: no AI model grades a page, no AI comparison runs, and no Gemini letter moves a rank.

This file replaces the earlier "Ranking v2: OpenSkill leaderboards" description.
That system (People, AI and Merged boards from AI comparisons) was built and never shown; what is left of it is in "AI comparisons (off)" at the end.

## Status

- The tier data is live in production: every library member has a place and a stored letter in `tier_ratings`, started from its Code checks points and moved by the votes cast so far.
- Visitors see the letters only in the places that already read the stored letter (the profile at `/p/<address>/next`).
- The leaderboard at `/top` still shows the older ELO board while the Worker variable `RANKING_V2` is `"false"`.
- Turning `RANKING_V2` on shows the tier ranking everywhere (see "What the switch changes").
  It starts no AI request.

## Where a grade and a letter come from

1. **The Code checks score**, out of 100 ([lib/check-points.mjs](lib/check-points.mjs)).
   Code measures it from data already saved: Lighthouse on a phone and on desktop, the share card, the links, and the capture.
   No AI request is involved.
2. **Library membership** ([lib/tiers-store.mjs](lib/tiers-store.mjs) `libraryMember`).
   A listed site that is not hidden joins once its capture is good, its facts are measured and it shows at least 4 of the 6 signs of a portfolio (name, projects, about, contact, resume, GitHub).
   A site the AI check confirmed as a portfolio before that check was switched off is a member too, and so is one the owner decided to keep.
   A site graded "not a portfolio" is never a member.
3. **The place.**
   Members are put in order by points; equal points break by who was measured first, then by the address.
   Each member's starting rating comes from its place in that order, evenly from 33 for the first to 17 for the last (`seedRating`, `SEED_SPREAD` 8 around 25), with the uncertainty of a fresh rating.
   No vote is made up.
4. **The letter** ([lib/tiers.mjs](lib/tiers.mjs)).
   The order sets the letter by share: A is the top 30%, B the next 40%, C the rest, each split in thirds (A+, A, A-).
   The boundaries are shares of the library, not point lines.
   Letters SSS to B- are public; a C is shown only to the site's owner.

| Item | Points |
| --- | ---: |
| Speed on phones (Lighthouse) | 15 |
| Speed on desktop (Lighthouse) | 10 |
| Accessibility (Lighthouse) | 10 |
| SEO and best practices (Lighthouse) | 10 |
| Share card title and description | 5 |
| Share card image | 5 |
| Working project links | 15 |
| Resume | 5 |
| GitHub | 5 |
| Contact or LinkedIn | 5 |
| Own domain and HTTPS | 5 |
| Fits a phone, no console errors | 7 |
| Current footer year | 3 |

The table is a copy for reading; the numbers that count are `CHECK_POINTS` in [lib/check-points.mjs](lib/check-points.mjs).
Something not measured yet gets the library's median for that item and is marked, never a zero.

## What a vote does

People's votes are how a place is refined after its start from code checks.
This is what the code does today, said plainly.

- **A signed-in person's face-off vote** (`POST /api/rank`) moves the two portfolios it compares, at once, in two places.
  In the tier rating ([lib/tiers-db.mjs](lib/tiers-db.mjs) `applyFaceoff`): the winner's rating goes up, the loser's goes down, and both become a little more certain.
  In the older ELO board (the `ratings` table): the winner gains and the loser loses ELO, from 1200.
  A starred ("Superstar") vote counts twice.
- **A practice vote** (not signed in) moves nothing.
  It is stored, and it becomes a real vote if that visitor signs in and claims it.
- **Undo** takes a person's vote back in both places.
- **No AI vote is cast any more.**
  The AI judge that voted in face-offs last voted on 2026-11-10 and was removed on 2026-11-21.
  The AI comparison job is off and has its own switch, which is set nowhere (see "AI comparisons (off)").
- **The AI judge's old votes still count.**
  They are in the vote log, so a full rebuild replays them: each counts a quarter of a person's vote in the tier rating (`AI_VOTE_WEIGHT` 0.25 in [lib/tiers.mjs](lib/tiers.mjs)) and fully in the older ELO board.
- **S is earned with votes**: 3 face-off wins while in the top 1% of the order (an old AI win counts a quarter).
  Nobody has it today.
- **D is reserved** for portfolios failing the must-haves; the hook (`failsMustHaves`) is switched off, so nobody is D.

How much a vote moves a place: a lot, because the order goes by a cautious rating (the rating minus twice its uncertainty) and a member with no votes is very uncertain.
In a library of 2,081, one person's vote between the members at places 1000 and 1001 puts the winner near place 590 and the loser near 1270.
One old AI judge vote between the same two puts the winner near 900 and the loser near 1070.

Production on 2026-12-08 (read-only count):

| | Count |
| --- | ---: |
| Library members with a place | 2,081 |
| Letters | A 625, B 831, C 625, S 0, D 0 |
| People's votes, ever | 10 (the last on 2026-10-24) |
| AI judge votes, ever | 75 (the last on 2026-11-10) |
| Practice votes | 20 |
| Members whose place a vote has moved | 170 |

So 1,911 of 2,081 members sit exactly where their Code checks points put them, waiting for people's votes, and 170 were moved, mostly by the old AI judge's votes.
Taking AI out of the places completely would take one more owner decision: set `AI_VOTE_WEIGHT` to 0 and run the full rebuild, which stops counting the AI judge's old votes and keeps people's.
That changes places, so it is not part of the change that wrote this file.

## When it updates

- A signed-in vote counts at once.
- Once a day the Worker's hourly cron runs the daily step ([worker/tiers.ts](worker/tiers.ts), [lib/tiers-store.mjs](lib/tiers-store.mjs) `dailyRun`): newly measured members get their place, the cutoffs are found again and only the letters that changed are rewritten.
- A new site gets its place as soon as it is measured ([lib/tiers-store.mjs](lib/tiers-store.mjs) `rankFromCode`).
- A member's Code checks score follows each new measurement of its page, but its place takes the new points only at a full rebuild, which the owner runs by hand.
  The profile says so when the two differ.

## What the switch changes

`RANKING_V2` in `wrangler.jsonc` is the switch that shows tiers ([lib/tiers-view.ts](lib/tiers-view.ts) `tiersShown`).
It is a build-time value for the prerendered pages too, so a change ships with a deploy.
With it `"true"`, visitors see:

- `/top`: the ranked board of the library in the code checks order (the first 100), each row with its public letter, instead of the ELO board of the sites that got a vote.
- The home page's Top 10 and featured site from the same order, with letters.
- `/grading`: the page that explains tiers, the points and what a vote does ([components/tiers/EloGrading.tsx](components/tiers/EloGrading.tsx)).
- The tier letter on profiles, grade reports, their share images and the report email, where Gemini's letter or no letter showed before.
- The members' average tier in the live stats.
- `GET /api/leaderboard` answers with the ranked board (`board: "ranked"`) instead of the ELO board (`board: "elo"`).
- Face-off pairs are drawn mostly from portfolios with few face-offs ([lib/play/draw.mjs](lib/play/draw.mjs)).

It does not start AI comparisons, and it does not rebuild or read the old comparison boards.
[tests/tiers-on-e2e.test.mjs](tests/tiers-on-e2e.test.mjs) builds the site with the switch on and checks this end to end.

## Running it

| Command | What |
| --- | --- |
| `node scripts/refresh-tiers.mjs --read-only` | the library size and tier counts from the last run; nothing written |
| `node scripts/refresh-tiers.mjs --daily` | the daily step by hand |
| `node scripts/refresh-tiers.mjs` | the full rebuild: points, places, every vote replayed, cutoffs, letters |
| `node scripts/settling.mjs` | read-only: how many face-offs the library is short of "settled" |
| `GET /api/leaderboard?limit=100` | the board `/top` shows, as JSON |

Against the production database, run through `pass-env run -- <command>`, and start with `--read-only`.

## Settings

The tier settings are constants in [lib/tiers.mjs](lib/tiers.mjs), and the points are in [lib/check-points.mjs](lib/check-points.mjs).
A change takes effect at the next daily run or rebuild.

| Setting | Value | What |
| --- | --- | --- |
| `RANKING_V2` (Worker variable) | `"false"` | `"true"` shows tiers and the ranked board |
| `SEED_SPREAD` | 8 | how far the first and last starting ratings are from 25 |
| `RATING_CAUTION` | 2 | the order goes by the rating minus this many times its uncertainty |
| `AI_VOTE_WEIGHT` | 0.25 | what an old AI judge vote counts, as a share of a person's vote |
| `SETTLED_FACEOFFS` | 10 | face-offs after which a place is called settled; an indicator, not a gate |
| `S_MIN_WINS`, `S_TOP_PCT` | 3, 1 | S needs this many wins inside this top share (percent) |
| `D_FOR_MUST_HAVES` | off | D for portfolios failing the must-haves |

## Settling

A place is called settled after 10 face-offs.
With 10 people's votes ever, no member is settled, and the page does not gate anything on it.
`node scripts/settling.mjs` projects how many votes it would take (read-only; `--json`, `--people 100,500`).

## Old tables

The vote path does not use any of these tables: a vote writes `votes`, `ratings`, `tier_ratings` and `tier_undo`, and the full rebuild replays the vote log.
The rebuild also reads `comparisons` for stored AI comparisons, finds none, and treats a missing table as none.
The comparison boards' tables are in the schema ([lib/ranking/schema.mjs](lib/ranking/schema.mjs)) and in production.
No page and no API reads them, and nothing was deleted.
Production on 2026-12-08:

| Table | Rows | What it held |
| --- | ---: | --- |
| `site_ratings` | 0 | the People, AI and Merged boards |
| `rank_history` | 0 | weekly rank snapshots of those boards |
| `ranking_runs` | 0 | one row per rebuild of those boards |
| `comparisons` | 0 | AI comparisons and a mirror of the vote log |
| `rating_resets` | 865 | uncertainty resets from the removed change detection |
| `site_fingerprints` | 2,371 | page fingerprints from the removed change detection |

Still in use and not part of this list: `votes` (the vote log), `ratings` (the ELO board), `tier_ratings`, `tier_hist`, `tier_meta` and `tier_undo` (the tier ranking).
Dropping the old tables is the owner's call.
Code that still names them, and would need to go first: the AI comparison machinery below, `pipeline/health.mjs` (renumbers `site_ratings` after a site is hidden), `pipeline/archive-return.mjs` (counts `comparisons`), the quiz pool ([lib/games/pool.mjs](lib/games/pool.mjs), behind `GAMES_V2`, off) and the "leaderboard movement" blog facts ([pipeline/content/facts.mjs](pipeline/content/facts.mjs), off).

## AI comparisons (off)

The machinery of the earlier design is kept in the code, off, in case the owner wants an AI judge again.
It is not part of how anything is ranked or shown.

- What it is: Gemini compares pairs (and batches of 5) of portfolios, each answer is stored in `comparisons`, and three boards (People, AI, Merged) are rebuilt into `site_ratings` with OpenSkill ([lib/ranking/](lib/ranking/), [pipeline/compare.mjs](pipeline/compare.mjs), [scripts/recompute-ratings.mjs](scripts/recompute-ratings.mjs)).
- Its switch is `RANKING_AI_COMPARE`, `"true"` to run: a Worker variable for the end-of-day run ([pipeline/night.mjs](pipeline/night.mjs) stage "AI ranking comparisons"), a repository variable for the manual `judge-vote.yml`.
  It is set nowhere, so the stage reports "off: no AI comparison ranks a site".
  `RANKING_V2` does not start it.
- Its budget would be `RANKING_BUDGET` (100 one-on-one and 100 batched a day) inside the night's cap for the stage (`GEMINI_BUDGET`, 200 requests by default in [pipeline/budget.mjs](pipeline/budget.mjs)).
- Do not run `scripts/recompute-ratings.mjs` as a step towards showing tiers.
  It rebuilds the old boards, seeding every site from the letter of an old Gemini grade, and nothing shows them.
- The boards' own description (the seeding table, the three views, matchmaking, the stability analytics and the simulation of 2026-11-10) is in this file's history before 2026-12-08.

## Tests

- [tests/tiers-on-e2e.test.mjs](tests/tiers-on-e2e.test.mjs): the site built with tiers on: places from code checks, then a person's vote moving two of them.
- [tests/tiers-flag-off.test.mjs](tests/tiers-flag-off.test.mjs): nothing of tiers shows with the switch off.
- [tests/rank-from-code.test.mjs](tests/rank-from-code.test.mjs), [tests/tiers.test.mjs](tests/tiers.test.mjs), [tests/tiers-incremental.test.mjs](tests/tiers-incremental.test.mjs): the points, the places, the letters and what a vote does.
- [tests/night.test.mjs](tests/night.test.mjs): the AI comparison stage stays off with `RANKING_V2` on.
