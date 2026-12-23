# Owner to-do: PortfolioRank

Everything on PortfolioRank that waits on the owner, updated 2026-11-10.
Other projects (Wren, net_trailers, keys elsewhere) are tracked separately in the ops repo: `follow-ups/2026-11-10-other-projects.md`.
Decisions and their reasons live in `docs/DECISIONS.md`; the plan in `docs/ROADMAP.md`.

## Decide now

- [ ] **Wave A**: start the back-end lanes the assumptions review doesn't affect (polls back end, content-engine design doc, model watch). Recommended: yes.
- [x] **Grade my portfolio**: retired (2026-12-13); /add is the one report path and there is no own-key option (docs/DECISIONS.md).
- [ ] **Old grader data**: approve a cleanup of the retired grader's tables and rows (`grade_jobs`, `grade_emails`, `people_requests`, `grade_links` rows of scope `grade-link`, R2 `private/grades/`), and remove the now unused `GRADER_CAPS` and `DISCOVERY_HANDOFF` repository variables if they are set.
- [ ] **Redesign preview** at http://localhost:7690 (branch `preview/redesign`): approve, or send changes.
- [ ] Guess the rank scoring (100 points for exact, zero at 4x off, "close" within 2x) and whether players guess the merged rank only or pick a view.
- [ ] Polls in the main nav. Recommended: no, footer and the phone "More" menu.
- [x] Staging site: approved 2026-11-10, removed by the owner's decision on 2026-11-22 (`docs/DECISIONS.md`, "No staging site").
- [ ] Pause the daily AI face-off votes until the new ranking switches on. Recommended: yes.
- [x] Email provider for reports, alerts and the newsletter: Cloudflare Email Service for all email (decided 2026-11-10; SES dropped).
- [x] Require CI checks before merging: approved 2026-11-10.
  Your part: add "Worker build" and "E2E" as required status checks in the `main` ruleset (Settings, Rules, Rulesets); agents can't edit rulesets.

## Keys and tokens

New values go into pass-env with `pass-env set <entry>` in your own terminal; agents send them with `pass-env pipe`, never by value.

- [x] `GEMINI_API_KEY` (Actions): replaced 2026-11-10 and working.
- [x] `TURSO_AUTH_TOKEN`, `PSI_API_KEY`: replaced 2026-11-04.
- [x] `AUTH_SECRET` on the Worker; R2, Turso and sync secrets in Actions: set.
- [ ] `GITHUB_DISPATCH_TOKEN`: fine-grained token for this repo only, Actions read and write; `pass-env set portfolio-rank/GITHUB_DISPATCH_TOKEN`; the agent sends it to the Worker. Lets Cloudflare start the screenshot jobs on time.
- [x] Turso login in pass-env, for the recompute and restore commands: `portfolio-rank/TURSO_DATABASE_URL` and `portfolio-rank/TURSO_AUTH_TOKEN` are set and read production (checked read-only 2026-11-10).
- [ ] `TURSO_PLATFORM_TOKEN`: lets the daily snapshot measure the database's use, so you are warned before Turso would block it.
  1. Find the organization's name: `turso org list`.
  2. Make a token that can only read: `turso auth api-tokens mint portfolio-rank-limits --org <organization> --scope read --scope org:read`.
  3. Store it: `pass-env set portfolio-rank/TURSO_PLATFORM_TOKEN`.
  4. The agent sends it to the repository's Actions secrets and sets the Actions variable `TURSO_ORG`.
- [x] `KIT_API_KEY` in pass-env (`portfolio-rank/KIT_API_KEY`): set, and Kit accepts it (checked read-only 2026-12-01 with `scripts/kit-check.mjs`: one active form, no subscribers yet).
- [ ] Newsletter launch, in this order (AUTOMATION.md "Newsletter"):
  1. The key on the Worker: `pass-env pipe portfolio-rank/KIT_API_KEY -- npx wrangler secret put KIT_API_KEY` (an agent can run it; it changes nothing people see).
  2. In Kit: check the sending domain says Verified (Settings, Email), and that the one form has double opt-in on (its Settings, Incentive: "Send incentive email").
  3. Merge and release the launch pull request (`NEWSLETTER_ENABLED` "true").
  4. On `/admin/blog/newsletter`: "Create a test draft in Kit", open it in Kit, "Send test email" to yourself, then delete the draft.
  5. Same page: "Turn newsletter on". The sign-up forms appear within a minute; sign up with a second address of yours and confirm it.
  6. Nothing more: each new post then goes out on its own, 10 minutes after it is live (`KIT_BROADCAST_MODE` "send", your decision of 2026-12-02), and the sign-up box shows "Join N readers." from 10 confirmed subscribers.
- [ ] Before the public grader launches: a paid Gemini key (billing on this project, with a budget alert).
- [ ] Content engine keys (all optional; the engine runs without them, cutting outside claims and skipping stock photos), each from a free tier, set with `pass-env set <entry>`; the agent sends them to the Worker as secrets of the same name without the prefix:
  - `portfolio-rank/TAVILY_API_KEY`: a new PortfolioRank key (not Wren's) from https://app.tavily.com (free plan: 1,000 credits a month; the engine uses about 100).
  - `portfolio-rank/PEXELS_API_KEY`: from https://www.pexels.com/api/ (free: 200 requests an hour, 20,000 a month).
- [ ] Content engine dry run: switch `CONTENT_MODE` to `dry-run` in `wrangler.jsonc` when you want the week of private drafts to start, review them at `/api/admin/content`, then switch to `publish` by hand (docs/CONTENT-ENGINE.md).
- [ ] Optional: `SENTRY_AUTH_TOKEN` secret and `SENTRY_ORG` / `SENTRY_PROJECT` variables for readable error traces.
- [x] Turnstile widget `PortfolioRank`: created, and `TURNSTILE_SECRET_KEY` is on the Worker.
  The site key `0x4AAAAAAF8GDSY7kmBfRpoD` goes into `wrangler.jsonc` with the redesign (`DEPLOY.md`, "Forms and email: owner steps", step 1).

## Commands to run once

- [ ] Staging is gone from the repository (2026-11-22); what it still owns outside it (the `portfolio-rank-staging` Worker, its Turso database, cache bucket, secrets and the `staging` label) is deleted one item at a time on your word.

- [x] Restore test: restore last night's backup into a scratch database and compare counts (done 2026-12-22 on a local file; results and steps in `docs/ASSUMPTIONS.md`, section G; next one due by 2027-03-22).
- [ ] Retire the AI votes and the old tables, once the release that removes the AI comparison job is live: the two commands in `RANKING.md`, section "Retiring the AI votes and the old tables" (a dry run, then `--apply`, which takes a backup first).
- [x] Turn on the full re-grade (`RUBRIC_REGRADE=true`) after the 3.5-only nightly runs look clean (done 2026-11-11: night 2026-11-10 ran 403 of 418 requests, 0 failed, nothing parked).
- [ ] Re-read the Gemini free-tier limits for this project in AI Studio (the 500 a day per model isn't in Google's public docs).

## Whenever convenient

- [ ] Legal drafts in `docs/legal/`: contact email, governing law, minimum age and retention are filled in (2026-11-10); the few questions still open are listed in `docs/legal/README.md`.
- [ ] Optional vote guard: `HUMAN_MAX_DRAWS_PER_DAY` (off now). `MIN_GITHUB_ACCOUNT_AGE_DAYS` is 30 (claims and owner actions; votes count from the first day since 2026-12-13).
- [ ] HSTS preload: whether to submit the domain to browser preload lists.
- [ ] Later: $25 one-time for a Google Play developer account (a 12-tester, 14-day closed test comes first for new personal accounts).
