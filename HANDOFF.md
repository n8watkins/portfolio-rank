# HANDOFF - PortfolioRank

## Current handoff (2026-12-23): start here

This section is the entry point for a fresh session, and it replaces everything below it that conflicts.
This repository is public, so traffic, launch plans, security follow-ups and people waiting for review are not here.
A cloud session, which has only this repository, takes one lane from `docs/NEXT-CLOUD.md`, when one is open.
On the owner's PC, read `~/ops/handoffs/portfolio-rank/KICKOFF.md` as well: it is the full version.

### Read first

1. `CLAUDE.md` and `RELEASING.md`: how changes land and how releases are made.
2. `docs/HOW-IT-RUNS.md`: every job and its order of operations.
3. `docs/DISCOVERY.md`: how new portfolios are found and checked.
4. `docs/DECISIONS.md`: what is settled and why.

### Where things stand

- The live site is v0.34.0; #453, #454 and #457 are merged and wait for the next release.
- 3,373 sites are listed and 3,335 of them have pictures.
- Code checks give each site its starting rank, and people's votes refine it.
- Discovery's trial week is over: its runs write nothing, and automatic listing is off (`AUTO_LISTING` in `pipeline/discovery/confidence.mjs`).
- Waiting: about 15,800 addresses found and not checked, about 750 that passed the first checks, and 597 approved by rule but not listed.
- Rejected sites are kept with the reason, so a site found again is skipped.

### Work, in order

1. **Delete a dead site's pictures after 30 days** (rule approved by the owner on 2026-12-23).
   - Today a site that stays down is archived at day 90 and its pictures are deleted 30 days later, about 120 days in all.
   - The new rule: hide it and keep its pictures for 30 days, then delete them all and keep only the address, name, reason and date.
   - Keep checking until day 90; a site that comes back gets new pictures. Votes and ratings stay.
   - Start at `purgeDelisted` in `pipeline/roster.mjs`, `pipeline/purge-delisted.mjs` and `pipeline/not-working.mjs`, and update the matching steps in `docs/HOW-IT-RUNS.md`.
   - Build a dry run first. The owner sees the exact list and says yes before the first delete.
2. **Explain the 469 stored picture sets that match no database row.**
   - The nightly cleanup does not see them, and 468 have no known origin.
   - Look at a sample and show the owner; delete nothing without their word.
3. **Tidy the waiting list.** 44 sites already marked wrong are still in it.
4. **Refresh `OWNER-TODO.md`**, which is out of date.
5. **is-a.dev as a source, and ideas for a subdomain of our own.**
   - The source is built and merged (#457), and its names are checked last (owner, 2026-12-24).
     It has not yet run against GitHub's live API, and discovery is still off.
   - The owner has the private page of 500 names (Part B of `docs/NEXT-SUBDOMAINS.md`).
     Left: count how many of the names are already in our waiting list, which needs the production database.
   - The owner has the recommendation on our own subdomain too (Part C), with three names to choose from.
   - Before any is listed, fix how discovery reads the person's name: it was wrong on about 1 in 10 of the sites the rule cleared.
   - Open the pages that are dropped on their title alone because scripts draw the rest: 20 of the 184 dropped in the sample.
6. **Look for sites the old code may have lost in the trial week.**
   - A site found under two addresses in one run could be dropped under both, as `duplicate`.
   - `scripts/discovery-decisions.mjs` lists what was dropped, with the reason; a person has to look, because true duplicates look the same there.
7. **Someone who adds a site on /add that discovery found but never checked gets no check.**
   - `app/api/add/route.ts` answers "already added" for any site in discovery's table that is not dropped, about 15,800 unchecked ones today.
   - The site is not captured that night either (`pipeline/added.mjs` takes only sites added through /add), although its page says so.
   - A changed condition is not enough: `addPending` in `lib/discovery/sites.mjs` leaves such a row as it is.
8. **Two smaller faults in discovery, found in a review on 2026-12-24.**
   - `pipeline/discovery/check.mjs` keeps the address a page's script moved to, even when the server has no page there.
     The health check then gets an error 404.
   - `scripts/discovery-trial-cleanup.mjs --restore` clears every held site without saying who cleared it, so the listing takes them all as confirmed by the owner.
     Fix this before anyone runs it.

### Waits for the owner's yes

- Listing the first 50 of the 597 approved sites, each one checked, then more in batches.
- A project-quality test: AI rates the projects on about 50 portfolios, and the owner marks which are good. Give the cost first.
- Whether is-a.dev names the rule clears also go last in the day's 150 listings.
  Today the oldest found goes first, so they would be listed before sites found later; decide before automatic listing is turned on.
- Our own subdomain: buying a domain, changing DNS and building any of it.
- Turning discovery or automatic listing on, any delete, and any production switch.
- Submissions #2, #4 and #7.

## History: state and open work on 2026-10-27

Everything from here down is history; read it only for detail.

### What this is and where it lives

PortfolioRank turns the emmabostian/developer-portfolios README into a browsable, ranked site: screenshots, objective checks, AI grades and head-to-head ELO votes.
Live at https://portfoliorank.dev (before 2026-11 at portfoliorank.n8builds.dev, which now redirects) on the Cloudflare Worker `portfolio-rank` (moved off Vercel 2026-11); see DEPLOY.md.
Architecture and the scheduled jobs are in `AUTOMATION.md`; deploy notes in `DEPLOY.md`; grading spec in `GRADING_CRITERIA.md`; roadmap in `PLAN.md`.
The step-by-step October plan (key, failure handling, submissions, Playwright) is `docs/FOLLOW_UP_2026-10.md`.

### Status today

- The site is up and lists 1,705 portfolios.
  The copy says "1,700+" and the tagline is "The developer portfolio leaderboard".
- PR #9 (plain hyphens instead of em dashes in page titles and copy) is live: `curl -s https://portfoliorank.n8builds.dev | grep -o "<title>[^<]*</title>"` prints `PortfolioRank - the best developer portfolios, ranked` (checked 2026-11-03).
- Deploys are by hand (`npm run deploy`, DEPLOY.md) until the `CLOUDFLARE_API_TOKEN` repository secret exists.
  The roster is bundled at build time, so the daily sync commit reaches the live site only after a deploy.
- A new `GEMINI_API_KEY` secret was set on 2026-11-10.
  The judge now sends it in the `x-goog-api-key` header and grades and votes with `gemini-3.5-flash-lite` only, with no fallback to 3.1 (AUTOMATION.md, "AI judge"; docs/DECISIONS.md).
  This replaced PR #10, which was closed.
- The site has no analytics.
- Security: the locked `next` 15.5.28 has no open advisories in GitHub's advisory database (checked 2026-10-27).
- Open issues: #2, #4 and #7 are portfolio submissions waiting for a person to add them (see Part C and Part D of `docs/FOLLOW_UP_2026-10.md`).

### Open problem 1 (high): AI grading and AI voting have been dead since late July 2026

What is known:

- Grading and voting run in **GitHub Actions**, not on a laptop and not in the Worker.
  `sync-upstream.yml` (daily 06:00 UTC) captures new sites and then runs `node pipeline/judge.mjs rubric --limit 300`.
  `judge-vote.yml` (daily 13:00 UTC) runs `node pipeline/judge.mjs pairwise --votes 30 --tiers S,A,B`.
  Both read the `GEMINI_API_KEY` **repository secret**.
  `pipeline/judge.mjs` also loads `.env.local` when it exists, which is how local runs get the key.
  Nothing in the Next.js app calls Gemini, so the Worker has no Gemini key and needs none.
  The older note below that says the key lives "in `.env.local` only" is out of date.
- The `GEMINI_API_KEY` repo secret was last set on 2026-06-20 and is no longer valid.
  Every call returns `HTTP 401: API key not valid`; the 2026-10-27 sync run (40498870733) and vote run (40561200527) both still show it.
- Both workflows stay green because `judge.mjs` logs the errors, stops after 5 in a row and exits 0, so the "Notify on failure" step never fires.
- Database counts on 2026-10-27 (read-only query): 1,485 portfolios graded, all by `gemini-3.1-flash-lite`; 709 live portfolios have no grade.
- Only 70 AI votes exist (`rater_id = ai:gemini-3.1-flash-lite`), and the newest is from 2026-06-20.
  The vote runs between 2026-06-21 and 2026-07-24 were green but cast no votes, before the key broke; their logs have expired, so the cause is unknown.
  Watch the first vote run after the key is fixed: if it logs `pairwise done: 0 vote(s) cast` with no 401, debug `runPairwise` in `pipeline/judge.mjs`.
- The owner's decision (2026-10-27): the claims on n8builds.dev and on this site that every portfolio gets an AI review stay as they are until grading works again.

How to reproduce:

```bash
gh run list -R n8watkins/portfolio-rank --workflow judge-vote.yml -L 1 --json databaseId --jq '.[0].databaseId' \
  | xargs -I{} gh run view {} -R n8watkins/portfolio-rank --log | grep -c "HTTP 401"
```

It prints `5` while the key is bad.

### Plan to restore continuous grading

Do these in order; the detail for steps 3 and 6 is in `docs/FOLLOW_UP_2026-10.md` Part A.

1. **Owner: new key.**
   Create a key at https://aistudio.google.com/apikey.
   Store it as the repo secret with `gh secret set GEMINI_API_KEY -R n8watkins/portfolio-rank` (paste it at the prompt; never in chat or a commit).
   For local runs, also put it in `.env.local` as `GEMINI_API_KEY=...`.
   Do not add it to the Worker.
2. **Check the key and the model without printing the key:**
   `pass-env run -- sh -c 'curl -s -o /dev/null -w "%{http_code}\n" -H "x-goog-api-key: $GEMINI_API_KEY" https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite'` should print `200`.
   Send the key in the header: newer "AQ." keys are rejected as `?key=`.
3. **Done 2026-11-10: a bad key turns the runs red.** `pipeline/judge.mjs` exits 1 on a rejected key, or when there was work and every call failed.
4. **Done 2026-11-10: Gemini 3.5 Flash-Lite with 3.1 Flash-Lite as the backup** (replaced PR #10).
5. **Run grading once and check the results:** `gh workflow run sync-upstream.yml -R n8watkins/portfolio-rank`, then `gh run watch`.
   The grading step should end with `rubric done: N/300 judged` with N above 0 and no `HTTP 401`.
   Open a newly graded detail page on the live site and confirm the AI review section shows a tier and axis scores.
6. **Let the schedule finish the backlog.** At 300 grades a day, the 709 ungraded sites take about three daily sync runs.
   The next 13:00 UTC "Daily AI vote" run should log `pairwise done: N vote(s) cast` with N above 0.
7. **Then comment on issue #3** that grading works again, with the run ID.

Persistence is already in place: grades go to `portfolios.ai_rubric` and votes to `votes`/`ratings` in Turso, and `backup.yml` snapshots them to R2 daily.
AI votes from both models share the rater id `ai:flash-lite` (the old `ai:gemini-3.1-flash-lite` votes are moved to it), so the new judge never votes again on a pair the old one judged.
Re-grading the 1,485 old rubrics with `--force` is optional and is the owner's call.

### Fixed 2026-12-08: every workflow runs on Node 24

The last six workflows on Node 20 (`backup`, `limits`, `prewarm`, `remeasure-all`, `sync-upstream`, `judge-vote`) moved to Node 24 after TypeScript 7 (#360) made `npm ci` fail on Node 20's npm with a peer conflict from `eslint-config-next`.

### Blocked on the owner

- A new Gemini API key, stored as above (steps 1 and 2).
- The `CLOUDFLARE_API_TOKEN` repository secret, so the Deploy workflow ships `main` by itself.
- Retiring the old Vercel deployment, which still answers at portfoliorank.vercel.app.
- Older items still listed in the 2026-06-20 wrap below: rotate the R2 token, and a real signed-in vote on production.

### Next steps in order

1. Owner adds the Gemini key (plan steps 1 and 2).
2. Agent ships the fail-loudly fix (plan step 3).
3. Merge PR #10, run grading once, check results (plan steps 4 and 5).
4. (Done 2026-11-03: PR #9 is live.)
5. Handle the waiting submissions (#2, #4, #7) and pick bot or copy in `docs/FOLLOW_UP_2026-10.md` Part D.
6. Upgrade Playwright and unpin the Ubuntu 24.04 runner (Part E).
7. Move CI and the scheduled workflows to Node 24 and current `actions/*` majors (open problem 2).


Read this + AUTOMATION.md + PLAN.md + GRADING_CRITERIA.md + DEPLOY.md in full
before doing anything. Do not re-ask the user anything answered here or there.

## ⚡ Update 2026-06-20 (SESSION WRAP — read first)

All PortfolioRank work is **shipped & live** (everything on `main`, pushed,
deployed to portfoliorank.vercel.app). This wrap captures the final state + the
only open items; sections below carry the detail.

**Done & deployed this session** (portfolio-rank):
- **Likes (♥) + named Lists** (CRUD + shareable `/list/[slug]`) + private
  **`/profile`** hub. 5-agent adversarial review → 13 fixes (commit 9886c41).
- **Homepage**: Top 5 removed, marquee above the grid, bigger hero, ambient bg
  gradients, animated FAQ accordion. Subagent review → 3 fixes (incl. deleting
  the now-unused `components/TopFive.tsx`).
- **Auth is GitHub-only.** Google was set up, then removed per the owner;
  `auth.ts` registers only GitHub and `AUTH_GOOGLE_*` was removed from Vercel +
  `.env.local`. The owner then **deleted the Google Cloud project**.
- **README** points the "building it" writeup at the blog post; the in-repo
  `blog/building-portfoliorank.md` was deleted.

**Blog writeup → N8 Notions (cross-repo):** the writeup was drafted into the
owner's Sanity (project `abgyc32w`, post slug `making-a-giant-list-fun-to-browse`).
It is **still a DRAFT** — once the owner publishes it in Studio
(n8builds.sanity.studio), it renders at
`n8builds.dev/blog/making-a-giant-list-fun-to-browse` and the (already-pushed)
README link goes live. The blog/Studio code lives in the `n8builds-web` and
`n8builds-studio` repos, not here.

### Open items (only these remain)
1. **PSI key — RESOLVED 2026-06-20.** The old key died with the deleted Google
   project; a fresh `PSI_API_KEY` is set in `.env.local` + Vercel and verified
   working (direct Google PSI call + prod `/api/psi` both return live Lighthouse
   scores). The key was pasted in chat → keep it restricted to the PageSpeed
   Insights API in the console.
2. **Rotate the R2 token** (pasted in chat once) — `.env.local` + re-push Vercel +
   GitHub secrets.
3. **Real-user prod check** — sign in (GitHub) on prod, vote, like a portfolio,
   create/share a list; confirm persistence.
4. **Growth (unchanged):** rank-badge SVG, "score my portfolio", auto OG cards,
   weekly feed sync. **Phase 3** (PLAN.md): taste profiles, streaks, AI-vs-crowd.

This wrap supersedes anything below that conflicts.

## ⚡ Update 2026-06-20 — Likes / Lists / Profile + homepage polish

**Shipped & live in production** (commits f9eed2e…0d31ba8, pushed + deploy
verified: prod `/api/likes` went 404→200). Design + deviations in `LISTS_PLAN.md`.

Done this session:
- **Likes (♥)** — their own table/signal, separate from ⭐ super-votes AND from
  lists. Schema `likes(rater_id,url)`; `/api/likes` toggle/set + batch hydrate.
  ♥ on detail, rank cards, browse grid; public "saved" count on detail.
- **Named lists** — `lists`/`list_items` tables; owner-scoped, roster-validated,
  write-transactional `/api/lists` (+ `[id]`, `[id]/items`). "Add to list"
  picker with inline creation. `/list/[slug]` public read-only + owner inline
  edit; private lists 404 to non-owners; OG metadata + first-portfolio hero.
- **`/profile` (private hub)** — stats (votes, Superstars avail/earned, likes,
  lists), liked grid (unlike inline), full lists manager. `lib/stats.ts` holds
  shared `raterStats`/`starBalance` (extracted from /api/rank). "My profile"
  added to the account dropdown.
- **Homepage polish** — removed Top 5; marquee restored above the grid; larger
  hero headline; ambient background gradients (`.app-bg`, fixed layer in
  layout.tsx); animated FAQ accordion (grid-rows 0fr→1fr height transition,
  respects prefers-reduced-motion).
- **Quality** — `tsc` clean; full authed lifecycle + cross-user access control
  verified with minted session JWTs (test rows hard-purged, zero residual); a
  5-dimension adversarial review → 13 confirmed fixes (commit 9886c41).

New components: LikeButton, ShareButton, AddToListButton, ProfileLists,
ProfileLikes, ListView. New libs: lib/slug.ts, lib/stats.ts. The 3 new tables
were auto-created in prod Turso via `ensureSchema()` (dev writes to prod).

### Revised next steps (supersede the older list lower down)

> **Project location moved 2026-06-20:** the repo now lives at
> `/home/natkins/n8builds/published/portfolio-rank` (was `…/public/portfolio-rank`).
> A stale `…/public/portfolio-rank` may linger with just a `.next` cache — ignore it.
> Restart the dev server (`npm run dev`, port 7678) from the new path.

1. **Auth: GitHub-only (Google removed 2026-06-20).** Dropped Google to avoid
   maintaining a Google Cloud project; `auth.ts` is GitHub-only and
   `AUTH_GOOGLE_ID`/`AUTH_GOOGLE_SECRET` were removed from Vercel + `.env.local`.
   **TODO (USER): delete the Google OAuth client/project in Google Console** — that
   neutralizes the client secret that was pasted into a chat (no rotation needed
   once deleted). NextAuth/Auth.js stays the handler; identities are
   `gh:<github id>` (`session.raterId`), which every vote/like/list ownership row
   keys on — do not switch auth providers without a data migration.
2. **Rotate the R2 token** (was pasted into a chat) — update `.env.local`, re-push
   Vercel + GitHub secrets.
3. **Real-user prod check** — sign in on prod, like a portfolio, create/share a
   list; the lifecycle was verified via a minted JWT, not a real OAuth round-trip.
4. **Dead code:** `components/TopFive.tsx` is no longer imported (Top 5 removed
   from home) — delete or repurpose for `/top`.
5. **Accepted low review finding:** list item counts are raw membership counts;
   they only diverge from the displayed (roster-filtered) count if a url leaves
   feed.json. Revisit only if it matters.
6. **Likes/lists follow-ups (deferred):** anon like/save → localStorage → claim
   on sign-in (mirror the practice-vote claim flow in app/api/claim); surface
   lists/likes more prominently than the dropdown; consider like/list signals in
   discovery.
7. **Growth (unchanged):** per-portfolio rank-badge SVG, "score my portfolio"
   instant report, auto OG share cards, weekly feed.json sync.
8. **Phase 3 retention (PLAN.md):** taste profiles, streaks, AI-vs-crowd page.
9. **Docs:** optional auto-updating portfolio count (PLAN.md backlog option B).

## ⚡ Update 2026-06-20 (supersedes anything below that conflicts)

The blockers in the old "Next steps" are **done**; the pipeline is fully automated.
See **AUTOMATION.md** for the authoritative architecture + GitHub Actions.

- **R2 is LIVE.** Cloudflare R2 bucket `portfolio-rank` (public base
  `https://pub-680e930bd59047488d688e63d7477fee.r2.dev`). All 1,702 sites'
  serve-frames (hero/mobile/full — motion strips stay local) uploaded; prod
  serves its own screenshots from R2 (verified). Secrets set in GitHub Actions
  AND Vercel prod (`SHOTS_BASE_URL`). **R2 token should be rotated** (it was
  pasted in a chat session); update `.env.local` then re-push secrets.
- **AI judge: grading ~done** (gemini-3.1-flash-lite, ~1,180+/1,779 rubrics) and
  the **daily pairwise voting robot is live** (`judge-vote.yml`, S/A/B,
  metrics-enriched, ≤30 votes/day). **Only gemini-3.1-flash-lite** — never 2.5.
- **5 GitHub Actions** (ci, sync-upstream, judge-vote, backup, prewarm) — see AUTOMATION.md.
  `feed.json` = upstream − `data/excluded.json` + `data/additions.json`.
- **Mobile face-off fixed** (serves mobile.jpg via `app/shots/` route in dev,
  R2 in prod), **SSRF bypass closed**, **CI gate**, **daily DB backup to R2**,
  **takedown path** (footer + issue → excluded.json), **sitemap/robots/error pages**.
- **Cold caches / open items:** PSI+inspect metrics are populated lazily by
  visits, so voting mostly judges visuals until a PSI/inspect prewarm runs.
  Product decisions still open: grid cards link straight to external sites
  (bypass detail pages + SEO); AI grades are computed but shown nowhere.

## What this is

PortfolioRank turns emmabostian/developer-portfolios (1,779-entry alphabetical README
of developer portfolios, no frontend anywhere) into a ranked, browsable site: humans
cast head-to-head "which is better?" votes (ELO), AI (Gemini Flash, 500 req/day free)
bootstraps rankings, and free APIs provide objective diagnostics. Owner: Nathan Watkins
(github n8watkins, n8builds.dev, ko-fi.com/n8watkins).

- Repo: https://github.com/n8watkins/portfolio-rank (public, standalone — NOT a fork)
- Data source: `data/feed.json`, mirrored from the user's fork
  github.com/n8watkins/developer-portfolios (kept for syncing upstream, which gets
  daily community PRs)
- Stack: Next.js 15 App Router + Tailwind v4 on port **7678** (`npm run dev`);
  Turso (libSQL) for all persistence; Auth.js (GitHub) + Cloudflare R2 — live (see PLAN.md
  stack table)
- **DEPLOYED: https://portfoliorank.vercel.app** (project `portfolio-rank`, Vercel scope
  natkins23s-projects; `portfolio-rank.vercel.app` without the hyphen-less spelling is an
  unrelated stock-portfolio app). **Auto-deploy IS live**: push to `main` → production in
  ~45s (GitHub connected via `vercel git connect`; domain added as a project domain so it
  follows every deploy). Deployment protection disabled via API so URLs are public.

## State (all verified working locally AND in production, pushed through commit 674aaab)

- **Auth.js sign-in + three-tier votes: LIVE.** Anon voters get a sticky `pr_anon`
  cookie and 10 practice votes — logged with `rater_type='anon'` but they NEVER update
  the `ratings` table; then the sign-in gate. Signed-in votes are `rater_type='human'`,
  rater_id is provider-prefixed (`gh:<github id>` — `session.raterId`,
  the old `session.githubId` is gone) and move official ELO. One vote per pair per rater
  (either direction, 409), 100/day limit (429), **min 2s between votes per rater**
  (429 `too_fast`, anti-bot pacing), vote URLs restricted to the roster (403). `/votes` =
  vote history/bookmarks. AUTH_SECRET + AUTH_GITHUB_ID/SECRET set in `.env.local` AND
  Vercel production (GitHub OAuth app created 2026-06-12, callback points at production —
  local sign-in needs a second OAuth app, not created). Signed-in vote NOT yet exercised
  on prod by a real user.
- **Security hardening: DONE, verified** (commit 874fad4, after a subagent audit).
  (1) Vote integrity is now atomic: `votes` has `pair_key` (newline-joined sorted pair —
  NOT NUL, which SQLite truncates TEXT at) and a `UNIQUE(rater_id, pair_key)` index; the
  POST /api/rank handler runs all limit checks + insert + ELO upsert inside one
  `db().transaction("write")`, so concurrent requests can't race past the dup-check /
  pacing / daily cap or lost-update ELO. Dup is caught as the UNIQUE violation → 409.
  Verified: 8 concurrent same-pair votes → exactly 1 lands; reversed re-vote → 409.
  (2) /api/claim now counts against the daily cap (budget = DAILY_VOTE_LIMIT − today's
  votes) so churning anon cookies can't mint unlimited official votes. (3) `lib/safefetch.ts`
  — /api/inspect follows redirects manually, rejecting any hop on a private/loopback/
  metadata host (SSRF), and caps the buffered body (DoS); blocklist unit-tested 16/16.
  (4) Security headers (CSP, X-Frame-Options DENY, nosniff, Referrer-Policy,
  Permissions-Policy) on all routes via next.config.ts — VERIFIED LIVE on prod.
  The build-it writeup moved out of the repo to the owner's N8 Notions (Sanity) blog
  (post "Making a Giant List Actually Fun to Browse"); README links to
  n8builds.dev/blog/making-a-giant-list-fun-to-browse. Residual/accepted: DNS-rebind (host
  blocklist is name-based, not resolved-IP); multi-OAuth-account sybil voting (inherent
  to any voting site); capture.mjs still trusts hostile pages (owner-run, lower priority).
- **Sign-in modal + practice-vote claim: BUILT, verified locally** (`components/
  SignInModal.tsx`, `app/api/claim/route.ts`, `components/ClaimVotes.tsx` in root layout).
  Modal (GitHub button only) replaces all default-signin-page links;
  /rank nudges anon first-timers once per tab session (sessionStorage `pr_signin_nudged`)
  with a skip into practice mode. On sign-in, ClaimVotes POSTs /api/claim once per tab
  session: anon votes are re-attributed to the human rater and applied to ELO (dup pairs
  dropped), `pr_anon` cookie cleared. Claim flow e2e-tested locally with a minted session
  JWT (anon vote → ratings untouched → claim → ELO applied) and all test data removed.
  NOTE: the 2 pre-auth-era `rater_id='local'` test votes (+ their 4 ratings rows) are
  GONE — prod `votes` and `ratings` were both empty as of 2026-06-12 (later session);
  presumably the user wiped them. Vote tables start from a clean slate.
- **Phase 0 capture pipeline: BUILT, sample-verified** (commit 674aaab).
  `node pipeline/capture.mjs [--limit N] [--concurrency C] [--only substr] [--force]` —
  gates (dead/parked/blank) + hero/mobile/full-page/3-frame strip + diagnostics into the
  `portfolios` table (prod Turso — intended). **FULL BATCH COMPLETE (2026-06-12):**
  all 1,779 sites processed — 1,692 live with captures, 44 dead, 43 error. ~2.0 GB in
  `captures/` (gitignored, local only — NOT yet on R2; R2 still blocked on user). The
  AI judge reads these local files, so don't delete `captures/` until both the R2
  upload AND the rubric/pairwise passes are done. Already-checked URLs skip without
  `--force`; `--upload-only` backfills `captures/` to R2 once R2_* env vars exist.
  Adaptive settle loop handles slow preloaders (verified on a 25s loader).
  ~20s/site at concurrency 4 → full 1,779 ≈ 2.5h. R2 upload code ready
  but dormant — **BLOCKED on user: R2 bucket + token**. App serves own shots once
  `SHOTS_BASE_URL` (public R2 base) is set; until then mShots fallback everywhere.

- **Phase 1 AI judge: BUILT, sample-verified against prod** (`pipeline/judge.mjs`).
  `node pipeline/judge.mjs rubric [--limit N] [--only s] [--force] [--rpm R]` — 1 Gemini
  call/site (strip0 + strip2 + full.jpg) → tier S–D + six 1–5 axes + notes +
  is_portfolio flag, stored as JSON in `portfolios.ai_rubric` (column added by the
  script). `node pipeline/judge.mjs pairwise [--votes N]` — hero-vs-hero votes, A/B
  order randomized, written directly to `votes` as `rater_type='ai'` /
  `rater_id='ai:gemini-2.5-flash'` with the ELO upsert in the same write transaction
  (mirrors POST /api/rank; AI votes DO move official ELO — that's the bootstrap).
  Verified: 2 rubrics stored, 3 pairwise votes landed with correct K=32 ELO and full
  pair_keys. GEMINI_API_KEY is in `.env.local` (local pipeline only, NOT in Vercel —
  nothing in the app calls Gemini). Model gemini-2.5-flash; paced --rpm 8 (free-tier
  RPM); free budget ~500 req/day, plan full runs accordingly (1,779 rubrics ≈ 4 days).

- **/** — compact hero, searchable card grid of all portfolios, A–Z letter chips,
  role filter chips (regex on taglines — note 924/1779 entries have no tagline),
  "+ Submit yours" → GitHub issue form (`.github/ISSUE_TEMPLATE/submit-portfolio.yml`)
- **/rank** — face-off voting: two cards with live screenshots (WordPress mShots,
  free/unofficial, v0 only), diagnostics chips, visit/details links, "Open both
  sites" button, ←/→/↓ keyboard, ELO updates via `/api/rank`
- **/top** — ELO leaderboard, min 3 votes to qualify, links to detail pages
- **/p/[slug]** (slug = encodeURIComponent(url)) — screenshot, ELO, OG share-card
  preview, polish checklist, Lighthouse scores
- **/api/rank** GET pair (uncertainty-weighted sampling) / POST vote;
  **/api/inspect** live HTML polish checks (cached 7d); **/api/psi** Lighthouse via
  PageSpeed API (cached 30d, failures never cached)
- **PSI_API_KEY: LIVE** in `.env.local` and Vercel production env. Key is restricted in
  Google Cloud console to the PageSpeed Insights API only (verified: other APIs return
  "blocked"). 25k runs/day quota — batch-auditing all 1,779 portfolios is now possible.
- **API hardening (commit 98f4cef)**: /api/inspect and /api/psi accept only URLs present
  in feed.json (`lib/roster.ts`) — 403 otherwise. Closes quota-burn + SSRF. Verified in prod.
- **Contest status: voting is open, no real human votes yet** — only the 2 pre-auth-era
  'local' test rows noted above; AI judging not built. Leaderboard empty until sites
  reach 3+ votes.
- **Database: LIVE on Turso** — `libsql://portfolio-rank-n8watkins.aws-us-east-2.turso.io`,
  credentials in `.env.local` (gitignored, never commit). Tables `votes`, `ratings`,
  `cache` auto-create via `ensureSchema()` in `lib/db.ts`. Local dev WRITES TO PROD
  by design (user wants local votes to count); comment out TURSO_* in .env.local to
  fall back to a local file.

## Next steps, in order

1. **Verify signed-in vote end-to-end** — user signs in at portfoliorank.vercel.app,
   casts a vote; confirm it updates `ratings` (rater_type='human') and shows on /votes.
   Also confirm practice votes cast before sign-in get claimed (toast-free, check DB).
2. ~~Create Google OAuth client~~ — **OBSOLETE:** auth is GitHub-only now (Google was
   added then removed; the Google Cloud project was deleted). See the SESSION WRAP at top.
3. **USER: create Cloudflare R2 bucket** (+ API token): set R2_ACCOUNT_ID,
   R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET in `.env.local`, enable public
   access on the bucket, set SHOTS_BASE_URL (public bucket URL) in `.env.local` + Vercel.
4. **Run the full capture batch** — `node pipeline/capture.mjs --concurrency 6` (~2.5h,
   resumable: already-checked URLs are skipped without --force). Then re-run with R2 on
   (or add a backfill-upload flag) so shots serve from R2 in prod.
5. **Run the Phase 1 AI bootstrap** — judge.mjs is built and verified (see State);
   once the capture batch finishes, run `node pipeline/judge.mjs rubric` daily until
   all sites are judged (~500 req/day free budget → ~4 days), then
   `node pipeline/judge.mjs pairwise --votes N` with leftover budget to seed ELO.
6. Growth features (decided, not started): per-portfolio embeddable rank badge SVG,
   "score my portfolio" instant report, auto OG share cards, weekly feed.json sync from
   the fork.

## Conventions & gotchas

- Commit after every verified change; trailer: `Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>`. Push — every push to main auto-deploys to production.
- Vercel CLI is logged in as `natkins23`; project linked in `.vercel/`. Dashboard-only
  settings can be changed via REST API with the CLI token from
  `~/.local/share/com.vercel.cli/auth.json` (used for deployment protection + domains).
- **NEVER run `npm run build` while the dev server is running** — both use `.next/`
  and the build corrupts the running server (broke once: "Cannot find module './331.js'").
  Verify with `npx tsc --noEmit` + curl against the dev server instead.
- Dev server runs in background on port 7678 (7678 = "PORT" on a phone keypad).
- mShots returns a placeholder image while generating; `Shot` component in
  app/rank/page.tsx retries until naturalWidth ≥ 700.
- Upstream list repo has NO license → their README prose isn't copyable; the link
  data is. Credit Emma Bostian prominently (footer + README origin section). User
  explicitly wants goodwill with upstream.
- Rankings framing: showcase the best, never surface a "worst" list.
- Vote math: `lib/elo.ts`, K=32, base 1200. Pair selection samples 8 random entries,
  faces off the two least-voted.
- **Voting is atomic now**: POST /api/rank does ALL checks + insert + ELO upsert inside
  one `db().transaction("write")`. Add new vote-side invariants INSIDE that tx, not as a
  separate pre-check (the whole point was killing check-then-write races). Dup detection
  relies on the `votes_rater_pair_idx` UNIQUE index + `pairKey()`.
- **`pairKey()` separator is `"\n"` on purpose** — do NOT use a NUL/`\0` byte: SQLite
  silently truncates TEXT at a NUL, which corrupted pair_key during dev (caught via `xxd`).
  Any separator that can't appear in a URL and isn't NUL is fine.
- **Don't `pkill -f "next dev"`** — the pattern matches Claude's own shell wrapper and
  kills the command (exit 144). Kill by port instead: `ss -ltnp | grep :7678` → `kill <pid>`.
- After `rm -rf .next`, the first request to each route triggers a cold compile that can
  take 60–110s (one GET took 105s). Use generous curl `--max-time` and warm the route once
  before timing anything.
- User created Ko-fi (not Buy Me a Coffee): ko-fi.com/n8watkins — already wired in
  `lib/site.ts` (all external URLs live there).

## File map

- `app/page.tsx` — home (hero, grid, footer); `components/PortfolioGrid.tsx` — search/letter/role filters
- `app/rank/page.tsx` — face-off UI (+ sign-in modal nudge); `app/api/rank/route.ts` — pair GET + atomic vote POST
- `app/top/page.tsx` — leaderboard; `app/p/[slug]/page.tsx` — detail page; `app/votes/page.tsx` — vote history (uses session.raterId)
- `app/api/claim/route.ts` — converts anon practice votes → official on sign-in (daily-cap-bound)
- `app/api/inspect/route.ts` — polish checks (SSRF-hardened); `app/api/psi/route.ts` — Lighthouse
- `auth.ts` — Auth.js config (GitHub only); `lib/rater.ts` — getRater + vote limits
- `components/SignInModal.tsx` — in-app OAuth modal; `components/ClaimVotes.tsx` — fires /api/claim on sign-in (in layout)
- `components/profile-next/ProfileNext.tsx` — the profile every site's page shows (with the other files in `components/profile-next/`); `components/shell/SiteHeader.tsx` — nav + `AccountMenu`
- `lib/db.ts` — libSQL client + schema/migrations; `lib/safefetch.ts` — SSRF-safe fetch + size cap
- `lib/cache.ts` — DB-backed cache; `lib/elo.ts` — ELO + `pairKey()`; `lib/site.ts` — URLs/branding; `lib/roster.ts` — feed allowlist
- `next.config.ts` — security headers (the build-it writeup is no longer in-repo — it moved to the N8 Notions Sanity blog; see SESSION WRAP)
- `data/feed.json` — portfolio roster (1,779); `data/PORTFOLIOS.md` — mirrored upstream list
- `pipeline/` — scripts from the fork for Phase 0 (parking detection, feed generation)
- `scripts/migrate-json-to-db.mjs` — one-off v0 JSON→DB migration (already run)
- `PLAN.md` — roadmap/phases; `GRADING_CRITERIA.md` — full grading spec; `DEPLOY.md` — deploy steps + scalability table
