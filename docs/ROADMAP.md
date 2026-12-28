# Roadmap

What gets built, in what order, and what each step waits on.
What comes next is in [NEXT.md](NEXT.md), the plan of 2026-12-28; where they differ, that one wins.
The decisions behind each step, with dates and reasons, are in [DECISIONS.md](DECISIONS.md).
[PLAN.md](../PLAN.md) is the original June 2026 plan and is kept for history; where they differ, this file wins.

Status: **done** (merged, with the PR), **building** (open PR or running lane), **to do**, **needs owner**, **paused** (built, not running now), **retired** (dropped or removed, with why).

## The goal

An automatic PortfolioRank: every listed portfolio graded on one rubric, a leaderboard with AI, people and merged views, "grade my portfolio" for anyone, a redesigned site to hold it all, and a blog and newsletter that run on their own from the site's data.
Two parts were retired on the way: the AI and merged views (phase 2) and "grade my portfolio" (phase 4).

## Phase 1: Foundations

| Step | Status |
| --- | --- |
| Gemini key in the header, 3.5 first with retries, 3.1 backup, model recorded on every grade and vote | done (#52) |
| Catch-up mode, shared pacing, request log with daily totals, re-grade history, Sunday 3.1-vs-3.5 report | done (#54) |
| Own cleanup: listed sites only, weekly health check (every night now), capture retries, `/removed`, free portfolio check, upstream report (since removed) | done (#53) |
| Rubric v2: facts by code, page text instead of a shrunken image, short notes, rubric version | done (#57) |
| Audit fix: sign-in window, keyboard voting behind it | done (#56) |
| Audit fix: vote fishing and claim overspend | done (#58) |
| Audit fix: lint on every PR | done (#59) |
| Audit fixes: the leftover script that could delete every vote, phone speed (image serving, home page size), phone header | done (#58, #61, #87, #84) |
| Audit fixes still open: red and flaky browser tests, Add to list on phones, signed-out pages, the medium quick fixes | to do |
| Grade the ungraded backlog on 3.5's daily budget (no catch-up on 3.1) | paused: every AI stage cap in `GEMINI_BUDGET` is 0 since 2026-11-12, and a site's place starts from its code checks, not a grade ([HOW-IT-RUNS.md](HOW-IT-RUNS.md)) |
| Full re-grade on rubric v2 (`RUBRIC_REGRADE=true`) | retired: turned on 2026-11-11 (#102), then removed before it had finished, along with the other re-grades (#273) |
| Stop rule for 3.1-to-3.5 re-grades (stop when the weekly report shows no meaningful difference) | retired: a site is graded once, and nothing re-grades it on a schedule (owner, 2026-11-21; #273) |
| Grades and AI votes from 3.5 only: 3.1 fallback off (`GEMINI_FALLBACK`), catch-up mode removed (`GEMINI_CATCHUP=false`) | done (#63) |

Depends on: nothing; everything else depends on it.

## Phase 2: Ranking

| Step | Status |
| --- | --- |
| OpenSkill ratings seeded from the grade; merged, AI and People views; confidence bands and ties shown as ties | retired: no AI comparison ranks a site (owner, 2026-12-08; [RANKING.md](../RANKING.md)) |
| Matchmaking: close matches, 1 in 5 random, random order, recorded seed; settled sites compared less | retired with the AI comparisons (#377) |
| Daily AI comparisons on 3.5: 100 one-on-one, 100 batched (batched experiment-only for two weeks), in the end-of-day run on what is left after people | retired: built (#65, #69), never run in production, removed 2026-12-13 (#377) |
| Experiments table: every comparison tagged with method, model and prompt version | retired with the AI comparisons (#377) |
| Placement experiment (one request vs ten), ending in a report | retired with the AI comparisons, never run |
| Analytics: rank movement, contradictions, AI vs people gaps, position bias; change detection that re-grades a redesigned site | retired: the analytics with the AI comparisons (#377), the change detection with the re-grades (#273) |
| Public method page and downloadable comparison log | the page is done (`/grading`, #96); the log is to do |
| Ranking v2: a place starts from the code checks and people's votes move it; the board at `/top`, a votes-only board at `/top/votes` | done, on since 2026-12-13 (#385; [RANKING.md](../RANKING.md)) |

Depends on: phase 1 (clean list, v2 grades).
The 30 AI votes a day in the shared ELO pool stopped on 2026-11-10, and no AI vote counts.

## Phase 3: Redesign (preview first)

| Step | Status |
| --- | --- |
| Local preview of the new shell, adaptive home, leaderboard tabs and grade report; desktop, then phone, with screenshots | done (approved 2026-11-10, `preview/redesign`) |
| Shared shell, light theme, icons, phone tab bar and the shared building blocks (Wave B step 1) | done (#84); dark only since 2026-11-25 (#307) |
| `/browse` with the grid moved off home | done (#87) |
| Face-off that fits on a phone, leaderboard tabs, portfolio page with the shared grade card | the profile page is done (#366), and so are the boards: one ranked and one of votes only instead of the tabs (#385); on phones the face-off's two cards sit side by side (#89), and the compact face-off, with both sites and both picks on one screen, is to do as its own lane (owner, 2026-11-29; #123 closed unmerged) |
| Privacy page and the other legal pages, from the drafts in [legal/](legal/) | live since 2026-11-12 (#155); the section on email sign-in is still to be added to `/privacy` ([legal/privacy.md](legal/privacy.md), "Not on the page yet") |
| Back end for the redesign's games: Guess the percentile (Daily 5, random quizzes, challenge links, server-side scoring, "your eye"), 18 badges with the guest merge at sign-in, claim your portfolio with owner removal, hidden grades and re-grade requests, one live stats endpoint, the report download (AUTOMATION.md "Games, badges, claims, live stats and reports") | built, on (`GAMES_V2` true) |
| Screens for the games, badges, live stats and report download, then `GAMES_V2=true` | done, on: games, badges tab and live stats (#384), report download (#392), and claims with their own switch, `CLAIMS_ENABLED` (#390, #393) |
| Early supporter badge: the last day it is given (`EARLY_SUPPORTER_UNTIL`) | needs owner |

Depends on: can start alongside phase 2; the leaderboard tabs fill in when ranking lands.

## Phase 4: Grade my portfolio (retired)

Retired on 2026-12-13 (owner, [DECISIONS.md](DECISIONS.md) "No own-key grading; one report path through /add"): /add is the one way to get a report on a new site, and there is no own-key option.
The steps this phase built are removed, apart from what /add, the profile report and the email gate use ([AUTOMATION.md](../AUTOMATION.md) "Grade my portfolio (retired)").

Depends on: phases 1 and 3; uses phase 2 for "you'd rank about #340".

## Phase 5: Blog and newsletter

The content engine's design, with the owner decisions it needs, is [CONTENT-ENGINE.md](CONTENT-ENGINE.md).

| Step | Status |
| --- | --- |
| Post template | done (#55) |
| First drafts in the owner's voice from real data, for the owner to pick favourites | done: the owner read them and changed the direction on 2026-11-11 ([CONTENT-ENGINE.md](CONTENT-ENGINE.md), "Owner direction"); one is kept in `docs/content/drafts/` |
| Blog on the site: posts, tags, RSS, share images, the AI label | done (#110, #131) |
| Pipeline: find, pick, compute facts, write, check, publish; 1-2 posts a week; fail-closed checks and the naming rule | done (#85, #110): it writes drafts, and each post waits for the owner's OK; the nightly writer is paused with the AI stage caps |
| Images: charts, screenshots, stock, Workers AI illustrations, Gemini review of each slot | done (#94, #117); paused with the writer |
| Admin page: queue, unpublish, edit, feature, block a topic; weekly "what went out" email | queue, publish, unpublish, rewrites, the topic queue and the weekly email are done (#85, #110, #118, #134); edit, feature and block a topic are to do |
| Newsletter: sign-up with email confirmation, one-click unsubscribe, weekly digest | done (#196, #345), on: Kit sends one email per new post, in place of the digest; the check from sign-up to a delivered email is open ([OWNER-TODO.md](../OWNER-TODO.md)) |
| Model watch: weekly check of Google's model list, deprecations and release notes, updates to the owner | built (#74) |
| Polls: one a week, written from our data in the content budget (at most 2 Gemini requests a week), one vote per person (sign-in or cookie plus Turnstile), a poll card on home and a polls page with past results; results feed blog posts and, with enough votes, the AI vs people comparisons | done: back end (#76; AUTOMATION.md "Polls"), the card on home (#87) and `/polls` (#107), with Turnstile on; code makes each week's poll while Gemini's writing is off (`POLL_GENERATION_ENABLED`) |

Depends on: the blog shell and model watch can start any time; most stories need phase 2 data; the newsletter needs the email gate from phase 4.

## Phase 6: Running it

| Step | Status |
| --- | --- |
| One Gemini budget for the single key: people first, background at the end of the quota day, enforced in one place (`pipeline/budget.mjs`) | done (#69) |
| End-of-day run started by a Cloudflare Cron Trigger: free checks on Actions, then the AI stages on a Workflow, with caps, batches, a hard stop and bounded retries | done (#69) |
| Worker secrets `GEMINI_API_KEY` and `GITHUB_DISPATCH_TOKEN` for the end-of-day run | done 2026-11-10 |
| Owner alerts that repeat daily until resolved | done (#69), by email since 2026-11-13 |
| Kill switches: one setting each for grading, comparisons, publishing and email | done: grading by its cap in `GEMINI_BUDGET`, publishing by `CONTENT_MODE`, the newsletter by `NEWSLETTER_ENABLED`, all other email by `EMAIL_CAPS` (a `day` of 0 refuses every send); comparisons are retired |
| One admin page: quotas used, grades queued, posts queued, emails sent, removals pending | done: `/admin` (#134) and `/admin/limits` (#151) |
| OpenPing watching health, the daily Gemini totals and the content pipeline | to do |
| Paid Gemini key with a budget alert and hard cap: revisit at the public launch or when traffic grows (DECISIONS.md, "Free tier everywhere") | needs owner, later |
| Turso reads: vote counters, a paged and edge-cached board API, nightly log roll-ups and retention (docs/COSTS.md section C) | done (#72) |
| Nightly backup of every table, with a tested restore (`scripts/restore-db.mjs`) | done (#72); restore drill on the real backup done 2026-12-22 (ASSUMPTIONS.md section G) |

Depends on: phase 1's request log; the budget must exist before phase 4 opens to the public.

## Risks to keep in view

- **People being written about**: the naming rule and a clear removal process ([legal/removal.md](legal/removal.md)).
- **Privacy and email law**: the privacy page is live at `/privacy`; the newsletter needs consent and easy unsubscribe (no postal address while it stays non-commercial).
- **Google's free tier** may use requests to improve its products, and its terms allow only paid use where people in the EEA, Switzerland or the UK can reach a client; the owner accepts that risk for now (DECISIONS.md, "Free tier everywhere"): contact details are stripped from page text, and the privacy page says so.
- **Automatic publishing mistakes**: facts from code, the checks, labels and fast unpublish.
- **Search and spam signals**: fewer, data-rich posts.
- **Gaming the grade**: published criteria, untrusted page text, facts checked by code.
- **Costs if it takes off**: the queue, email and a capped paid key must exist before any launch post.
- **Community-list relationship**: credit on every page and a friendly note to the maintainer.
- **Model retirement**: every grade and comparison carries its model and version; model watch gives warning.
- **Accessibility of charts**: a text summary for each chart in posts and reports.

## Open questions

Decisions only the owner can make, oldest first.

1. **Email provider**: decided 2026-11-10, Cloudflare Email Service for all email, and since 2026-11-12 Kit for the newsletter (DECISIONS.md); SES is dropped.
   The sender is wired (#81): the Worker's `send_email` binding from `portfoliorank@n8builds.dev`, behind the shared gate; owner alerts go to `OWNER_EMAIL`, set on 2026-11-13 (DEPLOY.md).
2. **Postal address**: decided 2026-11-10, not needed while the newsletter stays editorial; add a PO box or virtual mailbox if ads, sponsors or paid features ever arrive.
3. **Legal placeholders**: settled 2026-11-10, the owner's answers are in the pages (#79); one question is still open in [legal/README.md](legal/README.md).
4. **Full re-grade on rubric v2**: settled, turned on 2026-11-11 (#102) and dropped on 2026-11-21, when the owner decided that a site is graded once (#273).
5. **Redesign preview**: approved 2026-11-10.
6. **Favourite drafts**: settled 2026-11-11, the owner changed the direction of the posts and approves each one before it publishes ([CONTENT-ENGINE.md](CONTENT-ENGINE.md)).
7. **Grade my portfolio: the caps**: settled by retiring the old grader (2026-12-13); /add has its own limits (docs/TOOLS.md).
8. **Leaderboard requests**: settled 2026-12-13, a site added through /add is listed after the owner's OK ([TOOLS.md](TOOLS.md)).
9. **Required checks**: settled 2026-11-10, the Worker build and the browser tests are required on `main`.
10. **Minimum GitHub account age for votes** (`MIN_GITHUB_ACCOUNT_AGE_DAYS`, 30 days since 2026-11-11, for claims and owner actions; votes count from the first day since 2026-12-13) and a limit for anonymous visitors (Turnstile or a firewall rule).
11. **When to turn on billing** for a paid Gemini key, and its daily cap.
12. **A note to the community-list maintainer** about PortfolioRank mirroring and grading the list: send one, and from whom?
13. **ELO-era AI votes**: settled, the last was cast on 2026-11-10 and none counts; ranking v2 is on since 2026-12-13, with no AI comparisons ([RANKING.md](../RANKING.md)).
