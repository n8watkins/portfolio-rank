# Ranking: code checks first, then people's votes

How PortfolioRank ranks portfolios and gives them a tier letter.
The owner's rule (2026-12-08): "It's code-only ranking at the start. And eventually people can vote... That's the whole point of the website."
Every portfolio starts from its Code checks score: code checks of the page, its speed and its share card set its first place and its letter.
People's face-off votes refine that place from there.
What is out is AI: no AI model grades a page, no AI comparison runs, no AI vote counts, and no Gemini letter moves a rank.

This file replaces the earlier "Ranking v2: OpenSkill leaderboards" description.
That system (People, AI and Merged boards from AI comparisons) was built and never shown, and its code was removed on 2026-12-13 (the owner: "I do think we should retire it").
What is left to do in the database is in "Retiring the AI votes and the old tables" at the end.

## Status

- The tier data is live in production: every library member has a place and a stored letter in `tier_ratings`, started from its Code checks points and moved by the votes cast so far.
- The Worker variable `RANKING_V2` is `"true"` (owner, 2026-12-13): visitors see the tier ranking everywhere (see "What the switch changes"), and the older ELO board is "Votes only" at `/top/votes`.
  It starts no AI request.
- Setting it back to `"false"` and deploying shows the ELO board at `/top` again.

## Where a grade and a letter come from

1. **The Code checks score**, out of 100 ([lib/check-points.mjs](lib/check-points.mjs)).
   Code measures it from data already saved: Lighthouse on a phone and on desktop, the share card, the links, and the capture.
   No AI request is involved.
2. **Library membership** ([lib/tiers-store.mjs](lib/tiers-store.mjs) `libraryMember`).
   A listed site that is not hidden joins once its capture is good, its facts are measured and it shows at least 4 of the 6 signs of a portfolio (name, projects, about, contact, resume, GitHub).
   A site the AI check confirmed as a portfolio before that check was switched off is a member too, and so is one the owner decided to keep.
   A site graded "not a portfolio" is never a member.
3. **The place.**
   Each member's starting rating comes straight from its points, in a straight line from 13 at the library's lowest score to 37 at its highest (`seedFromScore`, `SEED_SPREAD` 12 around 25), with the uncertainty of a fresh rating (owner, 2026-12-13: "the best websites that have everything are significantly better", "not crazy wider").
   On the ELO scale that is 720 ELO from the lowest score to the highest, so a site with everything starts well ahead of an average one.
   Equal points start equal; who was measured first never counts.
   No vote is made up.
4. **Ties** (owner, 2026-12-13: "they should only tie if they are the same code score and have the same elo from votes").
   Two sites share a place, named once above them, only when both the rating they are placed by and the Code checks score are equal.
   Otherwise the higher rating comes first, then the higher score; the address only lists a tie in a steady order.
   A tie shares one letter, its middle place's, so a big tie neither inflates nor shrinks the shares; its "top N%" counts the whole tie (its last place), so no one in it claims more than the tie covers.
   The same rule holds on `/top`, the home page's Top 10, profiles and `GET /api/leaderboard` (`rank` shared, `tied` true).
5. **The letter** ([lib/tiers.mjs](lib/tiers.mjs)).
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

**Five votes before votes move a place** (owner, 2026-12-13: "can't just be in the top 10 with one vote").
Every counted vote updates the site's rating at once, but until a site has `PROVISIONAL_VOTES` (5) people's votes its place, letter and ELO still come from its starting rating ([lib/tiers.mjs](lib/tiers.mjs) `placingRating`).
From the fifth vote on, the rating with all of its votes takes over.
On the real library (2,091 members, 315 of them tied on the top score) a single win, against any opponent, moved no site outside the top 10 into it; without this rule, 734 of 5,328 tried single wins did.
A mid-table site needs four wins in its first five votes to reach the top 10 (three of five takes it to just behind the top tie); a site from the top tie needs three wins in five to stand alone at #1.
A wider start alone could not do this: the top score is a 315-way tie, so one win there would still jump a site to #1.
This is what the code does today, said plainly.

- **A signed-in person's face-off vote** (`POST /api/rank`) moves the two portfolios it compares, at once, in two places.
  In the tier rating ([lib/tiers-db.mjs](lib/tiers-db.mjs) `applyFaceoff`): the winner's rating goes up, the loser's goes down, and both become a little more certain.
  In the older ELO board (the `ratings` table): the winner gains and the loser loses ELO, from 1200.
  A starred ("Superstar") vote counts twice.
- **A practice vote** (not signed in) moves nothing.
  It is stored, and it becomes a real vote if that visitor signs in and claims it.
- **Undo** takes a person's vote back in both places.
- **No AI vote is cast, and none counts.**
  The AI judge that voted in face-offs last voted on 2026-11-10 and was removed on 2026-11-21.
  The AI comparison job that followed it never ran in production and was removed on 2026-12-13.
  Only a signed-in person's vote is replayed by a rebuild, of the tier rating ([lib/ranking/vote-log.mjs](lib/ranking/vote-log.mjs) `readVoteComparisons`, [lib/tiers-rating.mjs](lib/tiers-rating.mjs) `rateFaceoffs`) and of the ELO board ([lib/elo-rebuild.mjs](lib/elo-rebuild.mjs)).
  The AI judge's 75 old rows in the vote log count for nothing, whether or not they have been deleted yet.
- **S is earned with votes**: 3 face-off wins while in the top 1% of the order.
  Nobody has it today.
- **D is reserved** for portfolios failing the must-haves; the hook (`failsMustHaves`) is switched off, so nobody is D.

How much a vote moves a place: a lot, because the order goes by a cautious rating (the rating minus twice its uncertainty) and a member with no votes is very uncertain.
In a library of 2,081, one person's vote between the members at places 1000 and 1001 puts the winner near place 590 and the loser near 1270.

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
Those places were written while an AI judge vote still counted a quarter of a person's vote.
They stay as stored until the full rebuild runs, which now replays people's votes only: the owner's cleanup at the end of this file runs it.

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
  Above it: how many portfolios are ranked, how many people's votes have counted (practice votes and the retired AI judge's rows are left out) and the date of the last daily run.
  One note above the board says that until a portfolio has 5 people's votes, its place comes from its code score alone (separate from the 10 face-offs that count as settled), and says so plainly while no row on the board has them.
  Each row shows what places it: its code score, or its ELO and votes once it has 5.
  Rows carry no mark; the profile marks its own place Provisional, and How grading works says the same.
  A tie has one line above it, "1st place, shared by 7, in no order", instead of the same number on every row ([components/tiers/SharedPlace.tsx](components/tiers/SharedPlace.tsx)).
  A "Votes only" link leads to `/top/votes`, the ELO board from people's votes alone, which is `/top` itself while the switch is off.
- The home page's Top 10 and featured site from the same order, with letters and shared places.
  Its "Recently measured" card lists the sites the code checks measured last, whatever the switch (it listed Gemini's last grades before).
- `/grading`: the page that explains tiers, the points and what a vote does ([components/tiers/EloGrading.tsx](components/tiers/EloGrading.tsx)).
- The tier letter on profiles, grade reports, their share images and the report email, where Gemini's letter or no letter showed before.
- The members' average tier in the live stats.
  The home page's Live card counts the portfolios ranked by code checks and the people's votes counted, as `/top` does, instead of the old AI grades and every vote cast.
- `GET /api/leaderboard` answers with the ranked board (`board: "ranked"`, with `votes`, `updatedAt` and each row's `provisional` and `tied`) instead of the ELO board (`board: "elo"`).
- Face-off pairs are drawn mostly from portfolios with few face-offs ([lib/play/draw.mjs](lib/play/draw.mjs)).

It starts no AI request: there is no AI comparison job to start.
[tests/tiers-on-e2e.test.mjs](tests/tiers-on-e2e.test.mjs) builds the site with the switch on and checks this end to end.

## Running it

| Command | What |
| --- | --- |
| `node scripts/refresh-tiers.mjs --read-only` | the library size and tier counts from the last run; nothing written |
| `node scripts/refresh-tiers.mjs --daily` | the daily step by hand |
| `node scripts/refresh-tiers.mjs` | the full rebuild: points, places, every vote replayed, cutoffs, letters |
| `node scripts/settling.mjs` | read-only: how many face-offs the library is short of "settled" |
| `node scripts/retire-ai-ranking.mjs` | the owner's one-time cleanup, a dry run by default (see "Retiring the AI votes and the old tables") |
| `GET /api/leaderboard?limit=100` | the board `/top` shows, as JSON |

Against the production database, run through `pass-env run -- <command>`, and start with `--read-only`.

## Settings

The tier settings are constants in [lib/tiers.mjs](lib/tiers.mjs), and the points are in [lib/check-points.mjs](lib/check-points.mjs).
A change takes effect at the next daily run or rebuild.

| Setting | Value | What |
| --- | --- | --- |
| `RANKING_V2` (Worker variable) | `"true"` | `"true"` shows tiers and the ranked board |
| `SEED_SPREAD` | 12 | how far the starting ratings of the library's highest and lowest scores are from 25 |
| `PROVISIONAL_VOTES` | 5 | people's votes a site needs before they move its place |
| `RATING_CAUTION` | 2 | the order goes by the rating minus this many times its uncertainty |
| `SETTLED_FACEOFFS` | 10 | face-offs after which a place is called settled; an indicator, not a gate |
| `S_MIN_WINS`, `S_TOP_PCT` | 3, 1 | S needs this many wins inside this top share (percent) |
| `D_FOR_MUST_HAVES` | off | D for portfolios failing the must-haves |

## Settling

A place is called settled after 10 face-offs.
With 10 people's votes ever, no member is settled, and the page does not gate anything on it.
`node scripts/settling.mjs` projects how many votes it would take (read-only; `--json`, `--people 100,500`).

## Retiring the AI votes and the old tables

The owner's decision (2026-12-13): retire the AI comparison job, remove the old AI votes, and drop the old tables.
The code half is done: nothing creates, reads or writes the old tables, the night has no comparison stage, and no rebuild counts an AI vote.
The database half is one script the owner runs once, [scripts/retire-ai-ranking.mjs](scripts/retire-ai-ranking.mjs).

What it does, in this order:

1. Deletes the AI judge's rows from `votes` (`rater_type` `ai`, rater `ai:flash-lite`; 75 in production).
   People's votes and practice votes stay, row for row.
2. Rebuilds the ELO board (`ratings`) from people's votes, replayed in the order they were cast ([lib/elo-rebuild.mjs](lib/elo-rebuild.mjs)).
   A site only the AI judge voted on leaves that board.
   Each person's vote gets the ELO change the replay gave it (`votes.delta`), which is what Undo reads back.
3. Rebuilds the tier ranking with the same full rebuild as `node scripts/refresh-tiers.mjs` ([lib/tiers-store.mjs](lib/tiers-store.mjs) `refreshTiers`): fresh Code checks points, places, people's votes replayed, cutoffs and letters.
4. Drops the six old tables with `DROP TABLE IF EXISTS`.

| Table | Rows (2026-12-08) | What it held |
| --- | ---: | --- |
| `site_ratings` | 0 | the People, AI and Merged boards |
| `rank_history` | 0 | weekly rank snapshots of those boards |
| `ranking_runs` | 0 | one row per rebuild of those boards |
| `comparisons` | 0 | AI comparisons and a mirror of the vote log |
| `rating_resets` | 865 | "this page changed, be less sure of its rating" marks, written by the nightly change detection removed on 2026-11-22 and read only by the old boards |
| `site_fingerprints` | 2,371 | the last fingerprint of each page, kept by the same change detection to tell whether a page had changed; nothing read it after that |

It never drops or empties `votes`, `ratings`, `tier_ratings`, `tier_hist`, `tier_meta` or `tier_undo`.

How to run it, from a checkout of the released version, after that release is live (the version before it creates the old tables again every night):

```sh
# 1. The dry run: prints the counts; writes nothing.
pass-env run -e TURSO_DATABASE_URL=portfolio-rank/TURSO_DATABASE_URL -e TURSO_AUTH_TOKEN=portfolio-rank/TURSO_AUTH_TOKEN -- node scripts/retire-ai-ranking.mjs

# 2. The same command with --apply: takes a backup first, then writes.
pass-env run -e TURSO_DATABASE_URL=portfolio-rank/TURSO_DATABASE_URL -e TURSO_AUTH_TOKEN=portfolio-rank/TURSO_AUTH_TOKEN -- node scripts/retire-ai-ranking.mjs --apply
```

- The dry run is the default; only `--apply` writes.
- `--apply` never writes without a good backup.
  With no `--backup`, it takes one itself first (the same snapshot the nightly backup makes) into `data/backups/before-retire-ai-ranking-<time>.json.gz`, prints where, checks it, and only then writes.
  That folder is git-ignored: the file holds every vote with its rater id. Keep it until the change is checked.
- `--backup FILE` uses a snapshot you made with `node scripts/backup-db.mjs --out FILE` instead; it must be at most 60 minutes old and hold every AI vote row and every row of every old table that is still there, or `--apply` refuses.
  Given to the dry run, it checks that file without writing.
- It is safe to run twice: a second run finds nothing left, deletes nothing and changes no row of `votes` or `ratings`.
- The nightly backup works before and after: it lists the tables that are there ([scripts/lib/snapshot.mjs](scripts/lib/snapshot.mjs)).
- To put a dropped table back, read it out of the backup file; `scripts/restore-db.mjs` restores a whole snapshot into an empty database.

What changes for visitors when it is applied:

- The ELO board (`/top` while `RANKING_V2` is `"false"`) lists only sites with a person's vote, so the sites that were on it only through the AI judge's votes leave it.
- The count of votes cast drops by the 75 deleted rows.
- Tier places move: the AI judge's quarter-votes stop counting, and every member takes its newest Code checks points.

## What was removed on 2026-12-13

- The AI comparison job: `pipeline/compare.mjs`, `pipeline/compare-prompts.mjs`, the night's "AI ranking comparisons" stage and its rebuild of the boards, the manual workflow `judge-vote.yml`, and the switch `RANKING_AI_COMPARE` with its budget settings (`RANKING_BUDGET`, `RANKING_BATCHED_COUNTS`, `RANKING_AI_WEIGHT`).
- The People, AI and Merged boards: their store, views, matchmaking, analytics, simulation and schema under `lib/ranking/`, and `scripts/recompute-ratings.mjs` and `scripts/simulate-ranking.mjs`.
- `AI_VOTE_WEIGHT`: an AI vote counts for nothing.
- The blog's "leaderboard movement" story kind, which read the old boards' history.
- What is kept in `lib/ranking/`: the rating settings and the OpenSkill update the tier rating uses (`config.mjs`, `engine.mjs`), the vote log reader (`vote-log.mjs`), and two small helpers other features use (`places.mjs`, `prng.mjs`).
- The quiz pool (`GAMES_V2`, on) ranks by the stored grades ("Code checks"), with the ELO board as people's view ("People") ([lib/games/pool.mjs](lib/games/pool.mjs)); moving it to the tier ranking is still open.
- The boards' own description (the seeding table, the three views, matchmaking, the stability analytics and the simulation of 2026-11-10) is in this file's history before 2026-12-08.

## Tests

- [tests/tiers-on-e2e.test.mjs](tests/tiers-on-e2e.test.mjs): the site built with tiers on: places from code checks, then a person's vote moving two of them.
- [tests/tiers-flag-off.test.mjs](tests/tiers-flag-off.test.mjs): nothing of tiers shows with the switch off.
- [tests/rank-from-code.test.mjs](tests/rank-from-code.test.mjs), [tests/tiers.test.mjs](tests/tiers.test.mjs), [tests/tiers-incremental.test.mjs](tests/tiers-incremental.test.mjs): the points, the places, the letters and what a vote does.
- [tests/night.test.mjs](tests/night.test.mjs): the night has no AI stage, leaves `tier_ratings` as people's votes made it, and AI rows in `votes` move nothing.
- [tests/retire-ai-ranking.test.mjs](tests/retire-ai-ranking.test.mjs): the owner's cleanup end to end on a local database: backup, dry run, refusals, apply, and a second apply.
