# Automation & Architecture

How PortfolioRank stays current with **no manual work**. This is the source of
truth for the data flow and the GitHub Actions.
The short version, every job and the order they run in, is [docs/HOW-IT-RUNS.md](docs/HOW-IT-RUNS.md).

## Data flow

```
emmabostian/developer-portfolios (upstream, community-curated)
        │  (only MERGED entries - upstream review is the trust gate)
        ▼
  sync-upstream Action  ──rebuild──►  data/feed.json
        │                               = upstream − excluded.json + additions.json
        │                                 + sites upstream dropped (they stay; recorded in additions.json)
        ▼
  roster sync  ──►  rows not in feed.json marked delisted (Turso portfolios.delisted_at)
        ▼
  capture.mjs (new + --refresh)  ──►  screenshots ──► Cloudflare R2   + diagnostics, page text, facts ──► Turso
  fullpage-backfill.mjs (capped)  ──►  tall images for older captures ──► R2 (+ portfolios.meta.fullPage)
  evidence.mjs  ──►  old rows' text and facts, project link checks
        ▼   (all of the above: the free checks on Actions, started by Cloudflare at 20:30 Pacific)
  end-of-day Workflow (Cloudflare)  ──►  new sites graded once (rubric v3) ──► Turso (portfolios.ai_rubric)
        ▼
  Next.js app (Cloudflare Workers)  ──►  grid · /rank face-off · /top leaderboard · /p/[slug] · /removed

  nightly health check + hourly re-check  ──►  live → failing → temporary pool (hidden)  ──►  archive (data/excluded.json) after 90 days (weekly bot PR)  ──►  back when an archive check passes
                                                   ──►  monthly report on the community list (PR opt-in, off)
```

## The list (two intake doors + a takedown)

`data/feed.json` is rebuilt daily as **`upstream − excluded.json + additions.json`**, one entry per site, where `additions.json` also records the sites the community list dropped while they were on our list: they stay (see Community list removals).
Two addresses are one site when their keys are equal ([pipeline/list-key.mjs](pipeline/list-key.mjs) `listKey`, exactly the health check's `normKey`: the address lower-cased, host without www, path without the trailing slash; scheme, port, query and fragment ignored).
`generate_feed.py` only reads the README; [pipeline/build-feed.mjs](pipeline/build-feed.mjs) keeps one entry per key (the first), drops excluded keys, and writes every address as the list spells it, except a site already on the feed that the list respelled (below).

#### Respelled sites

A site's address is its key everywhere in the database (grade, votes, ratings, screenshots, likes, lists, claims, review history).
A site is graded once, so the feed build keeps a site's spelling when the list respells it (`pipeline/build-feed.mjs` `stickySpelling`, owner 2026-11-21).
When an address on the list differs from one already on `feed.json` only in the scheme, the host's case, a leading `www.`, trailing slashes or tracking parameters (`utm_*`, `fbclid`, `gclid` and the like; `pipeline/list-key.mjs` `spellingKey`), the feed keeps its current spelling and takes only the entry's name and tagline.
The database row, its grade, votes, screenshots, claims and profile address are untouched, and the roster sync delists and lists nothing.
Every spelling on the list of that one site counts, however many the list has; the kept spelling must also have the same `listKey` as the list's, so exclusions and duplicates are unchanged.
The build's log gives the count and the job summary ("Respellings on the community list") lists each kept spelling.
Everything else is a new site, as before: a different path case, another query parameter or fragment (`/?user=a` and `/?user=b` can be two portfolios), an address that was not a web address (an upstream fix to a broken address takes effect at once), and a new domain.
So is a spelling that matches two current addresses (a feed edited by hand); the summary lists these as unclear.
The cost: a kept site keeps its old spelling, so if that spelling stops answering while the new one works (a dropped `www.` that no longer resolves), the health check sees it as not answering; an old spelling that redirects to the new one on the same domain passes, as it does today.
When a site does split, nothing is lost: the purge never deletes a delisted row whose key is listed, and every roster sync lists these in the job summary as "Split sites waiting for a merge: N" (sites respelled more than once, and keys with two listed rows, separately).
Merging the sites split before the sticky spelling is a separate change.

| Source | Trust | Mechanism |
|---|---|---|
| **Upstream merge** | High (Emma reviewed it) | Auto-pulled by `sync-upstream` |
| **Direct submission** | Unvetted | Issue form → `data/additions.json` |
| **Takedown / opt-out** | - | "Remove my portfolio" issue → `data/excluded.json` (dropped forever) |
| **Our own cleanup** | Health check: 90 days in the temporary pool (any failed check, confirmed the next day) | `health.yml` → `data/excluded.json`, the archive (reason, dates, evidence) |

### Our list wins (owner decision 2026-11-10)

PortfolioRank runs its own cleanup instead of relying on the community list being right, and background jobs only work on sites on the current list.

- **Roster sync** (`pipeline/roster.mjs`, run by capture, judge, prewarm and the health check): database rows whose URL is no longer in `feed.json` get `delisted_at`; a URL that comes back is restored.
  Since 2026-11-22 a site the community list drops stays in `feed.json` (see Community list removals), so a row is delisted only by our own removals (`data/excluded.json`) or a respelling.
  The feed build refuses a feed that drops more than 15% of the current addresses (before the data pull request), and the sync refuses to delist more than 15% at once (above the exclusions' 10% cap): the nightly sync job fails, every other job logs a warning and leaves the roster as it is for that run; for a real upstream cleanup the owner runs it once with `LIST_CLEANUP_SHARE` set to the share to allow (for example `0.3`), which raises both and the shrink guard below (the share only ever raises a limit).
  Grading, polls, blog facts and page evidence only use listed rows that passed their last health check, or were never checked (`AI_WORK`); captures, the screenshot refresh and the free measurements use listed rows that are not down, less the sites on the not-answering ladder while its marks hold (`ACTIVE`); the site shows listed rows that are not hidden (`lib/hidden.mjs`), and the comparison pool the home page, `/me`, the grade page and grade reports show keeps every listed row that is not down (`LISTED_NOT_DOWN`).
  After 30 days delisted, `purge-delisted.mjs` deletes the row's R2 screenshots and the row (and its `psi:`/`inspect:` cache entries and its health marks) when we removed the site: its key is in `data/excluded.json`, or the row is an old spelling of a listed row (the same `spellingKey`) or not a web address at all.
  A row whose site is listed under another address (see Respelled sites) is never purged, and neither is any other delisted row (one the community list dropped before 2026-11-22): it is kept and counted in the run summary, so a community list removal can never delete a site.
  Votes and ratings stay: the vote log is the source of truth for ELO, and the leaderboard only shows roster URLs, so rankings stay consistent.
- **Health check** (`pipeline/health.mjs`, every night since 2026-11-16, weekly before): every listed site is checked for loading, parking, blank pages and duplicates, with one plain request per site (the browser only for unclear answers).
  Every failed check takes the one ladder below (the temporary pool), whatever its kind: the site does not answer (paused hosting, a deleted deployment, a dead domain, a refused connection, an HTTP error), or it answers with the wrong thing (parked or for sale, blank, a redirect to a social profile, a blocked capture of a site never captured), or it duplicates another entry; a pass resets to `live`.
  No failed check ever writes a row to the owner's review queue (owner, 2026-11-23: "if something is failing a health check, it doesn't go to review by me").
  Parked includes a home page that is only a redirect made on load (a script whose whole body sets the location, or a meta refresh of at most 5 seconds; at most 8 KB with no text of its own) to a parking service, or to a page on the same domain that is a parking page, such as GoDaddy's `/lander`: the check follows that one redirect with one plain request on the same domain, and the capture judges the page its browser ends on by the same rule (`pipeline/gate.mjs` `parkedPage`).
  Only positive evidence says parked (a parking service's address, a parking phrase on a short page, a parking service's own lander code); a path, a short page, or a page that could not be read is left to the browser.
  The plain request sends a current Chrome User-Agent (worked out from the date) with Accept and Accept-Language; the browser's second opinion sends its own engine's version.
  Inconclusive results leave the state alone: a bot wall (403/429, or a page the capture's own rule calls a bot check), and anything that says nothing about the site, after a retry and the browser (a timeout, a dropped connection, a temporary DNS failure, a browser or check that crashed).
  A definite answer from either opinion (refused, nothing answering at the address, an HTTP error) still counts as a failure, unless the site answers at its own address written another way: when the listed address fails and the address the site ended at on an earlier good read (`final_url`, else the capture's `facts.final_url`) is the same page written another way (only the scheme or a leading www differs; the same path), that address is checked too, and if it passes the site passes, nothing is counted and `health_marks.answers_at` records where it answers ("listed address unreliable" on `/admin/health-pool`; `sameSiteAddress`); while it is set, the profile's Visit link opens that working address (`lib/visit-address.mjs`). Never another host or another page: a host is a move. The case: http://gianlucafiore.it has a stale server among its DNS answers while https://www.gianlucafiore.it serves the site. Only a passing read writes `final_url`.
  A bot wall alone never counts: a site whose capture met a bot wall is never failed for the wall, and a pass of it while it is not failing changes nothing (it stays hidden until a capture gets through).
  A real failure of such a site (it does not load, an HTTP error, parked, blank) counts like any site's, and once it fails and comes back, the owner is asked about its wall once more (owner, 2026-11-23).
  Free-tier apps answering 502/503/504 get a second look after 30 seconds.
  A redirect to another domain is a move, not a failure: the run summary lists moves (and flags targets that don't carry the person's name) so the stored URL can be updated.
  When more than 30% of sites fail, more than 15% are inconclusive, or the browser cannot start at all, the runner is the likelier culprit, so nothing is recorded and the job fails.
  A site the check could not tell about for 28 days running (time, not a number of runs) goes to the owner as an alert on `/admin/alerts`.
  Rows are read after the checks and every write is conditional on them, so a capture, a grade or a review decision made during the run is never overwritten; the nightly capture starts in the same minute, so this matters every night.
  A stored `is_portfolio=false` is never a failed check: a grade with no decision on record is handed to the door (`lib/reviews/door.mjs`), which records it in the review queue.
- **The temporary pool** ([pipeline/not-working.mjs](pipeline/not-working.mjs), owner 2026-11-16 and 2026-11-23): one ladder for every failed health check, whatever the cause.
  At its first failed check a site is `suspect`: out of grading, polls, blog facts and page evidence at once (`pipeline/roster.mjs AI_WORK`, which leaves out every failing site), and out of captures and the free measurements while it is on the ladder (`ACTIVE`, which leaves out only ladder sites whose marks hold); still shown to visitors.
  It is re-checked about an hour later and again the next day, with the same full check (browser included); a pass at any point puts it straight back as `live`.
  Still failing the next day, it is in the temporary pool: health `down`, hidden everywhere a visitor could see it (the list, rankings, tiers, games; `lib/hidden.mjs`), and its profile answers the site's normal not-found page (`GONE_WHERE`).
  Nothing is deleted: the row, the grade, the votes, the ratings and the screenshots stay, so a site that passes comes back exactly as it was (recorded in `health_returns` for the owner's Health pool page).
  A site in the pool is re-checked daily for its first 7 days, weekly to day 30, then monthly, with one check on day 90 itself; it goes to the archive through the weekly export (kind `down`, or `duplicate` for a duplicate) only once a check made on or after day 90 has failed, never on an older one.
  The numbers are constants at the top of `pipeline/not-working.mjs`.
  A check counts as a stage's re-check only when that re-check is due, so two failures on one bad day never skip a stage, and one bad night never hides a site.
  Weak verdicts wait a week (`CONFIRM_WEAK_AFTER_MS`, the #292 review): a blank render, a blocked capture, a redirect to a social profile, a duplicate, "not the site: ..." (a server's default page, a host's placeholder, a maintenance page) and "does not load (the browser's error page)" are confirmed 7 days after the first failure, since the checker itself can cause them (a browser update, a CDN outage); nothing answering, an HTTP error, a parked or for-sale page and a forward to a gambling site are positive evidence and keep the next day.
  The drain (`HIDE_PER_DAY`, 20, about 1% of the list; second review of #292): at most 20 sites are hidden in any 24 hours, oldest first failure first, and of weak verdicts at most `HIDE_WEAK_PER_DAY`, 5 (third review), since a real blank page or duplicate is rare.
  The rest of a day's confirmations wait at stage 2, still shown (`health_marks.pool_held = 'drain'`, "Waiting its turn" on `/admin/health-pool`), and are hidden as places free, so 36 dead sites are hidden over two days.
  No alert: it is the ordinary pace. Each hourly batch reads what is left of the day's allowance, so two batches never pass it between them.
  The spike freeze for strong evidence (`SPIKE_NEW` 100, about 5% of the list, or `SPIKE_CLASS` 50 of one kind of reason, about 2%, within `SPIKE_WINDOW_MS`, 48 hours): counted on NEW first failures (`health_marks.pool_first_at`, never moved), not on the backlog.
  Over either limit, the sites that started failing in that window are held at stage 2, still shown (`pool_held = 'freeze'`), and the owner alert `health-spike-freeze` stands; it is a fault on our side or a host-wide outage (a CDN outage, a host-wide 5xx: HTTP errors are not exempt).
  Once the window holds no spike the freeze lifts by itself and the alert clears; each held site still failing starts its evidence again from that moment (the next day), then the drain's pace.
  The weak freeze (`SPIKE_WEAK` 50 within `SPIKE_WEAK_WINDOW_MS`, 8 days, the 7-day confirmation and a day; third review): a fault in our reader that keeps going (blank renders for 24 new sites a day, never fixed) never makes a 48-hour spike, so weak first failures are counted over 8 days, per kind (`reasonClass`; fourth review), and more than 50 of one kind freezes the weak verdicts of that kind only (`pool_held = 'freeze-weak'`, "Held: likely our reader"), so a cluster of blank renders leaves duplicates or placeholders moving.
  One fault can show as several kinds (45 blank renders and 45 social redirects; fifth review): more than 50 new or held weak sites of all kinds together also freezes, then every kind with at least `SPIKE_WEAK_KIND_MIN` (10) of them.
  Held sites are checked daily; a kind lifts on its own count, and each still failing then needs a full week again.
  No freeze holds forever: a site held `WEAK_HOLD_MAX_MS` (14 days, from `health_marks.pool_held_at`) and still failing is released into the weak drain.
  The freeze alert stands while a kind is frozen, and after a release it stays up, titled "released, hiding N a day", while any site that kind released is still draining or was hidden within the last 7 days (fifth review), so a release never hides real sites with no alert standing (60 sites blank for good: held days 8 to 21, released on day 22, the alert up every day from day 1 to the end).
  The slow leak (`WEAK_HIDES_ALERT` 15 within `WEAK_HIDES_WINDOW_MS`, 7 days; fourth review): a weak fault under the freeze's limit (6 new blank renders a day, 48 in 8 days) would hide real portfolios with nothing said, so more than 15 weak verdicts hidden in a week raises the owner alert `health-weak-hides`, which holds nothing.
  While it is up the weak drain hides only `HIDE_WEAK_LEAKING_PER_DAY` (1) a day, and it clears only when the week's count falls to `WEAK_HIDES_CLEAR` (5) or fewer, then the drain is back to 5 a day (6 new blank a day for 30 days: raised on day 11 with 20 hidden, 39 hidden by day 30 instead of 115).
  Sites nobody can see are left out of all of this (`NEVER_SHOWN_SQL`: status `error` with a blocked-capture reason and no screenshot, already hidden by `lib/hidden.mjs`): they never count toward a weak freeze, the slow leak or the weak drain's allowance, and they go to the pool on their own confirming day, so a release night or a burst of gated submissions raises no "reader failing" alarm.
  Eight genuinely blank sites in a week stay under both and are hidden at the weak drain's pace, with no alert.
  Release night: a row the old weekly-counted rule left failing (`health = 'suspect'`, no ladder) restarts on the ladder with its original first failure (`health_first_fail_at`) as `pool_first_at`, so the one-time restart counts toward a spike only if it really started failing inside the window; its evidence starts that night.
  A dry run (`node pipeline/health-check.mjs --dry-run`) counts them beforehand: its summary's "Restarted on the ladder" section gives the number by kind, and how many fall inside the 48-hour and 8-day windows.
  A blank page that is a challenge with no words (a 202, or the markup of a known bot or captcha service, `CHALLENGE_MARKUP`) is a bot wall, never a failure, and so is a blank render of a site whose capture met a bot wall.
  A bot-walled site that never had a good capture and comes back from a real failure goes back to unchecked, not `live`, so it stays hidden until a capture gets through instead of being shown with no screenshot.
  A site hidden for a blocked capture keeps its capture retries in the pool (`ACTIVE`), since only a capture that gets through can bring it back.
  Every night, each site hidden in the pool whose re-check is more than an hour away gets one plain request; a page that answers with words moves its re-check to now (it can only bring a site back sooner, never fail it), so a site fixed on day 36 is back the next day, not at its day-65 check.
  A site back from the pool rejoins the library and its tiers at once (`rankFromCode`), with the rating it had.
  A re-check that could not tell neither advances nor clears the ladder; the next re-check waits 1 hour, then 2, 4, 8, 16, then a day, and after 28 days of not telling the owner gets an alert on `/admin/alerts`.
  A site in the pool that fails in any way stays in the pool on its cadence; a duplicate's re-check compares it with the address it duplicates, even when that one is not in the same run.
  A removal decided in the review queue stays `down` on any failure, off the ladder; only an Undo or the owner changes it.
  Every new failure starts the ladder at its own time.
  Each site's failure is stamped with the time its own check finished, not the run's start, so the hour's re-check is an hour after the failure it confirms.
  The ladder's marks (in `health_marks`) record the health and check time they were written with, and count only while the row still has both: when anything else changes the row (the review queue's confirm or remove, a hand edit), the marks are void and the nightly run checks the site again from the start.
  A removed site that passes its monthly re-check gets its marks due at once, so the hourly re-check brings it back as soon as the daily sync lists it again.
  The nightly run leaves sites on this ladder to the hourly re-check ([pipeline/recheck.mjs](pipeline/recheck.mjs), `recheck.yml`), so a site is never checked twice in an hour.
  The re-check's own guard is 5 sites that were live at their last check, loaded beside the due ones: when fewer than 3 of them load, or its browser never starts, it records nothing and fails.
  The nightly run's share guards (30% failing, 15% unknown) do not apply to it: its sites are expected to fail.
  An hour with nothing due costs one database query: the workflow counts the due sites with plain `fetch` before any `npm ci` or browser install.
  The Worker's hourly Cron Trigger starts it ([worker/recheck-start.ts](worker/recheck-start.ts), production only): it counts the due sites with the same query and dispatches `recheck.yml` only when at least one is due, so on an empty hour the Worker spends one query and starts nothing (GitHub's fallback schedule, when it fires, then runs its own cheap count: no install, no browser).
  It is the first task of the hour, so a slow task cannot delay it.
  GitHub's own schedule (`:40`) is the fallback, because it is best-effort (it ran 3 times in its first 27 hours instead of 27): a scheduled run skips when a Cloudflare-started run succeeded or is still going in the last hour, and runs when there is none (no `GITHUB_DISPATCH_TOKEN`, or the Worker is down).
  A refused dispatch is tried once more, then goes to Sentry, and the next hour tries again.
  A count that cannot be read starts the workflow anyway (it counts again) and is reported.
  Without the token nothing starts and the fallback does the work; the night raises the owner's alert about the token.
  A run takes at most 120 due sites, oldest due first, 8 at a time, writes each batch as soon as its checks are done, and starts no batch after 20 minutes; the rest stay due for the next hour.
  Each site is stamped with the real time its own check finished.
  A bot wall alone and checks that could not tell never enter the ladder.
  Nobody is emailed about a site hidden or back: the owner sees counts in the job summaries and the lists on `/admin/health-pool` (the pool, the archive and what came back in the last 30 days; `lib/admin/health-pool.mjs`).
  When this shipped, nothing was adopted: a `suspect` row starts the ladder at its next failed nightly check, like any first failure (hidden the next day if it still fails); a `down` one (from the old weekly-counted rule, or not working with void marks) stays hidden and, at its next failed nightly check, joins the pool as in it since its first failure (archived on a failed check on or after day 90 from then).
- **The archive** (owner, 2026-11-23: "after 90 days, it gets put into the archived section ... once a month to see if they pass any health checks"): the `down` and `dead` entries of `data/excluded.json` (`inArchive`), never a `not_portfolio`, `duplicate` or `owner_request` one, nor one `decided_by` the owner.
  The weekly export checks each one due (`archiveCheckDue`) on days 7, 14 and 21 after it was archived, then every 30 days, with the same full check (browser included; free, no Gemini); an entry written under the older 91-day rule is still checked within 30 days of its last check.
  One that passes leaves the archive: it is taken out of `data/excluded.json` and recorded in `data/additions.json` as a site our list keeps (`left_community_list`, which the feed build drops when the community list has it), so the next sync lists it again even when the community list dropped it meanwhile.
  It comes back as a new site, at any point after it was archived (owner, 2026-11-23: "It can't keep its own votes. We don't know if it's the same thing."): captured, measured and ranked from code (`rankFromCode`) like a site listed for the first time, with no old votes, rating, tier, grade, face-off history, likes, claim, owner verification or review decisions.
  The old site's rows move out of its way when the check passes ([pipeline/archive-return.mjs](pipeline/archive-return.mjs) `retireArchivedSite`), to the closed-off key `archived:<day>:<address>`, which is never a web address, so nothing lists it: the old row (purged with its screenshots 30 days on), the vote log (both sides, the pair key, the star counts), `tier_ratings`, the old ELO `ratings`, the ranking tables, comparisons, likes, list items, the claim log, review rows (a waiting one closed first), grade history and capture changes.
  The old claims, owner verification, waiting re-grade and visitor reports are deleted (the claim log keeps the history), and so is its state (health marks, refresh backoff, freshness, parked night items, cached Lighthouse); logs (night summaries, the Gemini log, past polls and quizzes, visitors' own grade requests) are left as they are.
  No other site's rating moves: the ratings are replayed from the vote log, and the closed key plays the old site's part move for move (an archived site is off the list, so it has no starting seed either way); `tests/archive-return.test.mjs` checks it on day 5 and day 200.
  A site back from the temporary pool, never archived, keeps everything: the same site having a bad week.
  An inconclusive archive check is not a pass; the checks run 8 at a time, at most 40 a run, and none starts after 15 minutes.
  A page that answers is back only when it carries the listed person's name or the code finds strong portfolio signals on it (`STRONG_SIGNALS`, 4 of 6, `pipeline/portfolio-guard.mjs`: a person who signs with a handle; third review of #292, since a return starts fresh and goes through the door, which judges a page that names the person but is not their portfolio).
  The name test (`carriesName`): every name word of 3 letters or more, whole words, together, in any order, a later one allowed as its initial with a full stop and middle names allowed out, in the title or the first 2,000 characters of text; on the benchmark's saved pages it passes 113 of 135 real portfolios, the rest showing a handle or a brand instead of the name; a name in a script written without spaces, such as Chinese, matched as written; a one-word name, or a name of only short words ("Ed Li"), only in the title or the first heading; the address never counts, since a re-registered domain keeps the name in it.
  Detectors can veto a return in `RETURN_VETOES` (`pipeline/exclusions.mjs`): today a forward to another domain that carries none of the name; the reading-fixes branch adds its hijack and parking detectors there.
  And, for an entry archived for a blocked capture, when its words and links show a site by the capture's own rule (`capturedBlocked`, with the page's outbound, own-page and contact links, so a short page that links out counts); otherwise it stays archived and the entry records what was found (`found`: the day, the address, the title, why), which `/admin/health-pool` shows to the owner.
- **Portfolio-likeness** (`pipeline/signals.mjs`, part of the health check): from each loaded page's HTML (the rendered DOM for single-page apps) it records six yes/no signals in `portfolios.signals`: projects/work section, about, contact (mailto, form or social links), resume/CV, a GitHub profile link, and the person's name in the title or h1.
  A page the health check loads in the browser (`pipeline/render.mjs`) is read once its text has rendered and held still for 2 seconds (`settleText`, 10 seconds at most): read a second after network idle, 13 of 70 sampled sites still showed almost no words and scored as near-empty pages.
  Buttons and other non-link controls count with their text, aria-label, title and image alt ([pipeline/page-controls.mjs](pipeline/page-controls.mjs), one linear pass over the HTML): a button labelled "View Resume" or "Download CV" is a resume ("Resume slideshow" is not), a button that opens a github.com profile is a GitHub link (the word alone, as in "Sign in with GitHub", is not), and a "Works" or "My work" tab is a projects section (a bare "Work" tab is not).
  A page with at most one is flagged `needs_review` and its signals are marked `unread` (the code could not read this site): never removed, hidden, pooled or sent to the owner's review queue for it, listed in the run summary, and graded first by the rubric so Gemini's `is_portfolio` confirms or clears it.
  A listed site that is already graded is never graded again for it (owner, 2026-11-16: "Listed sites, health check only"), and since 2026-11-23 low signals alone write no review row (the orchestrator's default from the evidence, the owner's to overrule: dustinbrett.com, a well-known portfolio drawn as a desktop, reads 0 of 6; all 15 low-signal sites of that day load and were graded portfolios); the old "signals collapsed" rows close by themselves.
  The other way round, a grade that says `is_portfolio=false` for a page with at least 4 of the 6 signals is not acted on ([pipeline/portfolio-guard.mjs](pipeline/portfolio-guard.mjs), applied in `gradeRecord`): it is stored as a portfolio, so it stays listed and ranked, with the AI's answer in `ai_is_portfolio` and the reason in `review`, and the night writes a pending review row for the owner (the door, below).
  The health check keeps `needs_review` on such a held site until the owner decides, and a removal decided in the review queue stays `down` with its own reason whatever the check sees (a load, an error or a duplicate; it is never turned `suspect` and shown again, and never put on the ladder).
- **Exclusions**: planned once a week (`EXPORT_EVERY_DAYS` in [pipeline/exclusions.mjs](pipeline/exclusions.mjs) `weeklyExport`; the full check runs nightly, the export does not) and kept in the cache table: every night applies it to the files again until main carries it, because the workflow rewrites its pull request from main whenever any data file changes; it counts as done only once it has landed.
  The plan keeps only which sites it chose; every night the entries come from that night's state, so a site that recovered, or whose removal was undone, after the plan was made is never exported.
  Sites 90 days in the temporary pool (the archive) and removals decided in the review queue are appended to `data/excluded.json` as `{url, name, reason, kind, removed, first_failed, last_checked, checks}` and dropped from `feed.json` in one bot pull request (branch `data/health-exclusions`, auto-merge), at most 10% of the list at once; sites back from the archive go into `data/additions.json` in the same pull request.
  `generate_feed.py` reads both these objects and the older plain URL strings.
  `/removed` lists them with the reason and date; takedown requests are counted there but never named.
  A bot-walled site and a "not a portfolio" with no decision on record are never added.
  The archive's entries (`down` and `dead`) are checked again as described under The archive; a paused Vercel deployment is recorded as "HTTP 402: deployment paused".
  When a row is purged (30 days off the list), its health marks go with it.
- **Site visibility** (`lib/roster.ts hiddenUrls`): a roster site is hidden when it is not working or confirmed down, or when its capture failed and the health check hasn't passed it since.
  Hidden sites are left out of browse and search, the boards, face-offs and games, the sitemap, public lists, polls (an existing poll keeps the option and its votes, without the screenshot or link) and the home page; the boards' shown ranks are renumbered by the run that hid or showed a site (any change of the hidden rule), and the run drops the cached games and grader pools in the same write.
  The hourly Cron Trigger brings the cached copies of every profile the check hid or showed in line (`health_marks.purge_pending`, set when the write happens): it asks the app to revalidate its own copy (`/api/internal/revalidate-profiles`, the Worker's token only), asks the app for the page, and purges the edge 100 at a time; the mark is cleared only once the app answers as it should (not found, or the page), so a stale copy the edge took in between is purged again the next hour.
  Captures that fail are retried with backoff (1, 2, 4, 8, 16, then 30 days), and a passing health check schedules a recapture at once, so one transient error never hides a site for good.
- **Owner review queue** ([lib/reviews/store.mjs](lib/reviews/store.mjs), `/admin/review`): a re-check (the first is "recheck-543") writes one `status_reviews` row per site whose listed or ranked state it would change, with fresh screenshots, each grader's verdict, the code's signals, the group and the reason.
  Rows where the graders agree come ticked; disagreements are flagged and unticked; nothing changes until the owner confirms.
  Confirm goes through the paths above: a "not a portfolio" grade with a tier is kept and flipped (the AI's answer in `ai_is_portfolio`, the owner's decision in `review`, re-ranked with `rankForWrite`), one without a tier is cleared for the nightly grade queue, a site held out only for its grade gets its health back, a broken one gets a recapture, and a delisted one goes into `data/additions.json` through the daily upstream sync (and the health workflow's pull request, [pipeline/review-additions.mjs](pipeline/review-additions.mjs)).
  A remove stores "not a portfolio" and takes the site off the list at once: health `down` with the health check's own plain reason ("AI grading says this is not a portfolio", plus "(confirmed by the owner)" for the owner's), so it is hidden now and the health run's weekly export moves it to `data/excluded.json` as `not_portfolio`, where who decided goes in `decided_by` and `evidence` (`removalDecider`), never in the public reason.
  A site has at most one open row in any group: the door closes older open rows (status `closed`, with the reason) when it writes a newer grade's row.
  Only the owner's own Confirm is a verdict that holds over later grades (`ownerVerdict`, read at the door); a rule's apply is recorded as the rule's (review kind `rule_applied`, never `owner_confirmed`), and who decided and when is kept on the row.
  The door ([lib/reviews/door.mjs](lib/reviews/door.mjs), owner 2026-11-16): every AI grade is stored through it, in the night run and in the fallback grader (`judge.mjs rubric` on GitHub Actions); the one-off `scripts/regrade-not-portfolio.mjs` no longer writes.
  A Gemini "not a portfolio" with fewer than 4 code signals, or with a junk rule hit ([pipeline/junk-rules.mjs](pipeline/junk-rules.mjs), which the guard does not protect), is written as a held grade with its row in one write and removed at once by `rule:gemini-not-portfolio` through the "remove" path above, as `auto_applied`, with Gemini's notes, the signals and the screenshot on the row; the fallback grader leaves the removal to the hourly rule.
  The address rule's host part (`hostNotPortfolio`: a code host or gist; any Substack, Medium or Linktree page, subdomains included; other link-in-bio pages; never a hosting place or site builder such as vercel.app, netlify.app or github.io) is read on the listed address and on the address it ends at after its redirects (`addressNotPortfolio`: the health check's `final_url`, else the capture's `facts.final_url`), so a custom domain that forwards to a GitHub profile is caught (git.id.au, 2026-11-23) while one that forwards to its own `name.github.io` site is not; it runs on every grade, whatever Gemini said, and over every listed site in the night's free part (`addressRows`, so ungraded sites are seen while grading is paused; the sites that night's grade will take are left to the door); a Gemini "yes" on such an address, or a site never graded, takes the same ladder and is removed by `rule:not-a-portfolio-address` (Gemini's own "yes" kept in `ai_is_portfolio`), with the public reason "Its address is not a portfolio page (...)", while a site an earlier grade or a rule called a portfolio waits for the owner.
  The brake (`addressBrake`): at most `ADDRESS_AUTO_PER_NIGHT` (5) rows a night (held or automatic, roster and door together) and `ADDRESS_AUTO_PER_WEEK` (10) automatic removals in 7 days, not counting any the owner undid; above either every row of that night waits for the owner, a pending held door row holds the site at any later grade, and the owner alert `address-rule-brake` stands while any such row waits (`addressBrakeConditions`, read from the review queue), also on a night whose rows are all held with no automatic removal among them.
  The admin or login path part stays a junk rule beside a Gemini "no" only.
  A "no" with 4 or more signals, with signals the code never measured, or against an earlier decision (the owner undid or rejected a removal, a rule listed the site, or an earlier grade called it a portfolio), keeps the site listed and waits as a pending row.
  The owner's "Keep on the list" on such a row (the `reject` action) settles the grade as his choice to keep it (review kind `owner_kept`), so the health check stops re-flagging it; Undo of it restores the hold.
  The review page's buttons say what happens to the site, from one place (`components/admin/review-labels.ts`): a removal row has "Take off the list" and "Keep on the list", a bring-back row "Bring back" and "Leave it off", a check-only row "Mark checked" and "Dismiss", with one line beside them saying what each does.
  A waiting removal the hourly rule picks up later is re-checked first: a newer grade, a grade that says portfolio, a settled hold or an owner decision since closes it without acting (status `closed`, with the reason, under Decided).
  Undo of a removal brings the site back at every stage: before the weekly export it never left the feed; after it, the daily sync's relist step ([pipeline/review-additions.mjs](pipeline/review-additions.mjs), `undoneRemovals`) lifts the `not_portfolio` exclusion and lists it again through `data/additions.json`.
  The night's free part also writes a pending row for a bot-walled site that was never captured or graded (the "review" kind: Mark checked records the look, nothing else changes), once: after he decided it, no check writes another row for that wall (a re-capture that meets a bot check again included) until the site has failed a real health check and come back; a site failing its checks gets no row.
  First it closes every pending row whose reason no longer holds, with the reason recorded (`closeStaleReviews`, `decided_by` `rule:no-longer-holds`): every "signals collapsed" row (low signals no longer go to review), and a bot-wall or blocked re-capture row once a capture got through after it was written; the capture closes them too, the moment it stores a good capture.
  On the queue as it stood on 2026-11-23 (46 pending rows), the first night closes 42 "signals collapsed" rows and 2 of the 4 bot-wall rows (imvinay.com and ilkeozs.info, captured since), and leaves the 2 still behind their walls; every night after finds none, and decided or undone rows are never touched (`tests/pool-and-archive.test.mjs`, on a copy of those rows).
  So what reaches the owner's review now is only a judgment call: a model's "not a portfolio" on a site accepted before (or one the code disputes), an address-rule hold, a visitor's report, and a first-time bot wall.
  The owner's rule ("if something passes the test, I don't need to review it; only if it fails"): with the launch switch `REVIEW_AUTO_APPLY` ([lib/reviews/flag.ts](lib/reviews/flag.ts), `"true"` in production by the owner's decision: "If the graders agreed, it should be confirmed automatically."), the hourly cron ([worker/review.ts](worker/review.ts)) applies every pending row that passes (`passesRule`: a relist both models call a portfolio, each model's batched answer or else its one-at-a-time one, with no junk rule and no blocked or failed capture) the same way as Confirm, as status `auto_applied` by `rule:both-pass`.
  The same switch governs the door's removals: the night applies them at once when it is on, and with it off they wait, and the hourly cron applies them once it is turned on (`ruleFor`).
  Fails, disagreements, rows a model never answered, blocked captures and junk rules wait for the owner.
  Every apply keeps the site's state before it, so Undo on the page's "Applied automatically" list restores it exactly (a changed grade is written back with history and its tier membership follows), records `undone_at` and `undone_by`, and returns the row to pending for the owner; the rule never applies it again, and a relist it had added leaves `data/additions.json`.
  Every decision on the page asks first, in the page (a second click acts; Esc cancels), and names what happens and when it shows: off the list at once for a remove, back in the rankings at once for a graded relist, after the next daily sync for a delisted one, after its next capture for a broken one, ranked after its first nightly grade when it was never graded. Confirming many rows applies 8 at a time on the server and shows its progress.
  Every decided row (the owner's, the rule's, or another rule's such as `rule:duplicate`) is listed under Decided with Undo: it goes back to pending, `undone_at` and `undone_by` are recorded, and what it changed is reversed: exactly when the apply kept the state before it, and for an apply from before that (the owner's 13 November verdicts) the grade only, from `rubric_history`, with the rest reported on the row; a rejection, a "Mark checked" or a rule's row changed nothing, so only the row moves.
  While rows wait, the Monday goals email carries their count and the link (see Owner goals).
- **Feed shrink guard**: `generate_feed.py --max-shrink 0.05` refuses to write a feed more than 5% smaller than the current one, which fails the sync run instead of wiping the list.
  Since a site the community list drops stays on the feed (see Community list removals), the same 5% also limits how much of our list the community list may drop in one night: a README cut short or rewritten to new addresses is refused instead of filling the record.
  `LIST_CLEANUP_SHARE` raises the limit for one run (see Roster sync).
- **Nothing is reported to the community list**: the owner's decision.
  The list runs its own link checker every Saturday that removes broken and parked links, and PortfolioRank only reads it.

#### Community list removals

Owner, 2026-11-22: "a community list remove shouldnt change anything on our side".
The community list mostly drops lines through its own automatic "Broken Links" reports (paused hosting, a 404, an expired domain), which says nothing about whether the site is a portfolio; and "if people want to remove their portfolio from our site they have to go through our claim process".

- **The rebuild keeps the site** (`pipeline/build-feed.mjs` `buildFeed`): a site on the current `feed.json` that the README no longer has is carried into the new feed and recorded in `data/additions.json` as `{ name, url, tagline?, source: "left_community_list", left_on }`, `left_on` being the day the rebuild first saw it gone.
  The sync workflow already commits `additions.json` with `feed.json`.
- **Not carried**: a site in `data/excluded.json` (by `listKey` or `spellingKey`), an old spelling of a site the new feed has under the same `listKey` or `spellingKey` (a respelling: its old row is retired as before, see Respelled sites), and an address that is not a web address (`pipeline/list-key.mjs` `isWebAddress`: README lines an older parser misread, such as `<[Portfolio-Link](https://khushm.netlify.app` or `https\://shreyanshportfolio.in`).
- **The record is the source**: a recorded site is listed every night from `additions.json`, even if something took it out of `feed.json`.
  A recorded site our exclusions keep out stays recorded, so lifting the exclusion (an undone owner removal, a removed site that passes its re-check) lists it again.
  A recorded site the README lists again leaves the record and is listed once, from the README (with the feed's spelling when the list respelled it).
- **From then on our own machinery decides**: the health check hides and shows it like any listed site, and only our exclusions (dead, down, duplicate, not a portfolio) and an owner's removal through the claim process take it off.
- **Guards**: more than `--max-shrink` (5%) of the current feed dropped by the community list in one night is refused (without `--max-shrink`, 15%); `LIST_CLEANUP_SHARE` raises it for one run.
  The job summary ("Left the community list") lists each site that stays, each back on the list, and each address not kept.
- **The 25 sites dropped before this rule** (stamped delisted on 2026-11-10 and 2026-11-16) were recorded by hand on 2026-11-22, with the spelling, name and tagline of the last `feed.json` that had them and the day that `feed.json` lost them; the next sync lists them again with their grade, votes and screenshots.
  The monthly upstream report (`upstream-removals.yml`) was removed.

## When checks re-run

Owner decision of 2026-11-22 ([docs/DECISIONS.md](docs/DECISIONS.md#infrastructure)): a check is due by age or by a person's request, never because the page changed.
Nothing watches pages for changes: the hourly page fingerprints (decided 2026-11-11, never switched on in production) were removed once a site came to be graded once (2026-11-21).
The rule and its numbers live in one place, [lib/freshness.mjs](lib/freshness.mjs).

**The rule, for every check on a portfolio:** reuse the stored result until one of these holds:

- the admin pressed "Re-measure" on the portfolio's page, or its verified owner asked for a new capture, after the result was measured (`site_freshness.forced_at`);
- the result is older than its maximum age (below);
- the result is a failure and its short retry window has passed.

| Check | Where it is stored | Maximum age | A failure is retried after | When a due result runs again |
| --- | --- | --- | --- | --- |
| Lighthouse (PageSpeed) | `cache` `psi:<url>` (phone) and `psi-desktop:<url>`: each the average of three runs (two for a row stored before, one for a visitor's check), with the run count, each run's performance score and the date | 90 days (a result of one run, stored before two runs a device or by a visitor's speed check, is measured again too; a row of two runs stands until it is due) | 20 hours (the job's own rule for a device that failed) | Only in the daily `prewarm.yml`, which calls PageSpeed itself and writes the rows (needs the `PSI_API_KEY` Actions secret; it runs the released code): never on a view. A page view shows what is stored, or "Not measured yet". The job puts sites the admin asked to re-measure first, then never-measured sites, then the oldest, and measures only the devices that are due. |
| Polish checklist and share card | `cache` `inspect:<url>` | 30 days (the share image and favicon can break on their own) | 1 hour | On the next view, and `prewarm.yml` |
| Project link checks | `portfolios.facts` (`facts_at`) | 30 days (links rot without the page changing) | the next night | Tonight's free checks (`evidence.mjs --links`, up to 120 a night) |
| Screenshots, page text and facts (the capture) | R2 and `portfolios` (`captured_at`) | 90 days | a growing backoff (`refresh_failures`) | Tonight's free checks (`capture.mjs --refresh`, up to 150 a night, asked-for sites first) |
| "Grade my portfolio" free checks | `cache` `grader:quick:<site>` | links 30 days | 10 minutes (the visitor may have just fixed the site) | A request is a grade: the page is always fetched again, and only its link checks are reused while the grader's page fingerprint is unchanged |

A nightly re-capture that fails keeps the good stored capture and waits out a growing backoff (`refresh_failures`) before it is tried again, unless the admin or the owner asks again after that failure.

The state is `site_freshness`: per address `forced_at`.
Its other columns (`hash`, `checked_at`, `attempted_at`, `changed_at` and the rest) held the removed fingerprints: nothing writes or reads them any more, and their rows stay.
An old row's `changed_at` never makes anything due.

**What people see:** under Lighthouse and the polish checklist, "Measured on <date>", with "updating in the background" while a due polish result runs again. Lighthouse never updates in the background: a site the daily job has not measured says "Not measured yet".
**The admin:** a "Re-measure" button on every portfolio page (shown only to `ADMIN_GITHUB_ID`, `POST /api/admin/remeasure`): it asks, and the next daily prewarm measures Lighthouse for that site first.

## End-of-day run

Owner decisions of 2026-11-10 ("people first, AI with the leftovers"); the reasons are in [docs/DECISIONS.md](docs/DECISIONS.md#gemini-budget-one-key).
Gemini's free quota resets at midnight Pacific and unused requests are lost, so people's requests get the day and background AI gets what is left, once a night, just before the reset.
GitHub's own schedule starts jobs 4 to 10 hours late, so the clock is Cloudflare's.

| When (Pacific) | Where | What |
| --- | --- | --- |
| All day, as they arrive | Worker and `grade.yml` | People's grade requests ("Grade my portfolio" below, [pipeline/people.mjs](pipeline/people.mjs)): the whole day's quota minus the evening reserve, 3.5 only; a request 3.5 can't answer waits in a queue |
| Every hour at :15 | Worker cron | Finishes queued people's requests when 3.5 is available (their report emails go out on the grader's next tick), then the image library's hourly batch: up to 2 images, none from 20:00 to midnight ([worker/library.ts](worker/library.ts)), then starts the not-working re-check on GitHub Actions when a site is due ([worker/recheck-start.ts](worker/recheck-start.ts)) |
| Every 5 minutes | Worker cron | The grader's tick ([worker/grader.ts](worker/grader.ts)): report emails, captures that didn't start, requests waiting for a later day, cleanup; nothing while `GRADER_ENABLED` is off |
| 20:30 | Worker cron, Workflow `portfolio-rank-night` | Starts tonight's run ([worker/night.ts](worker/night.ts)) |
| 20:30 to 21:15 at the latest | GitHub Actions, started by the Workflow | The free checks: `sync-upstream.yml` (feed, capture of new sites, re-capture of up to 150 sites whose screenshots are due, page evidence, link checks that are due); every night also `health.yml` (not waited for) |
| Then until 23:30 | Workflow | The AI stages, in order, on what is left ([pipeline/night.mjs](pipeline/night.mjs)) |
| 23:30 | Workflow | Hard stop, 30 minutes before the reset; the summary and owner alerts |
| Then | Workflow | Roll-ups and retention of the log tables ([pipeline/retention.mjs](pipeline/retention.mjs)): `gemini_requests` older than 90 Pacific days becomes `gemini_daily`, `night_runs` older than 180 days and the free-text reason of comparisons older than 90 days go |
| Mondays 08:00 or 09:00 | Worker cron `0 16 * * MON` | Model watch (below): Google's model list, deprecations and release notes; no Gemini generate calls |

The cron: Cron Triggers run in UTC, so `wrangler.jsonc` has `30 3 * * *` (20:30 under daylight time) and `30 4 * * *` (20:30 under standard time); the handler starts the run only from the one that is 20:30 in Los Angeles, so the run starts at the same local time all year ([pipeline/budget.mjs](pipeline/budget.mjs) `isNightStart`, tested for every day of 2026 and 2027).
The Workflow instance is `night-<Pacific date>` and the night is claimed in the `night_runs` table, so a night runs once: a failed or stopped run never restarts itself.

### The stages

| Order | Stage (job name in `gemini_requests`) | Works on | Cap a day | Time cap |
| ---: | --- | --- | ---: | ---: |
| 1 | Grade new sites (`grade-new`) | listed, captured, ungraded, with page text and facts, plus the re-grades people asked for (first, once the site is captured again; "Games, badges, claims" below); a site whose screenshot was missing comes back once it is captured again; every answer goes through the door (the owner review queue, above) | 300 | 60 min |
| 2 | Content (`content`) | the weekly polls (below): at most one request a night and two a week; then, while `CONTENT_MODE` is not "off", the content engine (below): the week's pick on Sunday, one post on Monday and Wednesday nights | 100 | 30 min |
| 3 | Image library (`library`) | no work in the night: the cap for the library's Gemini checks, which run once a day on the hourly cron, only in the UTC hour `LIBRARY_RUN_HOUR_UTC` (23, so 23:15 UTC, 3:15 pm Pacific in winter), using whatever the owner's Make now left of the 40 AI images a UTC day and stopping before 23:55 UTC; [docs/CONTENT-ENGINE.md](docs/CONTENT-ENGINE.md#the-image-library)) | 40 | 25 min |
| 4 | Experiments (`experiment`) | none scheduled | 50 | 15 min |

A site is graded once, when it is added, and never re-graded automatically (owner, 2026-11-16 and 2026-11-21): the "grade changed sites" and "re-grades" stages were removed on 2026-11-22.
Their old requests keep their job names (`grade-changed`, `regrade`) in `gemini_requests`, and a `GEMINI_BUDGET` key for a stage that no longer exists is ignored.
No stage compares sites: the "AI ranking comparisons" stage was removed on 2026-12-13 with the AI comparison job ([RANKING.md](RANKING.md)); its old requests keep the job name `compare` in `gemini_requests`, and a `GEMINI_BUDGET` key for it is ignored.
Human face-off votes use no Gemini and are never scheduled.
Rows without page text and facts (captured before rubric v2) are measured by the free checks (`pipeline/evidence.mjs`, which needs a browser) and graded the same night.

### The budget accountant

[pipeline/budget.mjs](pipeline/budget.mjs) is the only place that decides how much Gemini a job may spend.
It counts `gemini_requests` since midnight Pacific, retries included.

- A background stage may spend min(its cap minus what it used today, the quota left minus the reserve).
- The reserve is max(25, 2 x people's requests in the last hour): it grows with demand and is never spent by the background.
- People may spend everything left minus the reserve until 20:30, and the reserve too from then on.
- The run works in batches of 20 requests and re-reads the quota and people's demand before each one; when people sent a request in the last 10 minutes, it pauses 5 minutes.
- Re-grade requests (people): once every 7 days, at once when the page changed after the last grade (`regradeAllowed`).
- Settings: `GEMINI_BUDGET` (JSON over `DEFAULT_PLAN`: reserve, batch, caps, time caps, retry budget), a Worker variable and a repository variable for the manual fallbacks; `GEMINI_DAILY_QUOTA`; `GEMINI_RPM` (8 a minute).
- `judge.mjs` and `eval-rubric` ask the same accountant, so a manual run never takes the reserve.

### No endless retries

- Each request: the client's own retries for a busy 3.5 (10, 30 and 60 seconds) and for per-minute limits.
- Each night: at most 20 retries in total; past that the run stops for the night.
- Each stage: 5 failures in a row stop it for the night (the circuit breaker), and the next stage starts.
- Each batch: no new item after 10 minutes of wall clock (`batchMinutes`), so a stalled Gemini never runs a Workflow step past its 20 minutes; single-site grading requests time out after 60 seconds (`requestTimeoutSeconds`), comparisons and posts after the client's 120.
- Each item: tried once a night; an item that fails on 3 nights in a row is parked in `night_item_failures` and listed in every summary until someone deletes its row.
  A busy 3.5 is not the item's fault and never counts towards parking.
- A spent daily quota stops the run as waiting for tomorrow, never as a failure; a rejected key fails it.

### The summary and the admin view

Each run writes its summary to `night_runs` and to the Worker's logs: the estimate at the start (requests and minutes at the pace), the actual at the end, each stage's requests, results and minutes, why it stopped, and the parked items.
It also lists the sites the night touched (`summary.sites`, at most 50 each, with full counts in `sites.counts`): graded with their verdict, removed automatically, sent to review, failed and set aside, and counts the new sites waiting for a newer capture after a missing screenshot (`summary.missingImage`).
Every request in `gemini_requests` names the site it was for (`item`) where the stage works on sites.
`GET /api/admin/quota` (only for the GitHub account whose numeric id is `ADMIN_GITHUB_ID`) returns Gemini use by quota day, job and model for the last 30 days, what each stage and people may spend now, the last 14 runs, parked items, owner alerts and people's queue; the redesign's admin page will show it.

### Owner alerts

After every run, [pipeline/alerts.mjs](pipeline/alerts.mjs) checks: the quota used up before the run, a stage stopped by the circuit breaker, parked items, and traction (people's grade requests or human votes in a day past `ALERT_TRACTION`, default 50 and 300).
A condition that holds sends one email a day, every day, until it clears; the state is the `owner_alerts` table.
They go through Cloudflare Email Service and the shared email gate ("Grade my portfolio", Email) to `OWNER_EMAIL`, the owner's verified address, which is free and doesn't count against the monthly sends.
Until `OWNER_EMAIL` is set the sender is off: alerts are recorded, logged and shown in the admin view, and none is marked sent; a send the gate refuses or the provider fails stays unsent and is tried on the next run.

A night that never runs can't check itself, so the hourly cron (`15 * * * *`) also runs a dead-man check ([pipeline/night-watch.mjs](pipeline/night-watch.mjs)) on the latest night that should have started.
It raises `night-watch:missed` when that night has no `night_runs` row an hour after 20:30 Pacific (the cron didn't fire, the Workflow couldn't be created, or `GEMINI_API_KEY` is missing).
It raises `night-watch:stuck` when the night still says `running` an hour after its hard stop and its Workflow instance is not paused; a run the owner paused on purpose is left alone.
Both clear once a later night finishes.
Creating tonight's Workflow treats only the duplicate-id error as "already ran"; any other error is logged as `night.cron.failed` and reaches Sentry.

### What stays on GitHub Actions, and why

- Capture and the health check load sites in Playwright's Chromium, which a Worker can't run; they stay on Actions and the Workflow starts them with a `workflow_dispatch` (the Worker secret `GITHUB_DISPATCH_TOKEN`).
  Without the secret, the start is skipped with one log line and the AI stages work with what is already captured.
- Measuring page evidence for old rows needs a browser for client-rendered pages, so it runs in the free checks too.
- Grading, comparisons and the board rebuild run on Cloudflare: they need only the database (libSQL over HTTP), the `SHOTS` bucket and `fetch` to Gemini.

### Polls

Owner decision of 2026-11-10 ([docs/DECISIONS.md](docs/DECISIONS.md#polls)): one poll a week that people vote on, written from PortfolioRank's data.
The back end is built; the poll card on home and the `/polls` page come with the redesign.

- **Weeks:** each poll owns one Pacific week, Monday 00:00 to the next Monday 00:00 ([lib/polls/week.mjs](lib/polls/week.mjs)); its id is that Monday's date.
- **Kinds:** `hero` (two real screenshots side by side, "Which hero section is better?", options Left and Right with the portfolio's URL) and `text` (2 to 4 written options).
- **Every night, free** ([pipeline/polls.mjs](pipeline/polls.mjs) `schedulePolls`, called by `planNight` before the AI stages): this week has a poll, and so does next week when it starts before the next run.
  When nothing was written ahead, code makes one without Gemini: a hero poll between two sites with a Tier in the S or A family whose screenshots exist, or the next unused evergreen text poll.
  It also deletes per-person vote rows 30 days after a poll closes (the totals stay) and old rate-limit windows.
- **Content stage, Gemini** (`pollsContent`): when fewer than 2 future weeks have a poll, one request to 3.5 Flash-Lite writes 4 candidates from aggregate data only (percentages of graded sites with a resume link, GitHub link, contact and so on; never a name or a site).
  Code then checks each one: known kind and topic, question length, 2 to 4 distinct options, no negative wording, no links, handles or roster names or domains, not a repeat of any earlier poll, at most one hero poll; code picks the hero poll's two sites (S or A only, not shown in the last 12 weeks, screenshots checked in R2).
  Up to 3 accepted polls get the next free weeks.
- **Limits:** one generation a night, at most 2 requests in any 7 days (retries included), recorded in `poll_generations` with what was proposed, accepted and rejected and why; the Content stage cap in `GEMINI_BUDGET` (set it to 0 to stop generation) still applies.
- **Tables** ([lib/polls/schema.mjs](lib/polls/schema.mjs)): `polls`, `poll_options` (with the running total, kept by a trigger), `poll_votes` (only for the one-vote rule), `poll_generations`, `rate_limits`; all but `rate_limits` are in the nightly backup.
- **Withdrawing a poll:** set its `status` to `withdrawn`; it disappears from every API and keeps its week, so nothing replaces it automatically.

The API ([app/api/polls](app/api/polls)):

| Request | Answer | Cache |
| --- | --- | --- |
| `GET /api/polls?past=12` | `{ active, past, at }`: this week's poll or null, and closed polls newest first (1 to 52) | public, 60 s, and the Worker's edge cache |
| `GET /api/polls/<id>` | `{ poll }` for an active or closed poll; 404 for an unknown, upcoming or withdrawn one | public, 60 s, edge cache |
| `GET /api/polls/<id>/vote` | `{ mine, open, turnstile }`: the visitor's own option index or null | private, no-store |
| `POST /api/polls/<id>/vote` `{ option, turnstileToken? }` | 200 `{ mine, poll }` with fresh totals; 409 `already_voted` with `mine`; 400, 403 `bad_origin` or `turnstile_failed`, 404, 410 `closed`, 429 `rate_limited` | private, no-store |

A poll is `{ id, kind, question, detail, opensAt, closesAt, status, total, options: [{ index, label, votes, percent, site? }] }`, where a hero option's `site` is `{ url, name, domain, path, shot, hero }` (`hero` is the screenshot's URL, null without one).

- **One vote per visitor:** per signed-in account and per browser (the signed `pr_anon` cookie, issued on the first vote), enforced by unique indexes, so concurrent requests can't vote twice.
  Signing in or out on the same browser, or using the same account on another browser, doesn't give a second vote.
- **Guards on a vote:** the `Origin` header must be the site's own; at most 20 attempts per browser and 60 per IP an hour (`rate_limits`, the IP stored only as a keyed hash); Cloudflare Turnstile (widget action `poll-vote`); the deployed Workers refuse a vote while the `TURNSTILE_SECRET_KEY` secret is missing, and only local runs skip it.
- **Privacy:** no API returns who voted for what; results are totals and percentages.
- **Results feed:** `pollResults(db, { since })` in [lib/polls/store.mjs](lib/polls/store.mjs) returns closed polls with totals, the winning option and the margin in points, for the content engine and the AI vs people comparisons; the public `past` list carries the same totals.
- **Turso reads:** a public read is a handful of indexed rows, at most once a minute per data center; a vote is one insert (plus the trigger's update) and two rate-limit upserts.

### Content engine

The automatic blog's back end ([docs/CONTENT-ENGINE.md](docs/CONTENT-ENGINE.md), [pipeline/content/engine.mjs](pipeline/content/engine.mjs)), built and off.

- **The switch:** the Worker variable `CONTENT_MODE`: "off" (the default in both environments; the stage does no post work), "dry-run" (drafts stay private, status `draft`) or "publish" (posts go live at the next 08:00 Pacific); only the owner sets "publish".
  It is the ceiling for the owner's Automation panel on `/admin/blog` (on or off, nights, drafts a week up to `CONTENT_DRAFTS_PER_WEEK`, review or publish, a topic queue), saved in the database and read by every night; unreadable settings mean no drafts ([docs/CONTENT-ENGINE.md](docs/CONTENT-ENGINE.md#automation)).
- **Schedule:** Sunday night picks the week's 2 ideas and a reserve (one request, or none when there is only one idea); Monday and Wednesday nights each draft one post for Tuesday and Thursday; a dropped or deferred draft is made up on a later night of the week.
- **A draft:** facts from code, then the write request, the claim judgement (only with Tavily results; the final review lists the outside claims) and the final review; at most two revisions, then it is stored as `dropped` with its failed checks; about 3 to 9 requests when it passes, never more than its batch has left.
- **Caps:** 1 draft a night, 2 revisions, Tavily 10 a post and 50 a week (the `tavily_searches` table is the weekly counter, reserved before each search), 1 fresh illustration, 2 Pexels searches and 3 Gemini image checks a post, 2 published posts in any 7 days (counted in the insert that publishes), and the stage's 100 requests and 30 minutes; the owner's "Write a draft now" adds at most 5 drafts a Pacific day under the same per-post caps.
- **Never pay for images:** at most 40 AI images a UTC day (`MAX_AI_IMAGES_PER_DAY`) with no hourly cap of its own (the `portfoliorank-ai` AI Gateway's 40 an hour is the burst backstop), and behind it at most 2,500 neurons (`AI_NEURON_CEILING`) of the account's free 10,000; every Workers AI call reserves its image and neurons first and is skipped when there is no room; a setting above its maximum is rejected and turns Workers AI off ([lib/content/neurons.mjs](lib/content/neurons.mjs)).
- **Optional keys** (Worker secrets): `TAVILY_API_KEY` (without it outside claims are cut; a flagged sentence that names a listed site is cut without a search either way) and `PEXELS_API_KEY` (without it no stock photos); the `AI` binding (Workers AI) makes illustrations.
- **Tables:** `posts` (body, fact sheet, checks, images with source, licence and credit, claims with sources, `publish_at`, `newsletter_pending`) and `content_runs` (each night's picks and drafts, and the Gemini, Tavily and Workers AI calls they used).
- **The owner:** `GET /api/admin/content[?status=draft|published|dropped|unpublished|all]` (admin only) lists posts with their fact sheet, checks and images, the latest runs and the mode; on Sunday nights while the engine is on, an owner alert `content-weekly` summarises the week.

## Games, badges, claims, live stats and reports (built, off)

Owner decisions of 2026-11-10 ([docs/DECISIONS.md](docs/DECISIONS.md#games-badges-and-claims)).
The back end is built in [lib/games](lib/games); the screens come with the redesign (branch `preview/redesign`).
Every route below answers 404 until the Worker variable `GAMES_V2` is `"true"` (`wrangler.jsonc`, `"false"` today); the end-to-end tests run with it on.

- **Who plays:** the signed-in account (`gh:<id>`), else the guest's signed `pr_anon` cookie (issued on a guest's first write).
  At sign-in, `/api/claim` moves a guest's quizzes, badges and badge counters to the account ([lib/games/merge.mjs](lib/games/merge.mjs)); where both have the same quiz, the account's answers stand.
- **The quiz pool** ([lib/games/pool.mjs](lib/games/pool.mjs)): every graded site, ranked by the rating its stored grade stands for.
  A "top X%" is that rank over the number of graded sites.
  People's view is the site's place among the sites people have voted on, by the ELO board; a site nobody voted on has none.
  The People, AI and Merged boards the pool once read were removed on 2026-12-13; the pool should move to the tier ranking before `GAMES_V2` is switched on.
  Sites whose owners removed them or hid their grade are never quizzed.
  The pool is rebuilt at most every 3 hours (the `cache` table) and kept 5 minutes per isolate.
- **Quizzes** ([lib/games/quiz.mjs](lib/games/quiz.mjs)): five portfolios, one drawn from each fifth of the board, in shuffled order.
  The Daily 5 (`daily-YYYY-MM-DD`, Pacific day) is drawn from the date alone and stored at its first request, so it is the same for everyone all day.
  A random quiz (`r-` and 10 random characters) is stored too, so its challenge link replays the same five.
  A guess is checked on the server: a hit is within 15 points, points are 100 minus 2.5 per point off (never below 20), each round counts once, and the fifth answer finishes the play.
  No response carries a percentile before its guess.
- **Badges** ([lib/games/badges.mjs](lib/games/badges.mjs)): 20, each a target on one counter.
  Counters come from votes, quiz plays and guesses, poll votes (last 5 weeks), lists and likes (signed in only), plus `player_counters` (shares, and grade requests `POST /api/grade` accepted, counted through `recordEvent(db, player, "grade")`) and `player_visits` (up to 50).
  Night owl is a vote between midnight and 5 a.m. Pacific.
  Hidden gem compares a saved site's percentile when a check first saw it saved with its percentile now.
  Early supporter goes to anyone active on or before `EARLY_SUPPORTER_UNTIL` (a Worker variable, `YYYY-MM-DD`; unset gives none).
  Awards are idempotent (the `badges` primary key) and stay when a counter drops.
  A check is reused for 15 seconds (`badge_checks`), and each read is capped (1,000 votes, plays and guesses).
- **Your eye:** the share of a player's face-off votes whose winner ranks higher on the People board (or the AI board), plus quiz guesses within 15 points of that view's percentile.
- **Save to list:** the games use the existing lists API (`/api/lists`, `/api/lists/<id>/items`); nothing new.
- **Claims** ([lib/games/claims.mjs](lib/games/claims.mjs)): signed in with GitHub, a claim is verified automatically when the portfolio is `<login>.github.io` (`github_pages`: GitHub itself says whose site it is), or when its home page links to `github.com/<login>` (not for a site built from a known template, not on another account's github.io site, and only if the page didn't redirect elsewhere; the current login comes from the GitHub API by numeric id, cached a day, `GITHUB_API_TOKEN` optional).
  Every proof is checked on the listed address's own page, so a fork or copy at another address (the copier's github.io or domain) can't claim or remove the original.
  The GitHub profile's Website field is never proof: anyone can set it to any domain, and claims once verified that way count as pending and give no owner rights (`RETIRED_PROOFS`).
  Otherwise the owner adds `<meta name="portfoliorank-verify" content="<token>">` and asks again with `method: "meta"`, or asks for manual review, which the admin decides through `/api/admin/claims`.
  An account verifies at most 3 portfolios by itself; more go to review.
- **Owner actions:** remove, hide or show the grade, and re-grade.
  A link to the GitHub profile is enough only to ask for a re-grade: pages link collaborators', designers' and template authors' profiles too.
  Hiding or showing the grade, removing, cancelling a held removal and reading a hidden grade in the print report need proof that you can deploy to the site (`controlProof`): the verification file, the meta tag, `github_pages`, or a claim the admin reviewed.
  Without it the actions route answers 403 `remove_needs_meta`, `cancel_needs_meta` or `hide_needs_meta` (`not_owner` without a verified claim; `account_too_new` for an account younger than `MIN_GITHUB_ACCOUNT_AGE_DAYS`).
  A removal is held for 24 hours, and any account with that proof can cancel it, not only the one that asked: both can deploy to the site.
  The cancel is logged with who cancelled and whether it was the account that asked (no account id in the log's detail), and the admin can undo a removal before or after it takes effect (`/api/admin/removals`).
  The hourly cron alerts the owner of PortfolioRank about each held removal while it waits (`removal:<url>`, emailed when asked for, then once a day; `worker/owner-removals.ts`, `removalConditions`).
  A cancel sends no email by itself (the site stays listed); it is in the audit log.
  A removal asked for again after a cancel in the last day says so, under its own key (`removal:<url>#again`), so it is emailed the same day: a key is emailed at most once a day, so a site's removals send at most two emails a day however often they flip.
  Once the day is up the site is hidden (`lib/roster.ts`) and the quiz pool's cache dropped in the same transaction; the hourly edge purge then takes its profile out of the edge cache and records `portfolio_owner.purged_at`, trying again each hour until the purge works, whatever the rest of the hourly tick did (`purgeRemovedProfiles`).
  It is then added to `data/excluded.json` as `owner_request` with reason "owner request" by the nightly health workflow's bot pull request ([pipeline/owner-removals.mjs](pipeline/owner-removals.mjs)); `/removed` counts these and never names them.
  A hidden grade is left out of the portfolio page, the print report (except for an owner with that proof) and the quiz pool.
  A re-grade is a pending row in `regrade_requests`, one open request per site, and asks for a new capture (`site_freshness.forced_at`, so the nightly refresh re-captures the site first).
  The night's "grade new sites" stage then grades the site once from a capture newer than the request, ahead of never-graded sites and inside that stage's cap, through the door like any grade; the old grade moves to `rubric_history`, and the request is marked `done`, so the owner can ask again later.
  A request whose site has not been captured again since waits; one whose new screenshot is gone keeps the grade and is marked `failed`.
  Nothing else re-grades a site: a person asking is the only way (owner, 2026-11-21 and 2026-11-22).
  Every claim step and action is written to `claim_log`, the audit log.
- **Live stats** ([lib/games/stats.mjs](lib/games/stats.mjs)): the list numbers (graded, graded this week, % own domain and % resume link from the grades' facts, most common role from taglines, the members' average Tier from the tier store (shown only while `RANKING_V2` is on), the newest entry) come from one pass over the listed portfolios, cached an hour.
  Stars and the community list's contributors come from the GitHub API, cached a day.
  Votes today (Pacific, through the `votes_created_idx` index), all votes and quizzes finished are read on each edge-cache miss.
- **Report download** (`printView` and `renderReportHtml` in [lib/grader/report.mjs](lib/grader/report.mjs)): a print-optimised HTML page with a "Save as PDF" button, not a PDF made on the Worker (a Worker PDF library ships Latin-1 fonts only, or a megabyte-scale font).
  It shows a listed portfolio's grade with the same facts and judgments as a "grade my portfolio" report.
  Signed-in visitors open any listed report; others get a one-time link by email, which lets that browser open that one report for an hour.
- **Report links by email:** the same machinery as grade reports ("Grade my portfolio", Email below).
  The link is a `report-link` one-time link ([lib/grader/links.mjs](lib/grader/links.mjs)): signed, valid 24 hours, works once, only a hash of its nonce stored, and it never opens a grade report (nor a grade link a print report).
  The email goes through the shared gate ([lib/email/gate.mjs](lib/email/gate.mjs), kind `report-link`); a refused send answers 503 `email_unavailable` with the reason (`unavailable`, `capped` or `failed`), and the unused link simply expires.
- **Abuse guards:** every write checks the `Origin` header; rate limits per browser and per hashed IP live in `rate_limits` (new quizzes 30 an hour per browser, guesses 300, badge events 120, claims 10 an account, owner actions 20, report emails 5 an hour); the email gate adds its daily caps, including 3 emails a day to one address; Turnstile guards report emails when `TURNSTILE_SECRET_KEY` is set (action `report-email`, [lib/turnstile.ts](lib/turnstile.ts)).
- **Turso reads:** a quiz or guess reads a few rows by primary key; a badge check reads at most about 3,000 rows and is reused for 15 seconds; live stats cost about 2,100 rows an hour plus a few indexed rows a minute per data center.

The API:

| Request | Answer |
| --- | --- |
| `GET /api/games/quiz` | `{ quiz }`: today's Daily 5 with the visitor's progress; 503 `no_portfolios` |
| `POST /api/games/quiz` | 201 `{ quiz }`: a new random quiz; 403, 429 |
| `GET /api/games/quiz/<id>` | `{ quiz }` (a challenge link or a past Daily 5); 404 |
| `POST /api/games/quiz/<id>/guess` `{ index, guess }` | `{ result: { index, guess, merged, ai, people, points, hit }, finished, badges }`; `finished` is null or `{ score, hits, perfect }`; 409 `already_guessed` with `result`; 400, 403, 404, 429 |
| `GET /api/games/eye` | `{ eye: { crowd, ai, votes, guesses } }`, each `{ agree, of, pct }` |
| `GET /api/badges` | `{ badges: [{ id, name, how, hue, counter, target, progress, earned, earnedAt, new }], counters, eye, signedIn }` |
| `POST /api/badges` `{ kind: "share" }` or `{ kind: "visit", url }` | `{ recorded, badges }` |
| `GET /api/owner/claims` | `{ claims: [{ url, status, method, meta, state }] }`; 401 |
| `POST /api/owner/claims` `{ url, method?, note? }` | `{ claim }` with status `verified`, `pending`, `review` or `rejected`; 400, 401, 403, 429 |
| `POST /api/owner/actions` `{ url, action, confirm? }` | `{ state: { hideGrade, removedAt, removeAfter }, regrade? }`; action `remove`, `cancel_remove`, `hide_grade`, `show_grade` or `regrade`; 400 `confirm_required`, 401, 403 `not_owner`, `account_too_new`, `remove_needs_meta`, `cancel_needs_meta` or `hide_needs_meta`, 429 |
| `GET`/`POST /api/admin/removals` `{ url, action: "undo" }` | the admin's view of held and done removals, and their undo; `{ state, wasRemoved, note? }` (when `wasRemoved`, the weekly exclusions pull request takes its `data/excluded.json` entry out again, logged as `removal_restored`; the daily sync lists the site again) |
| `GET /api/admin/claims`, `POST /api/admin/claims` `{ id, decision, note? }` | the review queue, and a decision; admin login only |
| `GET /api/stats/live` | the live numbers; public, 60 s, edge cache |
| `POST /api/report/email` `{ url, email, turnstileToken? }` | 202 `{ sent }`; 400, 403, 429, 503 `email_unavailable` with `reason` |
| `GET /report/print?url=<portfolio>` or `?t=<token>` | the print page; 401, 403 (grade hidden, except for an owner with control proof), 404, 410 (link used, expired or forged) |

A quiz is `{ id, kind, day, challenge, hit, rounds: [{ index, url, name, tagline, domain, path, shot, hero }], progress: { results, finished, score, hits } }`.

The tables are in [lib/games/schema.mjs](lib/games/schema.mjs) (schema version 5).
`tests/games.test.mjs` covers the rules without a server and `tests/games-api.test.mjs` every route on the production build, with `GAMES_V2=true` and a local stand-in for the GitHub API on its own port (`GAMES_TEST_GITHUB_API`, which `lib/grader/server.ts` ignores on the deployed Workers).

## Grade my portfolio

Owner decisions of 2026-11-10 ([docs/DECISIONS.md](docs/DECISIONS.md#grade-my-portfolio)): anyone can grade a portfolio with no account, on Gemini's free tier or their own key.
The back end is built and off: every route answers 404 and the five-minute cron does nothing until the Worker variable `GRADER_ENABLED` is `"true"`, which waits for the redesign's `/grade` and `/grade/[id]` pages.
To do before switching it on: the capture (`pipeline/grade-capture.mjs`) opens the visitor's site a second time at 390 px, which the capture of listed sites no longer does since #300 (owner, 2026-11-29: fix it when the grader is turned on).

```
visitor ── POST /api/grade ──► Worker: address checks, rate limit, Turnstile, own key checked (free)
                               free checks at once (plain fetch; link checks reused while unchanged)
                               re-grade cooldown, daily caps (one transaction), job row
                               workflow_dispatch grade.yml (no inputs)
                                      │
GitHub Actions grade.yml ◄────────────┘  claims every waiting job, captures it in Chromium
                                         behind a filtering proxy, uploads the screenshots
                                         to private/grades/<id>/ in the SHOTS bucket
          ├─ free tier ─► people queue (pipeline/people.mjs): 3.5 only, people's allowance
          │               busy or out of quota: waits; the hourly drain finishes it
          └─ own key ───► "awaiting_key": the visitor's browser sends the key once
                          (POST /api/grade/<id>/finish) and the Worker grades on it
report ◄── GET /api/grade/<id> (progress, then the report) ── email: one-time link
```

### The request

`POST /api/grade { url, turnstileToken?, geminiKey? }` ([app/api/grade/route.ts](app/api/grade/route.ts)), in this order, each step refusing before the next costs anything:

1. The flag, the `Origin` header (the site's own) and a JSON body of at most 8 KB.
2. The address ([lib/grader/url.mjs](lib/grader/url.mjs)): http or https (https when no scheme is given), ports 80 and 443 only, no user name or password, a public host name with a dot (never an IP literal, a local name or a private range, [lib/net-guard.mjs](lib/net-guard.mjs)), at most 500 characters; the query and fragment are dropped, so `?x=1` makes no new address for the caches, the caps or the cooldown.
3. A rate limit on attempts, before any work: 20 an hour per visitor and 60 per network (`rate_limits`).
4. Cloudflare Turnstile (action `grade`), refused on the deployed Workers when the `TURNSTILE_SECRET_KEY` secret is missing; the token's hostname must be the Worker's own (`SITE_URL`); only local runs skip it ([lib/turnstile.ts](lib/turnstile.ts)).
5. An own key, if sent, is checked with a free metadata call (`models.get` for `gemini-3.5-flash-lite`, no generate quota).
6. The free checks ([lib/grader/quick.ts](lib/grader/quick.ts)): one plain fetch from the Worker through `safeFetch` (every redirect hop re-checked, 10-second timeout, 1.5 MB cap, and `global_fetch_strictly_public` refuses names that resolve to private addresses), then the facts code can check (`pipeline/facts.mjs`, project links checked through the same fetch) and a fingerprint of the HTML's structure.
   The page is fetched again for every request (its fingerprint is what the cooldown compares); the project link checks are reused while the fingerprint is unchanged, for at most 30 days, and a failure for 10 minutes, in the `cache` table ("When checks re-run" above).
   A page that is unreachable, answers an error, is parked or isn't HTML gets a 422 with the reason and counts against nothing.
7. The re-grade cooldown ([lib/grader/jobs.mjs](lib/grader/jobs.mjs) `regradeCheck`, the budget's `regradeAllowed`): one grade per address every 7 days, sooner when the free checks' fingerprint changed since, and never two at once.
   Only the browser that owns the earlier report is told its id.
   Grading a listed site reuses nothing from the leaderboard's grade: it is always captured and graded fresh.
8. The daily caps ([lib/grader/caps.mjs](lib/grader/caps.mjs)), reserved in one write transaction so all three counters are taken or none: 3 a day per visitor (the signed-in account or the signed `pr_anon` browser cookie), 6 per network (the IPv4 address or the IPv6 /64, stored only as a keyed hash) and 100 site-wide, per Pacific day like the Gemini quota (`GRADER_CAPS` overrides them).
   Past the site-wide share a request is not refused: it waits for a later day (`waiting`, at most 200 at once) and its report is emailed.
9. The job: a row in `grade_jobs` whose id is 128 random bits, the report's only key; the browser gets the signed `pr_grades` cookie that makes it the report's owner.
10. The capture is handed to GitHub Actions ([lib/grader/dispatch.mjs](lib/grader/dispatch.mjs)): a `workflow_dispatch` of `grade.yml` with the Worker secret `GITHUB_DISPATCH_TOKEN`.
    Without the token the job is `unavailable` with a clear reason and the free checks are the answer.

The answer is 202 with the job (the same shape as `GET /api/grade/<id>`), or 400, 403, 404, 409 (`in_progress`, `cooldown` with `nextAt`), 422, 429 (`rate_limited`, `daily_limit` with the scope and `resetAt`) or 503 (`busy`).

### The capture on GitHub Actions

`grade.yml` runs [scripts/grade-jobs.mjs](scripts/grade-jobs.mjs) on a standard runner (free for this public repository), one run at a time (`grade-capture` concurrency group, never the nightly `gemini` group).

- **No inputs, public-safe logs:** the repository is public, so a run's inputs and log are public; the dispatch carries no inputs, the run claims every waiting job from the database (two runs never take the same one, a claim older than 20 minutes is taken over), and the log prints counts only, never an address, a job id or page text.
  A burst of requests rides on one run: a request within 45 seconds of a dispatch that hasn't been claimed yet doesn't dispatch again.
- **No private network:** Chromium's every request goes through a local filtering proxy ([pipeline/net-guard-node.mjs](pipeline/net-guard-node.mjs)) that resolves each host itself, refuses any that resolves to a private, loopback, link-local or metadata address, connects to the very address it checked (so DNS can't switch in between), allows only ports 80 and 443, refuses WebSocket upgrades and caps the page weight at 60 MB.
  Chromium runs with no secrets in its environment, service workers blocked, downloads off, dialogs dismissed and pop-ups closed.
  The link checks use `guardedFetch`, which follows redirects by hand and checks every hop the same way.
- **The capture** ([pipeline/grade-capture.mjs](pipeline/grade-capture.mjs)): the settled top of the page at 1440 x 900 and at 390 x 844, the rendered text, the facts, motion, dark mode, overflow and the page fingerprint, as the nightly capture does for listed sites.
  The screenshots go to the `SHOTS` bucket under `private/grades/<id>/`, which the site's public `/shots` route never serves; the report serves them at `/api/grade/<id>/shot/<file>` with private caching.
- **Retries:** a capture GitHub hasn't started within 10 minutes is dispatched again by the grader's tick or when someone checks the progress, at most 3 times, then the job fails with a reason.

### The grade

- **Free tier:** the captured job goes through the people queue ([lib/grader/queue.mjs](lib/grader/queue.mjs), [pipeline/people.mjs](pipeline/people.mjs)) on the runner: `gemini-3.5-flash-lite` only, the same rubric as the leaderboard (`pipeline/rubric.mjs`, contact details stripped from the page text first), logged as `people-grade` in `gemini_requests`, inside the budget accountant's people allowance (the whole day minus the evening reserve).
  A busy 3.5 is retried (10, 30, 60 seconds); then, or with today's quota spent, the job is `queued` and the Worker's hourly people-queue cron finishes it when 3.5 is available, with no fallback to 3.1.
  The same request also reads the roles the page claims (at most three).
- **Own key:** the job waits as `awaiting_key`; the visitor's browser, which keeps the key, sends it once in the JSON body of `POST /api/grade/<id>/finish { geminiKey }`, and the Worker grades on it at once with the same model and rubric (the grade says `own_key: true`).
  The key is never stored, logged, put in a URL or sent as a header to us (Workers Logs records request headers), and goes to Google only in the `x-goog-api-key` header; its requests are not written to `gemini_requests`, since they spend the visitor's quota.
  A rejected key, a spent quota or a busy Gemini leaves the job waiting with the reason; `{ freeTier: true }` hands it to the free tier instead.
- **The report** ([lib/grader/report.mjs](lib/grader/report.mjs)), built once when the grade is written: the measured facts and the AI's judgments apart, up to three strengths and three fixes (code, weighted by what each costs), the estimated rank and "top N%" among the listed graded portfolios (on the same level the leaderboard is seeded with, `lib/ranking/engine.mjs` `seedFromGrade`), up to four similar portfolios (same tier, closest level, shared roles first) and portfolios scoring 5 on the visitor's two weakest axes.
  The pool of graded portfolios is cached for an hour, so a report view never scans the `portfolios` table.

### Reading and owning a report

| Request | Answer |
| --- | --- |
| `GET /api/grade/<id>` | `{ id, url, domain, status, reason, ownKey, mine, steps, checks, shots, email: { requested, sent }, report }`; poll it every few seconds while `status` is `capturing`, `grading` or `queued` |
| `GET /api/grade/<id>/shot/hero.jpg` (and `mobile.jpg`) | the screenshot, private caching |
| `POST /api/grade/<id>/email { email, turnstileToken? }` | `{ requested, sent }`: the one-time link goes out when the report is ready |
| `GET /api/grade/link?t=<token>` | 303 to `/grade/<id>`; the first open makes this browser the owner |
| `POST /api/grade/<id>/finish { geminiKey }` or `{ freeTier: true }` | finishes an own-key grade |
| `DELETE /api/grade/<id>` | 204, the report's owner only; the screenshots go too |

`status` is one of `capturing`, `waiting`, `unavailable`, `grading`, `queued`, `awaiting_key`, `done` and `failed`; `steps` is the progress list (`checks`, `capture`, `grade`, each `done`, `running`, `waiting`, `pending`, `needs_key`, `off` or `failed`).
Reports are unlisted: the id is the only way in, every answer says `X-Robots-Tag: noindex, nofollow` and `Cache-Control: private, no-store`, and nothing returns the page text, the visitor or the network.
Reports and their screenshots are deleted after 180 days.

### The pages

- `/grade` is the form ("Grade yours" in the header and the phone tab bar); a grade started there or from home goes to `/grade/<id>`.
- `/grade/<id>` shows the progress while the grade runs (polling `GET /api/grade/<id>`, "get it by email", the own-key step) and then the report ([app/grade/[id]/page.tsx](app/grade/[id]/page.tsx), wording in [lib/grader/present.mjs](lib/grader/present.mjs)): the result, what a hiring manager sees, the five Gemini axes, the fixes with their expected effect, one portfolio doing it better, similar portfolios, and the owner's re-grade, delete and claim.
- "Download PDF" is the browser's own print on the page's print styles; the share image is `/grade/<id>/opengraph-image`, privately cached.
- Every `/grade/<id>` answer says noindex (the page's metadata and an `X-Robots-Tag` from next.config.ts).
- `/claim?url=<listed portfolio>` (always open) runs the claim and the owner actions in the browser on `/api/owner/claims` and `/api/owner/actions`.
- The shell links to `/grade` only while `GRADER_ENABLED` is on: next.config.ts reads it at build time (the variable, else wrangler.jsonc's value for the Worker being built) into `ROUTES.grade`.
- `tests/grade-ui.test.mjs` covers the form, progress, report, empty state, print view, share image, the emailed one-time link, owner delete and the claim on the production build.

### Email

- **"Get it by email", no account needed:** the address waits in `grade_emails` until the report is ready (also after waiting in a queue or for a later day), then the grader's tick sends a one-time link and erases the address, keeping only a keyed hash so the same address isn't added twice; at most 2 addresses a report.
- **The link** ([lib/grader/links.mjs](lib/grader/links.mjs)): signed with `AUTH_SECRET`, expires in 7 days, works once (only a hash of its nonce is stored); opening it makes that browser the report's owner, and a used or expired link still leads to the report without granting anything.
  The same module makes the games' print report links (scope `report-link`, a day); each scope is signed apart, so a link of one never opens the other, and both live in `grade_links` with its `scope` column.
- **One gate** ([lib/email/gate.mjs](lib/email/gate.mjs)): every email (grade reports, the games' report links, owner alerts, the newsletter later) is counted in `email_sends` and stops at hard daily caps: 300 in all, 200 sign-in links, 80 grade reports, 40 report links, 20 owner alerts and 3 to any one address (`EMAIL_CAPS` overrides them), under Cloudflare Email Service's beta daily limit.
  A refused or failed send counts too, so a broken provider can't become a retry storm; the log keeps a keyed hash, never the address.
  A report email the gate keeps refusing is given up after 3 days and its address erased.
- **The sender:** Cloudflare Email Service through the Worker's `send_email` binding `SEND_EMAIL`, from `EMAIL_FROM` (`portfoliorank@n8builds.dev`; n8builds.dev is onboarded for sending, as for Wren).
  Owner alerts go to `OWNER_EMAIL`, the owner's verified address, which is free.

### The grader's tick

A Cron Trigger every five minutes (`*/5 * * * *`, [worker/grader.ts](worker/grader.ts)) sends the report emails that are due, dispatches captures that didn't start again, starts requests that waited for a later day while that day's share has room, and once an hour deletes reports past 180 days with their screenshots, expired links, old cap counters and addresses waiting longer than 30 days.
While `GRADER_ENABLED` is not `"true"` it returns before reading anything.

### Tables

`grade_jobs`, `grade_caps` (a day of counters, left out of the backup), `grade_emails`, `grade_links` (every one-time link, the games' too; expired ones are also deleted by the nightly retention), `email_sends` and `email_outbox` (test runs only, left out of the backup), in [lib/grader/schema.mjs](lib/grader/schema.mjs).

### Testing

`tests/grader.test.mjs` (caps, cooldown, claims, dispatch, links, the email gate, report emails, the report, own keys and the people queue, with a mocked GitHub and Gemini), `tests/grader-capture.test.mjs` (the proxy and guarded fetch against private addresses, and a real Chromium capture through the proxy) and `tests/grader-api.test.mjs` (every route on the production build, with local stand-ins for the sites, GitHub and Gemini that `scripts/test-e2e.sh` turns on; `lib/grader/server.ts` ignores them on the deployed Workers).

## Email sign-in

Owner request of 2026-11-12: besides GitHub, anyone can sign in with an emailed one-time link; email accounts' votes count fully (owner decision: deal with fake accounts only if it actually happens).
It has its own launch switch (decision D3): `EMAIL_SIGNIN_ENABLED` in wrangler.jsonc, `"false"` in production, inlined at build time as `NEXT_PUBLIC_EMAIL_SIGNIN_ENABLED` ([lib/signin/flag.ts](lib/signin/flag.ts)).
While it is off the sign-in dialog and Settings offer GitHub only, `/signin/email` and `POST /api/signin/email` answer 404, and the `email-link` provider is not registered, so nothing is sent.

- **The request** (`POST /api/signin/email { email, turnstileToken?, callbackUrl? }`, [app/api/signin/email/route.ts](app/api/signin/email/route.ts)): this site's Origin, a plausible address, 10 attempts an hour and 30 a day per network (the IPv4 address or IPv6 /64), Turnstile (action `signin-email`, refused on the deployed Workers without the secret), then 3 links an hour and 6 a day per address; networks and addresses are kept only as keyed hashes in `rate_limits`.
  The answer is the same `{ sent: true }` for any address that gets that far, new or known; 400 `bad_email`, 403 `bad_origin` or `turnstile_failed`, 429 `rate_limited` with `retry-after`, 503 `email_unavailable`.
- **The link** ([lib/signin/store.mjs](lib/signin/store.mjs)): 256 random bits, only its SHA-256 stored, 15 minutes to live, used once in one `UPDATE ... RETURNING`; a same-site `callbackUrl` brings you back to the page you were on.
- **The email** goes through the shared gate (kind `signin`: 200 a day, 40 of the day's 300 emails kept for sign-in, 6 to one address a day, counted apart from reports) and then the mailroom service binding `MAILROOM` (app `portfoliorank`, kind `signin`, with the mailroom's priority share for sign-in); test runs keep it in `email_outbox`.
- **The landing page** `/signin/email?t=<token>` only reads the link and shows the masked address; its button uses it (Auth.js Credentials provider `email-link` in [auth.ts](auth.ts)), so a mail scanner that opens links can't sign anyone in or use the link up.
  A used, expired or unknown link says which, and offers a new one.
- **The account** (`email_accounts`): created at the first sign-in, one per address (a keyed hash is unique); the rater id is `em:<random id>`, which says nothing about the address; the session's `login` is the address, shown only to its owner.
- **What needs GitHub:** claiming a portfolio and the owner's actions (the proof is a link to the GitHub profile or a meta tag tied to it; an email account sees a note and continues with GitHub), and the admin pages (`ADMIN_GITHUB_ID`).
  Votes from any account count from the first day (owner, 2026-12-13); `MIN_GITHUB_ACCOUNT_AGE_DAYS` gates only a GitHub account's claims and owner actions; the grader's trusted share (`TRUSTED_ACCOUNT_DAYS`) stays GitHub-only.
  Settings shows "Email" and the address; deleting the account asks for the address instead of a username, and deletes `email_accounts` and pending links with everything else.
- **Linking** ([lib/signin/link.mjs](lib/signin/link.mjs), decision 2026-12-13): an email account and a GitHub account with the same address become one, the GitHub one (`gh:<id>`).
  Only an address GitHub reports as verified counts: at a GitHub sign-in (while email sign-in is on) the site asks `GET /user/emails` with the account's own token (the `user:email` scope is already requested) and keeps a keyed hash of each verified address in `github_emails`; a public or unverified address, or one another GitHub account verified first, never links.
  Email first, then GitHub: the email account is merged at the GitHub sign-in.
  GitHub first, then email: the first email sign-in for a recorded address is the GitHub account (its login and account date), so the account ages and claims as GitHub's.
  The merge ([mergeEmailAccount](lib/signin/link.mjs)) is one transaction: votes, likes, lists, quiz plays and guesses, visits, watched gems, badges and poll votes move to the GitHub account; where both have the same row the GitHub one stays, so a pair both voted on counts once; game counters are added; draws and badge checks are dropped.
  `email_accounts.linked_to` keeps the pointer.
  Not merged: grade requests made while signed in (the grader keys them by a hash of the account id), which stay with the email id.
  The admin's GitHub account is never linked, so the admin pages need a GitHub sign-in.
  Deleting the GitHub account also deletes the merged email account and its address records.
- **Retention:** links leave the database at the next request and in the nightly retention a day after they expire; they are left out of the backup, accounts are in it.

## Newsletter

Owner request of 2026-11-12: people sign up on the blog and get each new post by email; the owner sees who signs up.
It replaces the planned weekly digest (docs/DECISIONS.md "A weekly newsletter"): one email per published post, at most two a week (the blog's publish cap).
Two switches, both needed (owner, 2026-11-13): `NEWSLETTER_ENABLED`, the deploy-level kill switch (wrangler.jsonc: `"true"` since the launch pull request of 2026-12-01; the build also inlines it for the forms as `NEXT_PUBLIC_NEWSLETTER_ENABLED`, so while it is off pages make no status request at all), and the owner's stored switch, "Turn newsletter on/off" on `/admin/blog/newsletter` (off until turned on, no deploy needed).
The stored switch ([lib/newsletter/switch.mjs](lib/newsletter/switch.mjs), `POST /api/admin/newsletter/switch`, admin only) logs every change with who and when in `newsletter_switch_log`.
While either is off, or there is no `KIT_API_KEY`, no sign-up form shows anywhere (the forms and the settings note ask `GET /api/newsletter/status` once per page load, because the blog's pages are cached at the edge), `POST /api/newsletter/subscribe` answers 404, and the newsletter's tick queues and creates nothing, returning before any database read; Kit stays connected.
Kit (kit.com, free plan) keeps the list and sends the emails (owner, 2026-11-12, replacing the self-sent version through mailroom); our database keeps no address.

- **The forms** ([components/newsletter/NewsletterSignup.tsx](components/newsletter/NewsletterSignup.tsx)): after a post, on `/blog`, in the right rail of the profile `/p/<address>` (beside the report from 1440 px, above the maker's card at the end of the page below that), and in the site footer on every other page.
  An address ("Email for new posts") and Turnstile (action `newsletter`, loaded on first hover or focus).
  From 10 confirmed subscribers (`PUBLIC_COUNT_MIN`, [lib/newsletter/count.mjs](lib/newsletter/count.mjs)) the box says how many, "Join 37 readers."; below that it says nothing about the count, so it never shows 0.
- **The status answer** (`GET /api/newsletter/status`, [app/api/newsletter/status/route.ts](app/api/newsletter/status/route.ts)): `{ on: false }` while the newsletter is off (Kit's count is not read), `{ on: true, readers }` while it is live, `readers` being the count or `null` below 10.
  Browsers keep it 60 seconds; like the rest of the API it is not cached at the edge.
- **The request** (`POST /api/newsletter/subscribe { email, turnstileToken?, source?, form? }`, [app/api/newsletter/subscribe/route.ts](app/api/newsletter/subscribe/route.ts)): this site's Origin, a plausible address, 10 attempts an hour and 30 a day per network, Turnstile (refused on the deployed Workers without the secret), then 3 sign-ups a day per address, all as keyed hashes in `rate_limits` like email sign-in.
  Then Kit ([lib/newsletter/kit.mjs](lib/newsletter/kit.mjs)): the address is created as an `inactive` subscriber and added to the sign-up form, with the page it came from as the referrer.
  The answer is the same `{ ok: true }` for a new, pending or confirmed address; 400 `bad_email`, 403 `bad_origin` or `turnstile_failed`, 429 `rate_limited`, 503 `email_unavailable` (Kit not set up or not answering).
- **Double opt-in and unsubscribe** are Kit's: the form has double opt-in on, so Kit sends its confirm email and only confirmed subscribers get posts; every broadcast carries Kit's unsubscribe link and one-click header (the account's email template adds the link, "Update your profile" and the mailing address after the content), and Kit handles bounces and complaints.
- **The form:** `KIT_FORM_ID` when set, else the account's only active form (asked once a day, cached); with several forms and no `KIT_FORM_ID`, sign-ups answer 503.
- **New posts** ([lib/newsletter/send.mjs](lib/newsletter/send.mjs), [worker/newsletter.ts](worker/newsletter.ts)): publishing a post sets `posts.newsletter_pending`; the newsletter's tick (on the five-minute grader cron `*/5 * * * *`, no trigger of its own) turns each such post, once it is live, into an issue and the issue into one Kit broadcast to every subscriber.
  `KIT_BROADCAST_MODE` `"send"` (production since 2026-12-02, owner: "automatic, my draft process is in Sanity") schedules it 10 minutes ahead (the V4 API has no "send now"), so a post that looks wrong can still be pulled in Kit; `"draft"` (the default when unset) saves a draft, and so does a 403 when scheduling.
  A draft emails the owner one line, "Newsletter: draft ready in Kit", through the owner-alert gate to `OWNER_EMAIL`.
  A post that went live more than 3 days before the newsletter saw it is recorded as "Not sent", so switching the newsletter on never mails a backlog; an unpublished post's issue stops.
  Each email ([lib/newsletter/emails.mjs](lib/newsletter/emails.mjs)): the title, the post's newsletter blurb (else its subtitle), the cover image, "Read the post", the AI line, and why the reader gets it. The content has no page background and no footer of its own: Kit's template draws the page and adds the unsubscribe link and mailing address (a test draft on 2026-12-08 showed them twice and a grey box inside the template).
  The cover is the post's hero image only, and only when an inbox can show it: never an SVG (charts are SVG, and Gmail and Outlook do not draw SVG), and never an inline image (often a site's screenshot; on 2026-12-08 one showed a bot wall as the cover). A chart hero means no picture.
- **Never twice:** an issue is claimed (`queued` to `creating`) before its one Kit call; a 429 puts it back in the queue, any other failure stops it with "check Kit", and a call that never reported back is stopped after an hour, never retried.
- **Admin** (`/admin/blog/newsletter`, linked from Blog drafts and the overview with the confirmed count): Kit's confirmed subscribers (asked fresh on each visit, with when it was read and whether the sign-up box shows it), whether the key and form are set, each post's broadcast (scheduled with its send time, draft ready, stopped with why), a link to Kit's broadcasts and a preview of the latest post's email (`GET /api/admin/newsletter/preview`).
  "Test the newsletter (Kit)" on the same page says newsletters go through Kit and site alerts through Cloudflare Email Service, shows the setup check (sender, its domain, the sign-up form, the confirmed count) and "Create a test draft in Kit" (`POST /api/admin/newsletter/test-draft`): the latest post as a draft marked `[test]`, never scheduled, with a link to it in Kit for Kit's own "Send test email".
  The setup check `GET /api/admin/newsletter/kit` (admin only) reads through the Worker: the Kit account and sending address, every form, the templates, the latest broadcasts, the confirmed count and the switches; `?probe=draft` makes a draft broadcast and deletes it at once, to prove the plan allows creating them.
- **The count** (`subscriberCount`, [lib/newsletter/server.ts](lib/newsletter/server.ts)): Kit's confirmed subscribers, kept 5 minutes in the `cache` table (`kit:confirmed`).
  The sign-up box, the overview, the Blog drafts link and the owner goals read it.
  A count older than 5 minutes is served as it is while one request asks Kit again in the background, so a page view never waits on Kit and Kit gets at most one count call per 5 minutes (its limit is 120 calls a minute per key).
  The admin's Newsletter page asks Kit fresh and stores the answer, so opening it updates the public count at once.
  Kit can call a webhook when someone confirms, but registering one is a write to Kit's API; at 5 minutes it is not needed.
- **Privacy:** no address is stored here; `newsletter_issues` holds only posts and broadcast ids, and the first version's subscriber tables are dropped by the schema; settings "Cookies and privacy" says Kit keeps the list.
- **Setup:** the `KIT_API_KEY` secret (V4 key, `pass-env pipe portfolio-rank/KIT_API_KEY -- npx wrangler secret put KIT_API_KEY`); `KIT_FORM_ID` only once the account has more than one form.
- **Tests:** [tests/newsletter.test.mjs](tests/newsletter.test.mjs) (the Kit client against a mocked API, broadcasts in both modes, the 403, 429 and 500 paths, stuck calls, the migration, the email) and [tests/newsletter-e2e.test.mjs](tests/newsletter-e2e.test.mjs) (production build with a Kit stand-in: guards, rate limits, what reaches Kit, no address in any table, Kit down, the admin page and preview, the forms at 1440 and 390 px).
- **Setup check by hand:** `pass-env run -e KIT_API_KEY=portfolio-rank/KIT_API_KEY -- node scripts/kit-check.mjs` asks Kit the same read-only questions as the admin page (account, forms, confirmed count) from this PC, so it works before the Worker has the key; it creates and sends nothing.
  Checked 2026-12-01: the key is accepted, the account has one active form (so no `KIT_FORM_ID` is needed) and no subscribers yet.
- **Launching in production**, in this order: send `KIT_API_KEY` to the Worker (Setup above), deploy with `NEWSLETTER_ENABLED` `"true"`, press "Create a test draft in Kit" on `/admin/blog/newsletter` and send yourself Kit's test email, then turn on the owner's switch.
  From then on each new post goes out on its own, 10 minutes after it is live (`KIT_BROADCAST_MODE` `"send"`); the owner reviews posts in Sanity, not again in Kit.
  Every page view asks `GET /api/newsletter/status` once (cached 60 seconds in the browser): one more Worker request per page view.


## Model watch

Owner decision of 2026-11-10: model watch is news only; nothing switches on its own.
Every Monday at 16:00 UTC (08:00 or 09:00 Pacific) a Cron Trigger on the Worker (`0 16 * * MON` in `wrangler.jsonc`, [worker/model-watch.ts](worker/model-watch.ts)) runs [pipeline/model-watch.mjs](pipeline/model-watch.mjs).

| Source | What it gives | Cost |
| --- | --- | --- |
| [models.list](https://aistudio.google.com/api-reference/models/list-models) (`GET /v1beta/models`, key in `x-goog-api-key`) | every model the key can use, with version, token limits, methods and thinking | nothing: a metadata call with no model and no tokens, so no model's generate quota (requests per day are counted per model) and no token price applies; it is not logged in `gemini_requests` |
| [Deprecations page](https://aistudio.google.com/docs/deprecations) | release date, earliest shutdown date and replacement per model | nothing (a public page) |
| [Release notes](https://aistudio.google.com/docs/changelog) | one section per date | nothing (a public page) |

Google serves both pages as Markdown, which the module parses; a page that stops parsing, a model list with fewer than 10 models, or an HTTP error is a failed source, never "every model was retired".
A failed source keeps last week's copy and raises its own alert.

Each run compares the sources with the last snapshot in `model_watch_runs` (one row a week, the last 60 kept) and reports: new models, models retired or deprecated (with their dates), other changes (version, token limits, replacement), Flash-Lite changes on their own, new or edited release notes (marked when they name a model in use), and the status of the models in use: `gemini-3.5-flash-lite` for grades and comparisons, `gemini-3.1-flash-lite` for labelled experiments.
The first run records a baseline instead of reporting every model as new.

It goes to the owner through the owner alerts, keys `model-watch:*`:

- `model-watch:report` (kind `news`): the week's report in plain words, while there are changes; a quiet week clears it.
- `model-watch:in-use:<model>` (kind `problem`): a model in use is missing from the list, deprecated, or within 90 days of its shutdown date; it holds every week until that is resolved.
- `model-watch:source:<source>` (kind `problem`): a source could not be read.

The weekly run reconciles only the `model-watch:*` keys and the end-of-day run never clears them.
They are emailed like every owner alert once `OWNER_EMAIL` is set ("Owner alerts" above); `GET /api/admin/quota` returns `modelWatch` (the latest report with its text, and the last 8 runs).
By hand: `pass-env run -- node scripts/model-watch.mjs [--dry-run]`.

## Owner goals

Milestones that call for a decision once they are reached, listed in [lib/goals/config.mjs](lib/goals/config.mjs) (owner decision 2026-11-13).
The first two:

- "Newsletter: 100 subscribers": 100 or more confirmed subscribers in Kit, which keeps the list; the count comes from Kit's API with `KIT_API_KEY` and is cached a day (`cache` row `kit:confirmed`), and without the key it is unknown and never reached.
- "Library: 5,000 graded portfolios": 5,000 or more listed portfolios with an AI grade (not counting sites judged "not a portfolio").

A goal is reached when any of its conditions holds; a condition may ask for two finished weeks in a row.
The check ([pipeline/goals.mjs](pipeline/goals.mjs), [worker/goals.ts](worker/goals.ts)) runs on the weekly Cron Trigger with model watch, Mondays at 16:00 UTC (8 am Pacific in winter, 9 am in summer), and is plain code with no Gemini.
It measures the week that just finished (Monday to Monday, Pacific) and records each goal's numbers in `goal_progress`.
The first time a goal is reached it records the event in `goal_events` and emails the owner through the owner-alert path (the email gate, kind `owner-alert`, to `OWNER_EMAIL`), with an `.ics` invite for a 30-minute decision slot three days later at 10:00 Pacific (moved to Monday from a weekend).
Once that email went out the goal never emails again, even if its number drops and climbs back; an email that couldn't go out is tried again the next Monday.
The same Monday email carries the owner review queue (`/admin/review`): while rows are pending, their count and the link go into the first goal email that goes out, or, when no goal fires, into a short email of their own; with nothing pending nothing is sent.
`GET /api/admin/goals` (admin only) returns every goal with its numbers measured now, its last 12 weeks, its event and, for a goal that is reached and not yet emailed, the email the next check would send.
By hand, always a dry run that writes and sends nothing (beyond refreshing the cached Kit count): `node scripts/goals-check.mjs [--now=2026-11-16T16:00:00Z] [--json]` (production numbers with `pass-env run --`).
To add a goal, add an entry with a new id to the list; never reuse an id, since the id is what records that a goal fired.

## GitHub Actions

All run on GitHub-hosted runners. The repo is **public → unlimited free Actions
minutes**; the only real budget is the Gemini free tier. Every scheduled job
files (and de-dupes) a GitHub **issue on failure**, so nothing fails silently.

| Workflow | Trigger | What it does | Secrets |
|---|---|---|---|
| **`ci.yml`** | PR → main | `tsc --noEmit` and the Worker build; gates what the next deploy ships | none |
| **`sync-upstream.yml`** | the end-of-day Workflow at 20:30 Pacific; fallback schedule 06:00 UTC + manual | The free checks: rebuild `feed.json` from upstream's merged README, open the sync PR if it changed, capture new sites and re-capture the oldest (`--refresh`), measure page evidence and the link checks that are due. No Gemini, except as the fallback: the manual `grade` input, or a scheduled run (Cloudflare didn't start it) grades new sites within the accountant's share | TURSO, R2, SHOTS_BASE_URL (GEMINI only for `grade`) |
| **`health.yml`** | the end-of-day Workflow every night; fallback schedule daily 12:00 UTC + manual | Roster sync, health check of every listed site (except those the hourly re-check owns), the weekly exclusions bot PR, purge of rows delisted 30+ days. No Gemini | TURSO, R2, SYNC_BOT |
| **`recheck.yml`** | started by the Worker's hourly cron at :15 when a site is due; fallback schedule hourly at :40 (skips when Cloudflare started a run in the last hour) + manual | The not-working pool's re-checks that are due (`pipeline/recheck-run.mjs`); an hour with none due is one query and no install. No Gemini, no email | TURSO |
| **`backup.yml`** | daily 05:00 UTC + manual | Gzip snapshot of every table but `cache` and `matchups`, with the schema, → private R2 bucket `portfolio-rank-backups`; restore with `scripts/restore-db.mjs` ([docs/ASSUMPTIONS.md](docs/ASSUMPTIONS.md) section G) | TURSO, R2_ACCOUNT_ID, R2_BACKUP_* |
| **`prewarm.yml`** | started by the Worker's hourly cron at about 09:15 UTC; fallback schedule 09:00 UTC (skips when a dispatched run started that UTC day) + manual | Warm the PSI (Lighthouse) + inspect (polish) caches for every listed portfolio graded or measured by the capture (not "not a portfolio"), so every tiers member has its own, without a fresh PSI result (never measured first, then oldest), up to 300 a day, by hitting the prod API | TURSO |
| **`grade.yml`** | started by the Worker for each "grade my portfolio" request (no schedule, no inputs) | Captures every waiting grade request behind the filtering proxy, uploads the screenshots to the private prefix, grades free-tier requests through the people queue ("Grade my portfolio" above) | TURSO, R2, GEMINI |

The fallback schedules of `sync-upstream.yml` and `health.yml` are kept on purpose: a `fallback-guard` job skips the scheduled run when Cloudflare started the workflow in the last 20 hours (30 for the health check, whose fallback runs daily at 12:00 UTC, 7.5 hours after Cloudflare's start), so they only run when Cloudflare could not start them (no token, or the Worker down); a scheduled `sync-upstream.yml` run then also grades, so grading never stops.
Until the Worker has `GEMINI_API_KEY`, the Workflow skips the night without claiming it and this fallback does the night's work.
`judge-vote.yml` lost its schedule on 2026-11-10, and its ELO-era AI votes were removed on 2026-11-22 (owner, 2026-11-21).
The workflow itself was removed on 2026-12-13 with the AI comparison job (owner: "I do think we should retire it"); no AI comparison runs anywhere.
`backup` calls no Gemini and nothing depends on its exact time, so it keeps its GitHub schedule.
The `prewarm.yml` fallback (09:00 UTC) skips when a dispatched run already started that UTC day, so the 1,800 PageSpeed calls of a full run are never spent twice.
`sync-upstream` runs in the `gemini` concurrency group, so a manual fallback run and the nightly checks never overlap on the runner.

## Budget model

- **Gemini (free tier, shared):** the end-of-day run's accountant (above) for every job, people first.
- **R2 (10 GB free):** 143 KB of images a site (tall desktop and phone AVIF with thumbnails), plus 117 KB while hero.jpg and mobile.jpg are still uploaded (measured on 23 sites on 2026-11-13; [docs/audits/fullpage-images.md](docs/audits/fullpage-images.md)).
  About 0.6 GB for 2,300 sites, plus ~0.2 MB/day of backups: under the cap, $0.
  Lean, 10,000 sites take 1.4 GB and 50,000 take 7.2 GB (`lib/admin/limits.mjs` PROJECTIONS).
- **GitHub Actions:** unlimited (public repo).
- **PSI/Lighthouse:** 25k runs/day (the key's daily quota). A full measure is six runs (three phone, three desktop), so the prewarm's 300 sites a day are at most 1,800 runs (7.2% of the day) and, with eight sites at a time, about 39 calls a minute at most and about 2 hours (3.6 on the worst logged day) with a device's runs 60 seconds apart (`lib/psi-pacing.mjs`). Measuring the whole list of 2,159 sites once takes about 8 days at 300 a day (12,954 runs); after that, every site every 90 days is about 144 runs a day. A try that ends without a new stored result is noted per site and device (`psi_attempts`), and that device waits 1, 3, 7, then 30 days before the next try (a re-measure asked for is tried once at once, then follows it; a new stored result clears the count; the queue puts untried sites first): 100 sites failing on both devices cost 600 runs on the first day, 600 more on days 1, 4, 11 and 41, then about 13 runs a day. An owner's "Re-check my site" marks Lighthouse forced, so the daily job measures that site first. The job measures directly with the `PSI_API_KEY` Actions secret (the prewarm step only); `AUTH_SECRET` is never given to GitHub Actions. A per-minute refusal is retried 3 times after 15, 30 and 60 seconds; only the day's quota stops the job. The admin limits page counts PageSpeed calls made (`psi_calls`), not results stored. **Measured with `scripts/experiments/psi-two-runs.mjs` on 2026-11-26 (12 calls, two sites, phone and desktop):** a run takes 10 to 24 seconds; with no gap the same run comes back; with 30 seconds it did on one of two tries; with 60 and 90 seconds all four tries were new runs, so the gap is 60 seconds. **Still unverified:** the per-minute limit (240 is assumed, not read from a Google page) and how Google words a per-minute refusal against the day's (a 429 whose message does not say "per day" is treated as per-minute). A run that comes back with the same `fetchTime` as the one before counts once, whatever the gap.
- **Cloudflare:** Workers Paid; the Workflow uses one step per batch (about 30 to 60 a night) and a few minutes of CPU a month.

## AI judge (Gemini)

`pipeline/judge.mjs` calls Gemini through `pipeline/gemini.mjs`.

- **Rubric v3** (owner rule 2026-11-10: "code checks facts"; owner decision 2026-11-22: Gemini is asked only whether it is a portfolio with a short reason and the roles the page names, prompt `grade-v3` (the five-second test was dropped from it on 2026-11-23, to be measured by code); criteria in GRADING_CRITERIA.md section 6, defined once in `pipeline/rubric.mjs`; a person's own grade stays on the frozen v2, `pipeline/rubric-v2.mjs`):
  `capture.mjs` stores each site's visible text (at most 4,000 characters, `portfolios.page_text`) and the facts code can check (`pipeline/facts.mjs`, `portfolios.facts`: resume, GitHub, contact, project links that load, own domain, footer year, pages and sections, template, motion, portfolio signals).
  Resume, GitHub and contact come from links and from buttons, `role="button"` and `onclick` controls (a resume needs a resume-like label such as "View Resume", GitHub a github.com URL on the control, and only a short label is read for contact words), a URL a button navigates to from its onclick is a project link (not URLs in data- attributes), and links inside HTML comments do not count ([pipeline/page-controls.mjs](pipeline/page-controls.mjs); facts version 2, measured in the audit in [scripts/experiments/facts-audit/](scripts/experiments/facts-audit/)).
  Facts version 3 (2026-11-22): the capture measures the phone view (390 wide) as well as the desktop view (1440) and merges them (`mergeViews`): a yes/no fact is yes when either view has it, the footer year is the higher, and the link candidates are both views' (the desktop's first); a phone view that is blocked, cannot be read, or is a host's error or placeholder page served 200 (`isErrorPage`: "There isn't a GitHub Pages site here", a parked domain) adds nothing, so the desktop facts stand.
  Up to 8 project links are checked, picked first from the projects (links inside an element whose id, class or aria-label says projects, portfolio, case study or showcase, or featured, works, my work, selected work, work samples, open source, apps, products, experiments, lab, playground, builds or creations, or the same in other languages (projets, réalisations, proyectos, trabajos, projekte, meine Arbeiten, projetos, trabalhos, progetti, lavori, projecten, mijn werk, projeler, çalışmalarım, proyek, karya, projekty, проекты, 项目, 作品, ポートフォリオ, 프로젝트, 포트폴리오 and others; whole words, with Unicode letter boundaries), never a bare singular "work", which on real sites marks work experience and logo walls, or in the section that a heading such as "Projects", "Selected work", "Featured", "Things I've built" or "Mis proyectos" opens (a heading that says the person built, made, founded or worked on things counts too, "What have I built?", "Companies I founded", in up to 14 words, when the things are made things (projects, apps, products, tools, companies, systems and the like) and not a place or an abstraction ("What I've worked on at Google", "Teams we built", "my degree"), never when it starts with "How" (an article's title), and never to end an experience or blog section; the weaker words, "Featured", "Apps", "Open source", count in up to 7 words and yield to a not-projects word: "Featured clients", "Featured in", "Open source contributions" are not projects; in an id or a class a weaker word counts only as the whole name, "apps" as an id, "selected-work" as a class, and bare "featured" never), up to the next heading of the same or a higher level; only h2 to h4 open one, since an h1 is the page's title ("Portfolio", "Ana Ruiz - Portfolio"), and a page whose projects sit under an h1 alone is read by its projects elements; and links to GitHub repositories, never in the nav, header or footer), then from the other outbound links of the home page; a profile (freelancing, link-list, coding, film, book, photo and art sites, a CodePen, Devpost, GitLab, Bitbucket, Hugging Face or Replit user page, an itch.io creator's home page; their project pages count), a certificate (Credly, Microsoft Learn credentials, Neo4j GraphAcademy and the like, and since version 4 a verification or badge page on any host by its path, "/ords/certview/sharebadge", "/verify-certificate"), a credit ("Powered by Hugo & Narrow", "Theme by ...", "Designed by ...", repository included, outside the projects) or any link in a "Find me", "Let's connect" or "Socials" list is never one, and nor is a tool's own site (a language, framework, database, cloud provider or design tool: the exact site only, so an app on a provider's subdomain counts, and a person's own work on a design or API tool counts: a Figma file or prototype, a Canva design, a Postman workspace), a package registry's home page (its package pages count), an article site or a cookie-consent provider or a booking link (Calendly, Cal.com, calendar.app.google, TidyCal); app and extension store listings count.
  A link in what looks like a list of the tools the person uses (a heading that names only that, "Tools I use", "Tech stack", "Skills", "Built with", or an element whose id or class says tools, tech, skills), a cookie or consent banner or a comment widget is only lowered, never removed: it is not in the projects, so it is checked only when slots remain, and a repository is never lowered. A projects element or section wins over such a guess, and a projects heading ends it. A section whose heading says experience, employment, career, education, certifications, credentials, awards, testimonials, clients, network, recognition, press, articles, posts, blog, talks, publications, contributions or "Repos I like" is never projects, whatever its classes: its links are lowered too, repositories included.
  Inside a projects section, a column or card whose first text, holding no link, is a short plain-text title that says work experience ("Company Experiences", "Work experience", "Employment", "Where I've worked"; not "Client work" or "Selected clients") is not projects either, to the end of that column (version 4: krupal-portfolio.vercel.app's employers inside its "Works"). A link to a pull request, an issue or a commit is not a repository.
  Lowered links (the lowest tier: outside any projects section, the projects page's asides) never count and are not requested: only links in a section the page labels as projects, the projects page's main content, the site's own project pages, its own subdomains and repositories count; the others are named ("No project links found in a projects section; 4 other links on the page were not counted"), so certificates, a tool list or documentation links never pass a site (`LOW_TIER`, `LOW_LINKS` "never", `not_counted`). The other choice, "beside" (they count only next to a project link that loads), passed two sites with one real project in the live tests of 75 sites, so "never" is the setting.
  A site's own page whose name says project ("project-sync.html", "work-dashboard", not "works-cited") counts in a projects section, as one under a listing path does.
  Version 3 facts stored before tiers (only if #278 shipped alone) are not re-checked as if every link counted: their check is unknown until the site's next capture.
  A listed address on a code host (github.com/ana, gitlab.com/ana, bitbucket.org/ana) is not a portfolio site: its project links are none found, never the host's own menu.
  When the home page shows fewer than 3 projects, the capture reads the site's own projects page ([pipeline/capture-projects.mjs](pipeline/capture-projects.mjs)), the first same-site link (nav included) whose last path segment is a listing (`/projects`, `/work`, `/portfolio`, `/case-studies`, `/solutions`, `/proyectos`, `projects.html`, and `/made`, `/builds`, `/lab`, `/creations` or (version 4) `/toys` only as the first segment under a label that says the same), else whose whole label names one ("Explore Work →", "Proyectos"); never a path with an about, blog, contact, client, tag or how-it-works segment, or an action a GET could perform (unsubscribe, sign-out, delete, confirm, checkout, pay, download and the like), or a query.
  A hash route of the home page's own address counts the same way, read by its route's segments: "/#/projects" or "/#!/work" (chiragsamal.github.io, an app whose menu switches routes), never an in-page anchor ("#projects") or a route with a query (facts version 4).
  It is only ever a plain GET of that link: loaded in a new tab (a hash route is a load of the home page's own address, since the part after "#" is never sent, and the app's router then shows the route), and only when that answers an error status (an app that answers 404 to a direct load) pressed on the home page, a same-site anchor only, never under a service worker and never for a hash route; while it runs every request but a GET is refused, and so are pings, beacons, event streams and web sockets, and any new window is closed at once; one page, same host, 25 seconds at most for the work itself, after every screenshot is taken, no screenshots of it; a failure adds nothing. Buttons are never pressed.
  It is read once its content has settled (version 4): after the usual waits (the network quiet for up to 5 seconds, 1 second, six short scrolls), it waits until the number of links in its main content has not changed for 1 second and no request for the page, a script or data is in flight, for 15 seconds at most from the first wait and never past 2 seconds before the step's 25-second limit; a page that never settles is read as it stands then.
  A page that has already settled is read as soon as before (the usual waits are part of the window; on 8 live projects pages that had settled it added at most 0.13 seconds to the 3 to 4 seconds of the usual waits), and a list drawn from data that arrives late (alestor123.is-a.dev's repositories, from a serverless API that can take seconds to start) is read with its links.
  The site's own pages for single projects count as project links when they sit under a listing path ("/projects/foo", "/portfolio/bar", "/solutions/x/") or under the projects page's own path, in a home page projects section or on the projects page; the project's own name may be any word but an action ("/projects/dashboard", "/projects/api" count; "/projects/logout" is never requested), and no segment above it is an about, contact, blog, resume, tag, category or action page ("/projects/tag/react").
  On the projects page only, a link in its main content (not the nav, header, footer, a menu, an aside, a list of profiles or a section that is not projects) to a page of the same site counts as an own project page at any path (amanhimself.dev's apps at "/rht", "/lasttimei", version 4), unless it is the home page, the projects page itself, another listing or an action, starts with a language (an ISO 639-1 code, "/en", "/pt-br", "/zh-hant"; "/ai-chat" and "/go-cli" are projects), or its whole label names a section of the site or a step through a list ("Home", "My achievements", "Get in touch", "Let's talk →", "Sobre mí", "Next project", "Older posts", "2"); it is checked as a real page like any own page.
  Below the top of the site, a path with a section of the site (about, contact, blog, resume, tags and the rest above, and uses, now, slash, writing, notes, talks, newsletter, experience, skills, achievements, certifications, awards, publications, research, stack, tools, resources, journey, timeline, authors, topics, series, get-in-touch, lets-talk, privacy-policy, impressum and the same in other languages, contacto, sobre-mi, kontakt, a-propos and the like), a year ("/2024/05/post") or a page number is not one either.
  At the top of the site, a page that is never a project is left out by its path whatever its label: about, contact, get-in-touch, hire-me, work-with-me, resume, cv, blog, posts, articles, newsletter, services, pricing, faq, certifications, achievements, awards, testimonials, privacy, terms, imprint, impressum, legal, cookies, login, signup, account and the common other-language forms (contacto, kontakt, sobre-mi, a-propos, ueber-mich, lebenslauf, servicios, leistungen and the like); so a project named "Resume Builder" at "/resume" is not counted either, a rare case against the common resume there.
  A label that starts with an action is a section's call to action and is left out too ("Download Resume", "Read my latest articles", "See what I'm certified in", "Get my CV"), unless it opens the project itself ("View project", "See the demo", "Explore the app").
  Other section words may also name a project, so there the label decides: "/notes/" labelled "Notes, a markdown app", "/tools/" labelled "Dev Tools Hub" and "/2048/" labelled "2048" count; "/notes" labelled "Notes", a link with no label at a section's path, and a year or a number labelled otherwise do not.
  A menu is found by its shape, whatever it is built from (a `<div class="navbar">` is no `<nav>`, its home link may be a logo image, `menuLinks`): a link to the home page or the projects page itself marks the smallest element around it that holds at least 3 links, and the links at the same depth in it are a menu when at least 70% of them go to the site's own pages and at least half of those, the home and projects links aside, name a section of the site by their label or a word of their path ("/my-certifications"); then its own pages are left out, never a demo or a repository in it.
  So a card grid whose one card is the portfolio itself ("Live" to "/") or a placeholder ("Live" to "/projects"), a breadcrumb's "Home" beside cards named "Todo App" or "Chat", a logo beside project links, and a "← home" line above one paragraph per project are not menus.
  Not on the home page, where a same-site link is a section of the site far more often than a project.
  On the projects page, which is a listing by its path or label, the whole main content counts as the projects, whatever its headings or classes (its title is usually an h1 "Projects", which opens no section); its nav, header, footer and social lists do not, and what looks like a tool list, a banner or comments is lowered as on the home page. So a "/work" page that is a wall of client logos linking to the clients' sites counts those sites as project links: work the person shows.
  The list of 8 takes outbound demo and repository links first (a repository or a subdomain of the site's own domain, "gradesim.stimmie.dev", counts there wherever it sits outside the page's frame and outside a section that is not projects; mail, blog, CDN and similar subdomains do not), then those pages, then the lowest tier.
  A page at any path that the projects page's own menu, header or footer also links is a section of the site, never a project, however its main content links it ("Work together" to "/contact" on portfolio.lewishadden.com, "read the notes" to "/blog" on marbelona.com); a page under the listing ("/projects/sidenote") still counts when a sidebar of projects lists it too.
  Each link counts once, in the highest tier it is seen in, on either page: a link in a work or experience list that the projects list links again is a project (avi-aggarwal.com's hypjam.com, marbelona.com's ParkinganPH), except that a link the home page shows outside its projects (an employer in its About, a webring at amanhimself.dev's foot) is not raised by the projects page's main content, whatever its label there ("Acme" at home, "Acme Inc." in the projects page's intro), unless that page links it more than once, as a project card links its title and its "open app →" (marbelona.com's ParkinganPH).
  One repository is one project: only its first link counts, the one in the projects first (garebear99.github.io's three release pages of one plugin were one), and the same outside page twice, its fragment aside, is one link.
  A folder of a repository, linked by its tree or a file in it ("github.com/ana/js-projects/tree/main/calculator", ".../blob/main/todo/index.html"), is a project of its own, as a beginner keeps practice projects in one repository; its releases, tags, wiki, issues, commits and the files at its top fold into the repository.
  Within that order no outside host takes more than 3 places (`PER_HOST_MAX`) before the others have theirs; on a code host (GitHub, GitLab, Bitbucket, Codeberg) each repository, owner and name, is its own, so eight repositories are eight projects; the places left are then filled in order, and the list keeps page order (version 4: bekahhw.com's "My Work" page had 8 links to one company site that has shut down before its live community projects).
  The project links and own pages are picked first and the lowest tier fills what is left, so a link outside the projects never takes a project's place.
  The list stored for the nightly re-check (`project_candidates`) is this list.
  A header or footer inside an article, section or aside is that card's, not the page's frame (a common template puts each project's links in its card's header), and a heading whose wrapper holds no link opens its section in the one element that comes next ("<div><div>Projects</div><h2>Check out my latest work</h2></div>" then the cards' container), which ends it.
  The site's own pages count only as real pages: when there are any, the check asks once for an address on the same host that cannot exist (a random segment under the same listing path, a plain GET); if that answers an error, own pages count by their status; if it answers 2xx (a host or app shell that answers every address), each own page is fetched (its body capped at 300 KB) and loads only when the lines of its visible text that are on neither that nonsense page nor the home page (the stored page text) hold at least 20 distinct words of 3 letters or more (`OWN_PAGE_MIN_WORDS`); two with the same text of their own count once; the others are counted as checked, not loading (`own_unverified`).
  So a page is judged by the text it does not share with every page of the site, not by a share of the whole page (version 4: bhavaniravi.com answers a made-up address with its home page, and its project pages, a short write-up under the same menu of several hundred words, are 97% the same words; they have 30 to 49 words of their own), while a catch-all host's identical or empty pages and a thin page (a title and a line) still fail.
  Scripts written without spaces between words (Chinese, Japanese, Thai, Lao, Khmer, Myanmar, Tibetan) count every 3 of their letters as a word (`NO_SPACE_LETTERS_PER_WORD`), so a write-up of 60 such letters passes and a title alone does not; Korean, written with spaces but mostly in two-syllable words, counts its words from two syllables.
  When the address that cannot exist answers 2xx but its title or first h1 says it is not found ("NEVO | Project Not Found", "404": a soft 404, as an app that draws its pages in the browser serves; `saysNotFound`), and the home page's title and first h1 do not (a studio named "404 Studio" says it on every page; the home page is asked once to tell), the host tells its pages apart itself: an own page loads when it answers 2xx and its title and first h1 do not say so (`own_check` "not_found_page", version 4: nevo.is-a.dev's 13 project pages are the same shell to a plain fetch but have titles of their own).
  An app that draws its routes only in the browser answers every address with the same shell, so its own pages do not count from a plain fetch, and the capture does not open each of them in the browser: such a site scores on its outbound project links only (eduardconstantin.github.io's are repositories and demos).
  The facts record where the checked links came from (`project_links_from`: home, phone, the projects page and its address) and the list itself (`project_candidates`); the nightly link re-check (`evidence.mjs --links`) tests that same list again for facts of version 3 and up (by today's rule for own pages) and only renews which of them load, keeps the plain-fetch re-pick for versions 1 and 2, and records every check, a page that did not answer included, so the due list always moves on.
  Beside its counts the check stores the links themselves (`project_links.items`, since 2026-11-25): one entry per candidate, at most 8 (`LINK_ITEMS_MAX`, the same as `LINK_CHECK_MAX`), each `{ url, name, kind, verdict }`.
  `name` is the link's visible text (spaces collapsed, at most 80 characters, `LINK_NAME_MAX`; `null` when it has none); when one address is linked several times, it is the text of the link kept (the highest tier), or another link's when that one has none.
  `kind` is "outbound" or "own page", and `verdict` is one of `ok`, `broken`, `blocked`, `own_unverified` (all four counted in `checked`), `not_counted` (the lowest tier left out) or `not_checked` (a private or unreadable address, in no count), so counting the items by verdict gives every stored count.
  A list is stored only when every link's name is known: a path that reads the links from the page (the capture, the grader's free checks, the plain-fetch re-pick for versions 1 and 2) stores it.
  The nightly re-check of the stored `project_candidates` (which keep their shape and carry no text) renews the verdicts and takes each name from the stored list; when there is no stored list, or a link is missing from it, it renews the counts alone and stores no list, so the row stays to do for the whole-list re-measure.
  The list is only for showing the links: no prompt reads it (the grade gets the counts as lines, `factLines`), and it came without a new facts version, so the whole-list `remeasure-all.yml` takes a row whose `project_links` has no `items` as still to do when the code it runs stores the list (`scripts/remeasure-shard.mjs` `hasLinkItems`).
  "Project links load" passes when at least 2 load (`MIN_PROJECT_LINKS`; 3 until 2026-12-01, the owner's decision), and the points give half for each link that loads up to 2, so one dead link among working ones costs nothing; the site's own pages, verified as above, count fully; 1 that loads fails the check with half of the points, and none found fails with none.
  The minimum is read from the stored counts, so it applies to every stored row of version 3 and up at once; a Starting rank a site already has keeps its seed (`lib/tiers-store.mjs` `seedRows`), and a full rebuild of the ranks seeds from the new points.
  A link behind a bot check is neither loading nor broken: it is left out of both numbers, and when the ones behind a bot check could have made the second (1 loads and 1 is behind one) the check is unknown (left out of the score, the library median for the points); all of them behind one is unknown too.
  It is shown as "5 of 8 project links load" (and "; 1 behind a bot check"), or "Project links: none found".
  Facts of version 1 and 2 keep the rule and the words they were measured under (`projectLinksPass`, `projectLinksShare`, `projectLinksText`: one broken link fails, "4 of 5 load, 1 broken"), everywhere they are shown, until the site is measured again, so nothing a visitor sees changes between this release and the whole-list re-measure.
  The footer year is read on either side of the copyright mark ("© 2026", "2020 - 2026 ©"), the year first only where it opens a footer line (the start of a line or after a separator, with only spaces before the mark on the same line), never from a bare year.
  Stored facts carry their version (`v`, `FACTS_VERSION`); a row gets the new facts at its next capture, or for the whole list at once from the manual `remeasure-all.yml`.
  Facts version 4 (2026-11-23) fixes the five misses of the production trial of version 3 on 25 sites: own pages judged by their own text, the projects page's own pages at any path, at most 3 places per outside host, hash routes and the settled projects page (above).
  Version 4 is read by the same project-link rule, words and points as version 3 (`PROJECT_RULE_VERSION`), and everything that treats version 3 so ("version 3 and up": the pass, the shown words, the tiers of the list, the nightly re-check of the stored list) treats 4 the same.
  A version 3 row between the release and its re-measure: it is shown, scored and ranked exactly as before, from its stored counts, so nothing a visitor sees changes at the release; the nightly link re-check, when it comes due (30 days), tests its stored list again with the version 4 rule for own pages, so a site like bhavaniravi.com can move to a pass then, while a list chosen by version 3 (no projects page at a hash route, the projects page read before its list arrived, eight links to one host, own pages at the top of the site left out) stays as it was until the site is captured again; its next nightly re-capture, or the whole-list run (`remeasure-all.yml`, whose `skip_version` default is 4, so it takes every row of version 3 and older), measures it as version 4.
  A re-capture that moves a row from 3 to 4 is the measuring code's change, never a capture problem (lib/capture-problems.mjs `measuring`).
  A grade keeps the copy of the facts and the code checks it was made with, and is never rewritten for new facts, but nothing reads that copy while the row has newer ones: wherever a grade's code items are used (resume, GitHub, contact, own domain, project links, footer year), they come from `portfolios.facts` when its version is at least the grade's copy's, and from the grade's copy otherwise ([lib/fresh-facts.mjs](lib/fresh-facts.mjs)).
  That covers the Code checks score and its fix list (the full tiers rebuild, a new site's Starting rank, and the profile's breakdown, which is made on read), the fact chips on the leaderboard and the home page, the printable report and the list's numbers.
  A site Gemini never graded is scored the same way from its own measured facts ([lib/fresh-facts.mjs](lib/fresh-facts.mjs) `checksReading`), so one site has one number on the profile and the printable report.
  Gemini's answer is never changed, and the removal rule still reads the signals stored with the grade.
  A Starting rank is set from the points once (at capture, the daily tiers task, or a grade's write when the site had none), so new facts move it only at the next full rebuild (`scripts/refresh-tiers.mjs`).
  A project shown in a projects section counts as a project link when its GitHub or demo URL is a link or is written in its button; a "Projects" button that only scrolls to that section is not a link itself, but it counts for the `projects` signal and as an in-page section.
  A grade sends one image (the settled top of the page, local capture or R2 `hero.jpg`), the facts and the page text in a `<site_data>` block the system instruction marks as untrusted, with thinking at `minimal` and a strict JSON schema.
  Rows captured before v2 get their text and facts measured when graded (plain HTTP, or a browser when the server sends under 200 characters; `--no-browser` turns that off) and stored.
  Every grade records `rubric_version`, the model, token usage (input, output, thinking), the facts, the code checks and `checks_score`; grades before v3 also hold Gemini's letter, four dropped scores and `quality_score`, which stay stored and are read by no profile, list, stat, rank or tier (`keptOutputs`); the openskill views' seed, the games' percentiles and a person's report's comparison pool still read the old letter (GRADING_CRITERIA.md section 6).
- **Rubric eval:** `npm run eval:rubric -- --sample 30` estimates v1 and v2 tokens and cost offline for a seeded sample of graded sites (no Gemini); add `--live` to grade the sample with v2 on 3.5 only and compare with the stored grades (it checks today's quota first, logs as job `eval-rubric`, and never writes grades).
  Run it with the database and key through `pass-env run -- npm run eval:rubric -- --sample 30 --live`.

- **Key:** sent in the `x-goog-api-key` header, never as `?key=` in the URL.
  Newer AI Studio keys ("AQ." style) are rejected in the URL, and a URL key leaks into logs.
- **Models:** grades come from `gemini-3.5-flash-lite` only, never from a lower model (owner's decision, 2026-11-10).
  An overloaded (5xx), timed-out or unreachable 3.5 is retried, same model, after 10, 30 and 60 seconds (jittered); if the last retry still fails, that item is left for the next run and the run stops.
  A 429 for a spent per-day quota (`RESOURCE_EXHAUSTED` on a `PerDay` quota) stops the run; the rest waits for tomorrow's quota.
  Any other 429 (per-minute) means slow down: wait Google's `RetryInfo` delay (or 60 seconds) and retry 3.5, up to 5 times.
  Why a run stopped early goes to its job summary ("Stopped early: ..."), including that there was no fallback.
  A rejected key (401, 403, 400 `API_KEY_INVALID`) or a bad request fails the call.
  `gemini-3.1-flash-lite` is only for explicitly labelled experiments and non-ranking analysis, never written into grades or ratings.
- **`GEMINI_FALLBACK`:** `off` by default; `on` brings back the per-call fallback to 3.1 from #54 (a call that still fails after its retries goes once to 3.1, and a spent 3.5 quota moves the run to 3.1).
  It exists for labelled experiments run by hand only: the run prints an "experiment mode" warning, and every answer keeps the model that gave it.
  `sync-upstream.yml` pins it to `"off"` in its env, so no repository variable can turn it on for production grades.
  `--model M` uses only `M`, with no fallback.
- **Pacing:** one limiter per run spaces every request evenly, retries included: `--rpm`, else the `GEMINI_RPM` repository variable, else 8 per minute.
  `sync-upstream` (grading) runs in the `gemini` concurrency group, so two grading runs never overlap.
- **Monitoring:** every Gemini HTTP request is a row in the `gemini_requests` table (time, job, run id, model, status, reason, latency, input, output and thinking tokens from `usageMetadata`, retry and fallback flags).
  Each run's job summary shows the requests per model, 5xx and 429 answers, retries, fallbacks, tokens and an estimated cost, plus the quota day's requests per model (midnight to midnight Pacific, when the free quota resets) against the daily free quota, with a warning from 80%.
  Each row's `job` is the budget's job name (`grade-new`, `content`, `people-grade`, ...; older rows say `rubric` and `pairwise`, and the removed `compare`, `grade-changed`, `regrade` and `discovery-screen`).
  The quotas default to 500 a day for 3.5 and 500 for 3.1 (the owner's numbers) and can be changed with the `GEMINI_DAILY_QUOTA` repository variable (JSON, `{"model": requests}`).
  Cost estimates use `GEMINI_PRICES` (JSON, `{"model": {"in": usd_per_1M, "out": usd_per_1M}}`), else Google's published paid rates on 2026-11-10 (3.5 Flash-Lite $0.30 in / $2.50 out, 3.1 Flash-Lite $0.25 / $1.50); thinking tokens are billed as output.
- **Budget:** every grade asks the budget accountant ([pipeline/budget.mjs](pipeline/budget.mjs), "End-of-day run" above); `GEMINI_GRADING_BUDGET` is gone.
  `judge.mjs rubric` (the manual fallback) starts a grade only with room for its 4 possible requests in the "Grade new sites" share.
  Sites past the budget are deferred to tomorrow, which is not a failure.
- **No catch-up mode:** catch-up mode (grading on 3.1's budget once 3.5's was used) was removed on 2026-11-10; the code no longer reads `GEMINI_CATCHUP`, and the repository variable is `"false"`.
- **Graded once:** a site is graded when it is added and never re-graded automatically (owner, 2026-11-16 and 2026-11-21); the re-grade queues for 3.1 grades and older rubric versions were removed on 2026-11-22, so the 3.1 grades written before 2026-11-10 stay as they are.
  When a site is graded again (its one fresh grade after the owner's review, a manual tool, or `--force`), the old grade (model, tier, `is_portfolio`, scores, date) moves to `rubric_history` instead of being overwritten.
- **Failing loudly:** `judge.mjs` exits 1 when the key is rejected, when there was work and nothing was judged, or when most rows were skipped because their screenshots were unavailable, so the "Notify on failure" step files an issue.
  Skipped rows are counted on their own, never as attempted.
  The counts (queued, judged, abstained, errors, skipped, deferred) go to the run's job summary.
  A spent 3.5 quota or grading budget is planned waiting, not a failure: the rest is counted as deferred and the run exits 0, even with nothing judged.
  A 3.5 that stays busy through its retries stops the run too; it exits 0 if it judged something, and 1 if it judged nothing.
- **Which model judged:** each rubric stores the model that actually answered in `ai_rubric.model`.
- **The ELO-era AI votes** (`judge.mjs pairwise`) were removed on 2026-11-22 (owner, 2026-11-21).
  The 75 votes they cast count for nothing since 2026-12-13: no rebuild of the tier rating or of the ELO board replays them, and the owner's cleanup deletes their rows from `votes` (rater `ai:flash-lite`; [RANKING.md](RANKING.md) "Retiring the AI votes and the old tables").

## Starting rank from code (owner, 2026-11-22)

The owner's rule: "the starting rank you get is based off of clear verifiable code measurements", Gemini's grading "separate from the ranking", and "a site should have a tier" from its first measure; the Starting tier is by place in the Code checks score only, with no gates, and votes decide after the start.

All of this starts with the next release: every production job runs released code, and merging changes nothing in production.

- **Who is ranked** ([lib/tiers-store.mjs](lib/tiers-store.mjs) `libraryMember`): a listed site that is not hidden (health `down`), not removed by its verified owner, not graded "not a portfolio" and not waiting for its one fresh grade after an Undo, which Gemini graded "a portfolio" (every member before this rule), or which has a good capture (`status` live, a screenshot, and a stored page that shows the site, `lib/reviews/stored-capture.mjs`), measured facts and at least 4 of the 6 portfolio signals (`pipeline/portfolio-guard.mjs` `STRONG_SIGNALS`).
  A measured site with fewer signals and no Gemini answer waits; two things rank it later: Gemini's "yes" (as the grade is written, `rankForWrite`), or the owner keeping it on the review page ([lib/reviews/keep.mjs](lib/reviews/keep.mjs)).
- **When** a site gets its Starting rank: right after its capture is stored (`pipeline/capture.mjs` calls `rankFromCode`), in the daily tiers task for any it missed (`dailyRun`: `seedNewcomers`, at most 300 a day, then the cutoffs), and in the full rebuild.
  Each newcomer is placed among the members by its points (the rebuild's points histogram and medians), as a new grade always was; nobody else's rating or votes move.
- **The order**: the Code checks score, then the date first measured (the first grade for sites graded before this rule, else the date stored with the rank, else the capture date), then the address ([lib/tiers.mjs](lib/tiers.mjs) `compareSeed`); Gemini's score is never read.
  The stored `gkey` (Gemini's grade key) is kept and no longer read by the order.
- **Gemini's later grade** never moves a site that has its Starting rank; its "not a portfolio" goes through the Removal rule exactly as before, and a site that answer leaves listed only for review stays ranked; any answer that is not a "yes" takes the site out of the order at once (`rankForWrite`).
- **Leaving and coming back**: the trigger `tier_member_out` only ever takes a site out (delisted, health `down`, or graded "not a portfolio"); it replaces `tier_member_sync`, which needed a Gemini letter and so would have dropped every code-ranked site.
  A site comes back only through the membership rule: the next daily tiers task (`seedNewcomers`) puts it back with the rating, votes and starting points it had, or a Gemini "yes" as the grade is written.
  So a site that recovers from `down` is out until the next daily run (at most about a day), where the old trigger put a graded site back at the health check's own write.
- **Where the rank lives**: `tier_ratings` (the tier store); a Gemini grade still keeps its copy in `ai_rubric.rank`, and a site without a grade has none.
- **Lighthouse**: the nightly prewarm measures every listed site the membership rule accepts (Gemini's "yes", or a capture with facts and 4 or more signals, or a member already), so code-ranked sites get their own speed scores.
- **How points are shown** ([lib/check-points.mjs](lib/check-points.mjs) `formatPoints`): the profile, the tier card, the quickest points and the printable report show each item, the total and each gain to one decimal when it is not whole ("9.4/10", "10/10", "61.6 of 100"), and never round a score up to its maximum, so a shown score never claims full marks that were not earned.
  An item short of full marks is also stored below its maximum (SEO 99 and best practices 100 is 9.9 of 10, not 10).
  Every stored point is to one decimal, so the items shown add up to the total shown; the order uses the same values.
- **Gemini's letter** is no longer asked for (rubric v3) and an older grade's letter is never shown or counted: no profile shows a Gemini report card (owner, 2026-11-23), the home page and the old leaderboard show the Tier only while `RANKING_V2` is on and nothing otherwise, and polls, live stats and blog facts choose by the Tier (`lib/tiers-letters.mjs` `siteTiers`).
  The visitor grader ("Grade my portfolio", off) still asks the frozen v2 prompt and shows Gemini's letter on its own reports until the owner decides what that report shows.

## Ranking: code checks first, then people's votes

Every site starts from its Code checks score, which sets its first place and tier letter, and people's face-off votes refine it from there (owner, 2026-12-08); no AI comparison runs and no Gemini letter moves a rank.
[RANKING.md](RANKING.md) describes it: where the letter comes from, what a face-off vote does today, what the `RANKING_V2` switch changes for visitors, and the commands.
The switch `RANKING_V2` only shows the tiers that code already stored; it starts no AI request.
The earlier OpenSkill leaderboards (People, AI and Merged) were never shown, and their code and the AI comparison job were removed on 2026-12-13 (owner: "I do think we should retire it").
Nothing creates or reads their tables any more (`comparisons`, `site_ratings`, `rank_history`, `ranking_runs`, and `site_fingerprints` and `rating_resets` from the change detection removed on 2026-11-22).
Dropping them from the production database, and deleting the AI judge's 75 old votes, is one script the owner runs once: `scripts/retire-ai-ranking.mjs` ([RANKING.md](RANKING.md) "Retiring the AI votes and the old tables").

## Required repo secrets

`TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `GEMINI_API_KEY`,
`R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`,
`R2_BACKUP_ACCESS_KEY_ID`, `R2_BACKUP_SECRET_ACCESS_KEY` (an R2 token with Object Read & Write on `portfolio-rank-backups` only),
`SHOTS_BASE_URL` (public R2 base). Optional: `GH_SYNC_TOKEN` (keep the upstream
fork mirror synced too). The app reads `SHOTS_BASE_URL` from `wrangler.jsonc` vars to
serve images.

## Local pipeline scripts

- `pipeline/capture.mjs [--upload-only] [--only s] [--force]` - Playwright capture + R2 upload
- `pipeline/judge.mjs rubric [flags]` - Gemini grading (`node --test tests/gemini-judge.test.mjs tests/judge-run.test.mjs tests/rubric.test.mjs` tests it offline with a mocked Gemini)
- `npm run eval:rubric -- --sample 30 [--live]` - rubric v3 eval (offline token and cost estimate; `--live` grades the sample)
- `npm run docs:rubric [-- --check]` - regenerate (or check) the rubric table in GRADING_CRITERIA.md from `pipeline/rubric.mjs`
- `pipeline/generate_feed.py <readme> <out> [--exclude f] [--add f] [--max-shrink 0.05]` - build feed.json (reads the README, then runs `pipeline/build-feed.mjs`)
- `pipeline/health-check.mjs [--limit N] [--no-browser] [--exclusions] [--dry-run]` - the nightly health check; `--exclusions` plans the export once a week and applies it until it lands; `--dry-run` checks every site and writes nothing, not even the roster sync (`LOCAL_DB_FILE=...` for a scratch database)
- `node pipeline/recheck-due.mjs` - how many sites the hourly re-check has due; `node pipeline/recheck-run.mjs [--no-browser] [--controls N] [--dry-run]` - run it (`--dry-run`: writes nothing)
- `pipeline/purge-delisted.mjs [--dry-run]` - delete screenshots and rows delisted for 30+ days that we removed (in `data/excluded.json`, or an old spelling)
- `node pipeline/owner-removals.mjs [--dry-run]` - add portfolios their verified owners removed to `data/excluded.json` (the nightly health workflow runs it)
- `node pipeline/review-additions.mjs [--dry-run]` - add sites the owner confirmed (or the review rule applied) as portfolios on `/admin/review` that are off the list to `data/additions.json`, and take back undone ones (the daily upstream sync and the nightly health workflow run it)
- `node scripts/retire-ai-ranking.mjs [--apply] [--backup FILE]` - the owner's one-time cleanup: delete the AI judge's old votes, rebuild the ELO board and the tier ranking from people's votes, drop the six old tables; a dry run unless `--apply`, which takes a backup itself first (into the git-ignored `data/backups/`) or uses `--backup FILE` at most an hour old (RANKING.md)
- `node scripts/model-watch.mjs [--dry-run]` - the weekly model watch by hand (needs `GEMINI_API_KEY` for the model list; no generate calls)
- `node pipeline/fullpage-backfill.mjs [--limit N] [--minutes M] [--concurrency C] [--only s] [--dry-run]` - tall desktop and phone images with thumbnails (AVIF, `<shot_key>/<v>/`) for up to N listed sites captured before the capture made them; changes no grade, hero.jpg or capture date (the nightly free checks run it with a cap)
- `node pipeline/capture.mjs --refresh N` - also re-capture up to N sites whose screenshots are due: asked for, then 90 days old (finds redesigns)
- `node pipeline/evidence.mjs [--limit N] [--links N] [--no-browser]` - measure page text and facts for rows waiting for a grade without them; `--links N` also measures again up to N sites whose project link checks are due
- `scripts/backup-db.mjs` - DB → R2 snapshot · `scripts/restore-db.mjs` - snapshot → a new, empty database · `scripts/export-grades.mjs` - grades → CSV
- `scripts/r2-check.mjs` - R2 connectivity · `scripts/r2-upload-one.mjs <key>` - single-site upload
