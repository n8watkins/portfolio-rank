# Owner to-do: PortfolioRank

What waits on the owner for PortfolioRank; the newest asks are in `HANDOFF.md`, "Waits for the owner's yes".
Other projects (Wren, net_trailers, keys elsewhere) are tracked separately in the ops repo: `follow-ups/2026-11-10-other-projects.md`.
Decisions and their reasons live in `docs/DECISIONS.md`; the plan in `docs/ROADMAP.md`.

## Decide now

- [x] **Wave A**: the back-end lanes the assumptions review didn't affect were built on 2026-11-10 (polls back end #76, content-engine design doc #77, model watch #74).
- [x] **Grade my portfolio**: retired (2026-12-13); /add is the one report path and there is no own-key option (docs/DECISIONS.md).
- [ ] **Old grader data**: approve a cleanup of the retired grader's tables and rows (`grade_jobs`, `grade_emails`, `people_requests`, `grade_links` rows of scope `grade-link`, R2 `private/grades/`).
  Keep the `DISCOVERY_HANDOFF` repository variable: `.github/workflows/discover.yml` reads it.
- [x] **Redesign preview**: approved 2026-11-10.
- [x] Guess scoring: decided 2026-11-10; players guess a percentile, within 15 points is a hit, and each point off costs 2.5 of the 100, never below 20 (`docs/DECISIONS.md`, "Games, badges and claims").
- [x] Polls in the main nav: no, the footer and the phone "More" menu link to them.
- [x] Staging site: approved 2026-11-10, removed by the owner's decision on 2026-11-22 (`docs/DECISIONS.md`, "No staging site").
- [x] Daily AI face-off votes: the last was cast on 2026-11-10, the AI judge was removed on 2026-11-21, and no AI vote counts (`RANKING.md`).
- [x] Email provider: Cloudflare Email Service for reports and alerts (decided 2026-11-10; SES dropped), and Kit for the newsletter (2026-11-12).
- [x] Require CI checks before merging: approved 2026-11-10, and the `main` ruleset has required "Worker build" and "E2E" since that day.

## Keys and tokens

New values go into pass-env with `pass-env set <entry>` in your own terminal; agents send them with `pass-env pipe`, never by value.

- [x] `GEMINI_API_KEY` (Actions): replaced 2026-11-10 and working.
- [x] `TURSO_AUTH_TOKEN`, `PSI_API_KEY`: replaced 2026-11-04.
- [x] `AUTH_SECRET` on the Worker; R2, Turso and sync secrets in Actions: set.
- [x] `GITHUB_DISPATCH_TOKEN` (fine-grained, this repo only, Actions read and write): on the Worker, and Cloudflare has started the nightly jobs with it since 2026-11-10.
  An owner alert comes before it expires; `DEPLOY.md`, "Secrets", has how to replace it.
- [x] Turso login in pass-env, for the recompute and restore commands: `portfolio-rank/TURSO_DATABASE_URL` and `portfolio-rank/TURSO_AUTH_TOKEN` are set and read production (checked read-only 2026-11-10).
- [x] `TURSO_PLATFORM_TOKEN` (Actions), with the variable `TURSO_ORG`: set 2026-12-23, a token that can only read.
  The daily snapshot measures the database's use, and its first numbers matched Turso's own; the emails that warn you before a limit are live since v0.34.0 (2026-12-23).
- [x] `KIT_API_KEY` in pass-env (`portfolio-rank/KIT_API_KEY`): set, and Kit accepts it (checked read-only 2026-12-01 with `scripts/kit-check.mjs`: one active form, no subscribers yet).
- [x] Newsletter launch (AUTOMATION.md "Newsletter"): released in v0.19.0 (2026-12-02), a test draft looked at on 2026-12-08, and switched on (checked 2026-12-24).
  Each new post goes out on its own, 10 minutes after it is live (`KIT_BROADCAST_MODE` "send", your decision of 2026-12-02), and the sign-up box shows "Join N readers." from 10 confirmed subscribers.
- [ ] Newsletter, checked from sign-up to a delivered email (no record shows it was done):
  1. In Kit: check the sending domain says Verified (Settings, Email), and that the form "Newsletter site" has double opt-in on (its Settings, Incentive: "Send incentive email").
  2. Sign up on the site with a second address of yours, confirm it, and see that the next post's email arrives.
- [ ] Content engine keys (all optional; the engine runs without them, cutting outside claims and skipping stock photos), each from a free tier, set with `pass-env set <entry>`; the agent sends them to the Worker as secrets of the same name without the prefix:
  - `portfolio-rank/TAVILY_API_KEY`: a new PortfolioRank key (not Wren's) from https://app.tavily.com (free plan: 1,000 credits a month; the engine uses about 100).
  - `portfolio-rank/PEXELS_API_KEY`: done, in pass and on the Worker (`docs/COSTS.md`, "Pexels").
- [x] Content engine draft mode: `CONTENT_MODE` is `dry-run` since 2026-11-11, so a draft waits on `/admin/blog` until you publish or reject it (docs/CONTENT-ENGINE.md, "Review and publish").
  The nightly writer is paused while the AI stage caps in `GEMINI_BUDGET` are 0 (docs/HOW-IT-RUNS.md).
- [ ] Optional: `SENTRY_AUTH_TOKEN` secret and `SENTRY_ORG` / `SENTRY_PROJECT` variables for readable error traces.
- [x] Turnstile widget `PortfolioRank`: created, and `TURNSTILE_SECRET_KEY` is on the Worker.
  The site key `0x4AAAAAAF8GDSY7kmBfRpoD` is in `lib/site.ts`.

## Commands to run once

- [ ] Staging is gone from the repository (2026-11-22); its address no longer resolves and the `staging` label is gone (checked 2026-12-24).
  What may be left outside it (the `portfolio-rank-staging` Worker, its Turso database, cache bucket and secrets) is deleted one item at a time on your word.

- [x] Restore test: restore last night's backup into a scratch database and compare counts (done 2026-12-22 on a local file; results and steps in `docs/ASSUMPTIONS.md`, section G; next one due by 2027-03-22).
- [ ] Retire the AI votes and the old tables: the two commands in `RANKING.md`, section "Retiring the AI votes and the old tables" (a dry run, then `--apply`, which takes a backup first).
  The release that removed the AI comparison job, which this waited for, is live since 2026-12-13 (v0.22.2).
- [x] Turn on the full re-grade (`RUBRIC_REGRADE=true`) after the 3.5-only nightly runs look clean (done 2026-11-11: night 2026-11-10 ran 403 of 418 requests, 0 failed, nothing parked).
- [ ] Re-read the Gemini free-tier limits for this project in AI Studio (the 500 a day per model isn't in Google's public docs).

## Whenever convenient

- [ ] Legal pages: `/privacy`, `/terms` and `/removal` are live since 2026-11-12, with your answers of 2026-11-10; the one question still open is in `docs/legal/README.md`, and a lawyer has not reviewed them.
  `/privacy` does not mention email sign-in yet, which has been on since v0.28.0; that section is still to be written.
- [ ] Optional vote guard: `HUMAN_MAX_DRAWS_PER_DAY` (off now). `MIN_GITHUB_ACCOUNT_AGE_DAYS` is 30 (claims and owner actions; votes count from the first day since 2026-12-13).
- [ ] HSTS preload: whether to submit the domain to browser preload lists.
- [ ] Later: $25 one-time for a Google Play developer account (a 12-tester, 14-day closed test comes first for new personal accounts).
