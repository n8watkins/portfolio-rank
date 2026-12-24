# PortfolioRank product document

A living reference for what PortfolioRank is for, the rules it keeps and where each part stands.
It has no dates and no targets: it changes when a decision or a switch changes.
Status was last checked against the code on 2026-12-24; when this page and the code disagree, the code and the linked docs win.

Related: [RANKING.md](../RANKING.md) for how ranking works, [HOW-IT-RUNS.md](HOW-IT-RUNS.md) for every job's order of operations, [DECISIONS.md](DECISIONS.md) for the decision log, [ROADMAP.md](ROADMAP.md) for older plans (its AI-judging sections are historical).

## The bet

A developer looking for work has one of two problems: "I have nothing I can send" or "I don't know whether my site makes a good case for me."
PortfolioRank should give the first person a draft they can publish and the second a concrete fix they can check.
Browsing and voting are useful around that moment, but neither should be the price of getting help.

Generating a page alone is easy to copy.
The combination that is hard to copy is a measured baseline, real examples to compare against, independent votes from people and a repeatable before-and-after check.
An owner can keep their own site and still get all of that: moving to a hosted page is never a requirement.

## Rules that stay

### Ranking integrity

- Code checks seed a site's tier, and people's votes refine it.
  Votes moving places is the point, so the ranking is never described as "code only".
- AI judges nothing: it awards no points, casts or seeds no votes, changes no tier and grants no visibility.
  The AI judge was retired in [#377](https://github.com/n8watkins/portfolio-rank/pull/377).
- No paid rank in any form: no paid boost, purchased vote, subscriber multiplier, guaranteed win or paid entry into a competition.
- Credits, if they ever exist, never turn into votes or voting power, and Superstars are never sold.
- Hosted sites and external sites go through the same checks and the same eligibility rules.
- Feedback experiments never quietly change the vote formula.
- If a new board and the old one disagree during a rollout, the last working board stays available.

### Privacy

- The score is about the page, not the person, and the site says so.
- Analytics and logs never hold raw URLs, contact details, tokens, résumé text, uploaded files or prompts.
- Owners never get bulk email because their site is listed, and private feedback is never published.
- Removal and correction never cost money.

### Ownership proof

- Owner-only actions need proof of control: a file at the site's root, a `portfoliorank-verification` meta tag, or the owner's own GitHub Pages site.
- Signing in, adding a URL or holding a report link is not proof.
- New GitHub accounts and a fourth verified site wait for the owner's review.
- The owner of PortfolioRank can always remove a site, with a 24-hour undo.

### Builder safety

- A draft never invents facts: a fact check removes any title, employer, school, credential, date, number, link or skill that is not in the source.
- Contact details are hidden by default and every contact method is opt-in; phone and street address start hidden.
- Pages are drawn by code from validated content, never from user HTML, CSS or scripts.
- Hosted pages live on their own domain, away from the app's sign-in cookies.
- Publishing a page does not enter it into the directory or the face-offs; that is a separate choice.

### Ads and sponsorship

- Ads, when they come, sit outside rankings, results and judging, and are labelled.
- Nothing paid ever changes a place, and no listing is sold as placement.

## Status

Status values: **Shipped** (live), **Built, switched off** (merged, behind a switch in [wrangler.jsonc](../wrangler.jsonc)), **In progress** (an open pull request or decided and not built yet), **Later**.
Switch values are the ones in `wrangler.jsonc` on `main`; a switch added by an open pull request is marked so.

### Ranking and votes

| Capability | Status | Switch | Where |
| --- | --- | --- | --- |
| Tier data (code checks seed the place, people's votes move it), computed daily | Shipped (the public board at `/top` since v0.24.0) | `RANKING_V2` (`true`) | [RANKING.md](../RANKING.md) |
| AI judge retired; only people's votes move a place | Shipped | none | [#377](https://github.com/n8watkins/portfolio-rank/pull/377) |
| Votes from brand-new GitHub accounts count from the first day | Shipped (v0.23.0) | `MIN_GITHUB_ACCOUNT_AGE_DAYS` still applies to claims and removals | [#383](https://github.com/n8watkins/portfolio-rank/pull/383) |
| Tier board shows pool size, counted votes, last update and one line saying a place comes from the code score below 5 counted votes; the profile marks such a place Provisional | Shipped (v0.24.0) | `RANKING_V2` | [#385](https://github.com/n8watkins/portfolio-rank/pull/385) |
| Shared places only for equal code score and equal vote rating | Shipped (v0.24.0) | `RANKING_V2` | [#385](https://github.com/n8watkins/portfolio-rank/pull/385) |
| One vote cannot lift a site into the top 10 (votes move a place from the fifth on) | Shipped (v0.24.0) | `RANKING_V2` | [#385](https://github.com/n8watkins/portfolio-rank/pull/385) |
| A "Votes only" board at its own address, `/top/votes` | Shipped (v0.24.0) | `RANKING_V2` | [#385](https://github.com/n8watkins/portfolio-rank/pull/385) |

### Reports and adding a site

| Capability | Status | Switch | Where |
| --- | --- | --- | --- |
| Profiles with phone and desktop captures, code score, fixes and copyable prompts | Shipped | none | [GRADING_CRITERIA.md](../GRADING_CRITERIA.md) |
| Whole-page preview on the report card | Shipped | `FULLPAGE_PREVIEW_ENABLED` (`true`) | [lib/fullpage-flag.ts](../lib/fullpage-flag.ts) |
| `/add`: anyone adds a site, it is measured nightly and listed after the owner's OK; the one way to get a report for a new site | Shipped (v0.28.0) | `TOOLS_ENABLED` (`true`) | [#386](https://github.com/n8watkins/portfolio-rank/pull/386), [TOOLS.md](TOOLS.md) |
| Old visitor grader (and its bring-your-own-key path) | Retired and removed (v0.24.0) | none | [#396](https://github.com/n8watkins/portfolio-rank/pull/396), [TOOLS.md](TOOLS.md) "The old visitor grader (retired)" |
| Bring-your-own-key for users | Not planned | none | owner decision 2026-12-13 |

### Ownership and sign-in

| Capability | Status | Switch | Where |
| --- | --- | --- | --- |
| Claims on the profile: file or meta tag proof, own GitHub Pages, owner tools (check again, hide, remove with a 24-hour hold) | Shipped (v0.24.0) | `CLAIMS_ENABLED` (`true`) | [#390](https://github.com/n8watkins/portfolio-rank/pull/390), [#393](https://github.com/n8watkins/portfolio-rank/pull/393) |
| New GitHub accounts and a 4th verified site wait for review | Shipped (v0.24.0) | `CLAIMS_ENABLED` | [#390](https://github.com/n8watkins/portfolio-rank/pull/390) |
| `/claim` page and self-serve removal | Shipped | none | [#390](https://github.com/n8watkins/portfolio-rank/pull/390) keeps them open |
| Email sign-in, linked to a GitHub account by verified email; at most 60 sign-in emails a day and 150 a month, which is this site's share of the shared mailroom (the app's own cap is 200 a day) | Shipped (v0.28.0) | `EMAIL_SIGNIN_ENABLED` (`true`) | [#381](https://github.com/n8watkins/portfolio-rank/pull/381), [AUTOMATION.md](../AUTOMATION.md) "Linking" |
| Google sign-in | Later | none | none |

### Builder

| Capability | Status | Switch | Where |
| --- | --- | --- | --- |
| Content schema, résumé import (PDF or text), GitHub import, fact check, designs drawn by code | Built, switched off (v0.26.0) | `BUILDER_ENABLED` (`false`) | [#388](https://github.com/n8watkins/portfolio-rank/pull/388) |
| Four fixed designs (Studio, Folio, Casebook, Night) with project pictures and an accent colour, in place of the first three | Built, switched off (v0.32.0) | `BUILDER_ENABLED` | [#409](https://github.com/n8watkins/portfolio-rank/pull/409) |
| Sign-in, saved drafts and the editor | Later | `BUILDER_ENABLED` | none |
| Hosted pages on their own domain | Later (suggested) | `BUILDER_ENABLED` | none |
| "Made with PortfolioRank" link on free hosted pages | Proposed (the four designs can draw it) | `BUILDER_ENABLED` | [#409](https://github.com/n8watkins/portfolio-rank/pull/409) |

### Discovery

| Capability | Status | Switch | Where |
| --- | --- | --- | --- |
| Automatic discovery of new portfolios, one set week at a time | Shipped; not finding new sites now, because the last week ended 2026-12-20 | `DISCOVERY_SCHEDULE`, `DISCOVERY_TARGET`, `DISCOVERY_HANDOFF` (repository variables, all on) and the week in `lib/discovery/trial-week.mjs` | [DISCOVERY.md](DISCOVERY.md) "Switches and target" and "The trial week" |
| Any technical field (design, product and project management, video, motion and 3D, data, QA, digital marketing), no GitHub needed, non-English and template sites kept with a note | Shipped (v0.26.0) | the discovery switches | [#387](https://github.com/n8watkins/portfolio-rank/pull/387) |
| Sites that clearly are portfolios list automatically at a daily pace; unsure ones go to the owner's review | Shipped (v0.26.0); automatic listing is paused since v0.33.0, so only sites the owner confirms are listed | `DISCOVERY_HANDOFF`; `AUTO_LISTING` in `pipeline/discovery/confidence.mjs` (`false`) | [#387](https://github.com/n8watkins/portfolio-rank/pull/387), [#423](https://github.com/n8watkins/portfolio-rank/pull/423) |
| A private trial tag on sites admitted only by the wider rules, for comparison and a one-command reversible cleanup | Shipped (v0.26.0) | the discovery switches | [#387](https://github.com/n8watkins/portfolio-rank/pull/387) |
| Portfolios in other languages, in capitals or Chinese names, behind a docs menu or a bot checkpoint, and pages built by JavaScript (opened in a real browser) are kept; local businesses, company pages and template demos are dropped | Shipped (v0.27.0) | the discovery switches | [#402](https://github.com/n8watkins/portfolio-rank/pull/402) |
| The pilot's 3,277 "not a portfolio" drops reopened, to be judged again by the current rules | Done in production 2026-12-13; checked when discovery runs | the discovery switches | `scripts/discovery-recheck-pilot.mjs` |

### Games

| Capability | Status | Switch | Where |
| --- | --- | --- | --- |
| Games, badges, live stats, re-grades and report downloads | Built, switched on | `GAMES_V2` (`true`) | [lib/games](../lib/games) |
| Badges tab on Play; quiz results as Code checks and People rows | Shipped (v0.25.0) | `GAMES_V2` | [#384](https://github.com/n8watkins/portfolio-rank/pull/384) |
| Report download rebuilt from the profile's data | Shipped (v0.25.0) | `GAMES_V2` | [#392](https://github.com/n8watkins/portfolio-rank/pull/392) |

### Content

| Capability | Status | Switch | Where |
| --- | --- | --- | --- |
| AI-written blog in review mode: drafts wait for the owner, 2 a week | Shipped; the nightly writer is paused while its AI budget is 0 | `CONTENT_MODE` (`dry-run`), `CONTENT_DRAFTS_PER_WEEK` (`2`) | [CONTENT-ENGINE.md](CONTENT-ENGINE.md), [HOW-IT-RUNS.md](HOW-IT-RUNS.md) |
| Newsletter (a new post becomes a broadcast) | Shipped | `NEWSLETTER_ENABLED` (`true`), `KIT_BROADCAST_MODE` (`send`) | [AUTOMATION.md](../AUTOMATION.md) "Newsletter" |
| Polls written by Gemini | Built, switched off | `POLL_GENERATION_ENABLED` (`false`) | [CONTENT-ENGINE.md](CONTENT-ENGINE.md) |

### Revenue

| Capability | Status | Switch | Where |
| --- | --- | --- | --- |
| Ads | Planned (nothing built) | none | this page, "Revenue" |
| Payments, credits, Pro and one-time packages | On hold | none | this page, "Later" |

## Revenue

Ads are the planned revenue line.
They follow the rules above: never inside rankings or results, never as paid placement, always labelled.
Choosing a network, where ads appear and how they meet the site's own cookie and privacy rules are open questions for when ads are built.

Payments and credits are on hold.
Nothing is sold today, and the [terms](legal) stay free-only until a paid offer is real.
The ideas worth keeping are in "Later" below, as hypotheses with no prices promised.

## Instrumentation

Before any entry point changes, these events should exist, so a change can be judged by what people did and not by a click.
Each event carries a pseudonymous actor or session ID, an event ID, a timestamp, device class, entry source, stage, duration, a success or failure reason and the rubric version where it applies.
No raw URLs, contact details, tokens or résumé content.
Internal checks and bots are kept apart, and completion events are counted once, on the server.

| Journey | Events | Question it answers |
| --- | --- | --- |
| Arrival | `homepage_view`, `entry_selected`, `signup_completed` | Which source and intent lead to an outcome, not just a click? |
| Existing site | `grade_started`, `grade_completed`, `grade_failed`, `portfolio_claimed`, `fix_prompt_copied`, `portfolio_rechecked`, `fix_verified`, `report_shared` | Is the barrier measurement, ownership or acting on the fix? |
| Builder | `builder_started`, `import_failed`, `builder_completed`, `portfolio_published`, `portfolio_unpublished` | Do people trust the draft enough to publish it? |
| Votes | `battle_completed`, `reason_submitted` | Are more distinct people giving useful votes? |
| Revenue (when it exists) | `ad_impression`, `upgrade_clicked`, `checkout_started`, `package_paid` | Does revenue come without hurting the rules above? |

Every rate is reported with its numerator, denominator and sample size, and only for cohorts old enough to measure.

**Status:** the Arrival, Existing site and Votes events are built and recording since v0.27.0 (2026-12-13, [#401](https://github.com/n8watkins/portfolio-rank/pull/401)) (`lib/events`, the `events` table; HOW-IT-RUNS.md, "Measurement events", has where each one fires).
`reason_submitted` is not: the face-off asks for no reason, so there is nothing to count until it does.
The Builder and Revenue events wait for those features.
How they map to what exists today:

- `grade_started`, `grade_completed` and `grade_failed` are an /add: the address accepted, then its checks come back, or fail with the reason (a cap, the site not really there, the checks unable to load it).
  The nightly capture that measures an added site later is not counted as part of it.
- `fix_verified` is an owner's re-check in which a code check that failed in the saved results now passes, one event per check.
  A site with no saved results before its re-check has nothing to compare against.
- `report_shared` is a report downloaded (once a day per person and site), a report link emailed, or the profile's link shared or copied.
- `signup_completed` is an account's first sign-in; an account that already voted, liked, made a list or claimed a site before the events existed records nothing.
- Identifiers are keyed hashes: the actor (account or practice id), the browser tab's session (a random id kept in that tab only, no cookie) and the portfolio's site key.
  Every other value comes from a fixed list; the guard in `lib/events/core.mjs` refuses a row with anything else.
- Device class comes from the User-Agent; the entry source (direct, search, social, referral, email) is worked out in the browser from the landing page's referrer and only the code is sent.
- Bots, scripts and headless browsers are flagged `bot`, the site's own jobs and the owner's account `internal`; the report counts people only.
- Events are kept 365 days.
  The owner's summary is `scripts/events-report.mjs`.

## Later

- **Pro (hypothesis):** connecting an owned domain, removing the "Made with PortfolioRank" link, scheduled checks, longer history and alerts.
  Worth testing only once owners come back to recheck and ask for alerts.
- **One-time package (hypothesis):** a prioritized plan, copy suggestions and one verified follow-up report, with no renewal.
  Tested separately from Pro, so one-off demand is never counted as subscription demand.
- **Credits (hypothesis):** earned for useful comparisons and spent on drafts or plans, with an append-only ledger, no transfers, no cash-out and never converted into votes.
- **Better face-offs:** focused comparisons (clarity, project detail, phone view, before and after) kept out of the overall rating unless validated on their own.
- **Competitions:** free themed rounds (junior, minimal, most improved, best project story), with any sponsor clearly labelled and kept away from judging.
- **Education:** a cohort view for an instructor, once one brings a real cohort and the privacy questions are answered.
- **Talent discovery:** an opt-in directory with roles, skills and availability, never treating a site's place as a measure of the person.
- **Contributors:** collaborators work from forks with scrubbed data ([SHARING-DATA.md](SHARING-DATA.md)).
