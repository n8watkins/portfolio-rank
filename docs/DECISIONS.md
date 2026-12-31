# Decisions

The owner's standing decisions and the technical choices made with them.
This file is the single source of truth: read it before changing product, grading, ranking, content or email, and add every new decision here, with its date, in the same change.
The order of work lives in [ROADMAP.md](ROADMAP.md); how the running system works lives in [AUTOMATION.md](../AUTOMATION.md) and [GRADING_CRITERIA.md](../GRADING_CRITERIA.md).

Each entry says who decided ("owner" for Nathan, "agent" for a technical choice made under his rules), the date, one line of why, and a status:

- **built**: merged on `main` (with the PR number).
- **building**: a lane or PR is open.
- **planned**: decided, not started.

## Gemini

- **Grades and ranking comparisons from 3.5 Flash-Lite only, never a lower model** (owner, 2026-11-10). Status: building (#63).
  `gemini-3.5-flash-lite` makes every grade and every AI vote.
  An overloaded, timed-out or unreachable 3.5 is retried on 3.5 after 10, 30 and 60 seconds; if it is still busy, or its daily quota or grading budget is used up, the item is left for the next run, with no fallback to 3.1.
  A run that stops this way says why in its job summary; it fails only when it did nothing for a reason other than a spent budget or quota.
  `gemini-3.1-flash-lite` may only be used for explicitly labelled experiments (the weekly 3.1-vs-3.5 comparison was one until it was removed on 2026-11-21) and non-ranking analysis, and is never written into grades or ratings.
  The fallback code from #54 stays behind `GEMINI_FALLBACK` (default `off`) for those experiments; the grading and vote workflows pin it to `off`.
  Why: one consistent judge for every grade and every comparison matters more than speed; the backlog can wait a few days for 3.5's budget.
- **The key goes in the `x-goog-api-key` header, never in the URL** (agent, 2026-11-10). Status: built (#52).
  Why: newer AI Studio keys are rejected as `?key=`, which is what killed grading from late July, and a URL key leaks into logs.
- **Every grade and vote records the model that answered** (owner, 2026-11-10). Status: built (#52).
  Why: the two models can score the same site differently, so a grade without its model can't be compared.
- **A dead key turns the run red** (agent, 2026-11-10). Status: built (#52).
  Why: grading was dead for three months while every job showed green.
- **Quotas: 500 requests a day on 3.5 and 500 on 3.1, per Google Cloud project** (owner, 2026-11-10). Status: built (#54).
  The defaults live in code; `GEMINI_DAILY_QUOTA` overrides them (a repository variable, and optionally a Worker variable).
  Why: these are the owner's free-tier numbers; Google counts per project, not per key, so a second key in the same project adds nothing.
- **Pacing and a request log** (agent, 2026-11-10). Status: built (#54).
  One limiter per run spaces every request (8 a minute by default), every request is a row in `gemini_requests`, and each run's summary shows today's totals against the quotas with a warning from 80%.
  Why: real numbers instead of estimates, and one place to see when a quota is about to run out.
- **No catch-up mode; the backlog is graded on 3.5's daily budget** (owner, 2026-11-10). Status: built (#63); since #69 the budget is the end-of-day run's "Grade new sites" share.
  The repository variable `GEMINI_CATCHUP` is `"false"` and the code no longer reads it; ungraded sites are worked through over the coming days, within 3.5's grading budget.
  Why: catch-up mode wrote 3.1 grades, which the "3.5 only" decision rules out.
- **Conditional re-grades of 3.1 grades on 3.5** (owner, 2026-11-10). Status: superseded on 2026-11-21 (see "Graded once; five scheduled jobs removed" under Grading); was built (#54).
  Every existing 3.1 grade is queued for a 3.5 re-grade from spare 3.5 budget, and the old grade moves to `rubric_history`, so each re-grade is a free 3.1-vs-3.5 pair for the Sunday comparison report.
  No new 3.1 grades are made, so the queue only holds grades from before the "3.5 only" decision.
  The re-grades stop once that report shows no meaningful difference (for example, tiers differ on 10% of sites or fewer), and the quota goes back to ranking and content.
  Why: the leaderboard should compare like with like, but not spend quota proving a difference that isn't there.
- **A paid key comes later, with a hard cap** (owner, 2026-11-10). Status: planned.
  Free quota first; billing with a Google budget alert and an in-app daily cap only when grades outgrow it.
  Revisit at the public launch of the grader or when traffic grows (see "Free tier everywhere").
  Why: a grade costs about $0.001 on rubric v2 at paid rates, so paid is cheap, but free covers today's volume.
- **Free tier everywhere: no region blocking, a clear notice and your own key** (owner, 2026-11-10). Status: free tier and no region blocking stand; the own-key option is superseded (2026-12-13, "No own-key grading; one report path through /add" under "Grade my portfolio").
  PortfolioRank stays on Gemini's free tier and blocks no region.
  Google's terms allow only Paid Services when an API client is offered to people in the EEA, Switzerland or the UK, and ask free-tier users not to send personal information ([ASSUMPTIONS.md](ASSUMPTIONS.md) summary item 1, A9); the owner accepts that risk for now.
  In its place: wherever a visitor starts AI work (the future grader and re-grade requests), a clear notice that the AI runs on Google Gemini's free tier and that people shouldn't submit private details, and a bring-your-own-key option so a visitor can grade on their own Gemini key.
  Browsing, leaderboards, face-off and guess-the-rank voting, polls, the blog, profiles and the background grading of listed sites need none of this.
  Revisit at the public launch or when traffic grows; switching to paid billing removes both issues.
  Why: the owner prefers one open site for everyone over geo-blocking, and only public portfolio content reaches the model.
- **Public by design** (owner, 2026-11-10). Status: built for page text (#72); the wording goes on the privacy page ([legal/privacy.md](legal/privacy.md), draft).
  The wording:

  > Public by design.
  > PortfolioRank only works with portfolios their owners published for the public to see.
  > Before any page text reaches the AI, we remove email addresses and phone numbers.
  > Names, public photos and the portfolio's own content stay, because that's what a portfolio is for.
  > Nothing is blocked by region.

- **Contact details never reach Gemini** (owner, 2026-11-10). Status: built (#72).
  Before any page text goes into a prompt (rubric v2 grades, one-on-one and batched comparisons), email addresses, phone numbers and mailto:/tel: links, spelled-out addresses included ("jane at example dot com"), become `[email]` and `[phone]` (`pipeline/redact.mjs`).
  The contact fact check still works, since code measures it from the page's links, and the grader is told what the tokens mean.
  Why: the free tier's terms ask not to send personal information, and the model needs to know a contact path exists, not what it is.
- **A cut-off answer is a failed answer** (agent, 2026-11-10). Status: built (#72).
  Every Gemini response's `finishReason` is logged in `gemini_requests`; an answer that did not finish with `STOP` (`MAX_TOKENS`, `SAFETY`, a blocked prompt) is never stored as a grade or a comparison and is not retried.
  The answer caps leave room for thinking, which `maxOutputTokens` counts: 2,048 for a grade (was 600) and 1,024 for a comparison (was 400); only tokens produced are billed.
  Why: a truncated JSON answer must never become a grade, and 3.x models think a little even at `minimal` ([MODEL-LIMITS.md](MODEL-LIMITS.md)).
- **Error bodies are kept** (agent, 2026-11-10). Status: built (#72).
  The first 300 characters of every Gemini error body (429s name the limit that was hit) go to `gemini_requests.detail`, on one line, with anything key-like removed.
  Why: test G3 in ASSUMPTIONS.md; the classifier can later match Google's quota id instead of a regex.

## Cleanup and the list

- **Our own cleanup, our list wins** (owner, 2026-11-10). Status: built (#53).
  Every background job works only on sites on the current list; rows that leave the list are deleted after 30 days, with their votes kept.
  Our exclusions override the community list, and `/removed` shows what was removed and why.
  Why: 254 unlisted sites were still being graded and voted on, and we can't rely on the community list being right for our purposes.
  Changed on 2026-11-22 (next entry): a site the community list drops no longer leaves our list, and only rows we removed are deleted.
- **A community list removal changes nothing on our side** (owner, 2026-11-22: "a community list remove shouldnt change anything on our side"; earlier: "it could be the case that the removed sites are still portfolios ... we should be doing our checks on the sites they are removing as a failsafe. if people want to remove their portfolio from our site they have to go through our claim process."). Status: building (#274).
  A site on our list that the community list drops stays on `data/feed.json`, recorded in `data/additions.json` (`source: "left_community_list"`, `left_on`, the day the nightly rebuild first saw it gone); the health check hides and shows it like any listed site, and only our exclusions (dead, down, duplicate, not a portfolio) and an owner's removal through the claim process take it off.
  Respellings, excluded sites and README lines that were never web addresses are not carried; the purge deletes only rows we removed (in `data/excluded.json`, or an old spelling of a listed site); nothing is sent to the community list.
  The 25 sites dropped before this rule, delisted on 2026-11-10 and 2026-11-16, were recorded by hand so the next sync lists them again.
  Why: the community list removes lines through its automatic broken-link reports (paused hosting, a 404, an expired domain), which is not a judgement that a site is not a portfolio, and the first of those rows would have been deleted on about 2026-12-10.
- **The capture gives a working site every chance before calling it failed** (agent, 2026-11-14). Status: building (this PR).
  A 401, 403, 429 or 503 or a TLS failure on the plain pre-check is left to the browser (often a bot filter, or a certificate the browser accepts); a page with no text yet gets up to 15 seconds to render before it counts as blank; a screenshot that times out or hits Chrome's "Unable to capture screenshot" is taken again through the DevTools protocol.
  Why: 30 sites the owner confirmed as portfolios on 14 November failed the nightly capture (13 on a 403 to the pre-check alone, 9 blank after 3 seconds, 6 on a screenshot error) while a browser loaded all of them.
- **Failing health checks never reach the owner: the temporary pool, then the archive** (owner, 2026-11-23: "if something is failing a health check, it doesn't go to review by me, it gets checked, it gets put in a pool, it gets automatically disabled and goes to a pool and that pool gets periodically checked. And after 90 days, it gets put into the archived section. And then maybe we could have an archive review ... once a month to see if they pass any health checks. And if they do, maybe we could regrade them"). Status: building (`feat/temporary-pool-and-archive`).
  One ladder for every failed check (does not answer, an HTTP error, parked or for sale, blank, a redirect to a social profile, a blocked capture of a site never captured, a duplicate): out of the AI's work at the first failure, hidden in the temporary pool when the next day's re-check fails too, back as it was on one passing check, archived (`data/excluded.json`) after 90 days.
  It replaces the 3-weeks rule for pages that answer with the wrong thing ("Health check thresholds", below), which is gone.
  The archive (`down` and `dead` entries) is checked on days 7, 14 and 21 after archiving, then monthly, with the plain health check (no Gemini); a site that passes comes back as a new site, at any point after it was archived (owner: "It shouldn't keep its old votes because if they're uploading a new thing and it was deleted before ... It can't keep its own votes. We don't know if it's the same thing."): no old votes, rating, tier, grade, face-offs, likes, claim or review decisions; captured, measured and ranked from code like a site listed for the first time.
  The old rows move to a closed-off key, `archived:<day>:<address>` (`pipeline/archive-return.mjs`), kept as history; claims, owner verification and other rows pages list on their own are deleted. Moving one side of a face-off leaves the other site's rating exactly as it was while the old site was archived (measured on a test database).
  A site back from the temporary pool, never archived, keeps everything, votes included (the orchestrator's reading of his words; the owner confirmed it on 2026-11-29, "go with your recommendations"; `tests/pool-and-archive.test.mjs` measures it).
  After the independent review of the pull request: weak verdicts (blank, a blocked capture, a social redirect, a duplicate) are confirmed a week after the first failure, positive evidence the next day; at most 20 sites hidden in 24 hours, the rest waiting their turn without an alert (the second review replaced a brake that held a real cluster forever); a spike of new failures (over 100 in 48 hours, or 50 of one kind) holds those sites and alerts once, lifting by itself, with full evidence needed again after it; a challenge page with no words is a bot wall; an archived site comes back only when its page carries the listed person's whole name, in order, near the top (Unicode-aware; a one-word name in the title or first heading); a blocked-capture site keeps its captures in the pool; a nightly plain request can bring a hidden site back sooner, never fail it; a pool return rejoins the tiers at once.
  The third review: weak verdicts (now also "not the site" and the browser's error page) are hidden at most 5 a day and counted over 8 days for their own freeze (over 50), which lifts only when fewer than 50 of its held sites still fail, so a reader fault that keeps going hides no real site; the old rule's failing rows keep their first failure date on release night; an archived site also comes back with strong portfolio signals instead of the name (a handle), and a name of only short words is matched in the title or first heading, since a return starts fresh and goes through the door; detectors can veto a return (`RETURN_VETOES`).
  The fourth review: the weak freeze is per kind, so one kind's cluster leaves the others moving, and a site held 14 days is released into the weak drain, so no hold lasts forever; more than 15 weak hides in a week raises an alert with no hold, for a slow reader fault under the freeze's limit.
  The fifth review: the freeze alert stays up after a release while released sites drain or were hidden in the last week; all weak kinds together over 50 freeze every kind with 10 or more; never-shown blocked-capture rows are left out of the weak counts and allowance; and the weak drain slows to 1 a day while the leak alert is up, which clears only at 5 a week. None of these hides a visible site earlier than before; a never-shown row goes to the pool on its own confirming day instead of waiting for the weak allowance, which changes nothing visitors see.
  A listed address that fails while the site answers at its own address with www or https (where it ended on an earlier good read) is not a failure, after http://gianlucafiore.it (a stale server among its DNS answers): only the scheme or the www may differ, never the path or the domain, and the profile's Visit link opens the working address meanwhile.
  Not-a-portfolio removals, owner requests and duplicates never come back this way.
  Bot walls (owner: "if I confirm that this site is fine, I'd like to know that we don't just automatically put it into the pool from the other checks ... I'm okay with having to confirm, reconfirm bot-walled sites if they fail a future health check"): a wall alone never fails a site; the owner is asked once; after that no check asks again or pools it for the wall, until it fails a real check and comes back.
  Low portfolio signals alone never pool, hide or queue a site (the orchestrator's default from the evidence, flagged to the owner as his to overrule): dustinbrett.com reads 0 of 6 and all 15 low-signal sites of 2026-11-23 load and were graded portfolios; the site stays listed, recorded as one the code could not read.
  What reaches the owner's review now is only a judgment call: a model's "not a portfolio" on a site accepted before (or one the code disputes), an address-rule hold, a visitor's report, and a first-time bot wall; rows whose reason no longer holds close by themselves.
  Why: his review queue held 46 rows on 2026-11-23 and none needed his judgment (42 low-signal rows, 27 of which measured 2 to 6 of 6 again days later and were never closed; 4 bot-wall rows, 2 stale).
- **A hidden site keeps its pictures for 30 days, then they are deleted** (owner, 2026-12-23). Status: building; the nightly job only lists the sites, and deleting stays off in code until the owner approves that list.
  Counted from the day the site was hidden; its address, name, reason, dates, votes and ratings stay, checks go on to day 90, and a site that comes back gets new pictures.
  Duplicates and sites waiting for the owner's review keep the older rule: their pictures go with their row (`pipeline/hidden-pictures.mjs`).
  Why: a dead site's pictures were kept for about 120 days, and nothing shows them after the first day.
- **The address rule reads the address a site ends at too** (coordinator, 2026-11-23, from the 312-site benchmark). Status: building (`feat/temporary-pool-and-archive`).
  The host rule runs on the listed address and on the final address after redirects (the health check's `final_url`, else the capture's), under the same ladder, record and limits: git.id.au, which forwards to a GitHub profile, is caught; a custom domain that forwards to its own `github.io` site is not.
- **A site that stops working leaves the AI's work at once and the site a day later** (owner, 2026-11-16: "I don't want the AI to waste a comparison if we're comparing it against something that's lost"; "if it's not working, it's not in the profile, it's not available for people to search for"; "we're not going to tell the site owner"). Status: building (this PR).
  A site that does not answer (paused hosting, a deleted deployment, a dead domain, a refused connection) is out of grading and AI comparisons at its first failed check, still shown; re-checked about an hour later and the next day with the full check; still failing, it is hidden everywhere and its profile answers not found.
  Nothing is deleted, and a site that passes comes back as it was; a not-working site is re-checked daily for a week, weekly to day 30, then monthly, and leaves the list after 90 days.
  Bot walls, checks that could not tell and pages that answer with the wrong thing (parked, blank, a duplicate) never enter it; nobody is emailed. (Since 2026-11-23, above, pages with the wrong thing take the same ladder.)
  The numbers (the next day, the cadence, 90 days) are constants in `pipeline/not-working.mjs`.
  Why: of 30 failed sites on 2026-11-16, 21 were really down (9 paused hosting, 1 deleted deployment, 11 not answering) and stayed visible and in the AI's work for about two weeks; 2 came back by themselves within a day, hence the next-day re-check.
- **The full health check runs every night** (owner, 2026-11-16: "we should probably just check it every day"). Status: building (this PR).
  One plain request per site per night, the browser only for unclear answers; the sites on the not-working ladder are the hourly re-check's, never checked twice in an hour.
  Everything that counted weeks counts time: the 3-week rule for pages that answer with the wrong thing counts a failure once a week however many runs, and the owner's alert for sites the check cannot tell about comes after 28 days, not 4 runs.
  The export to `data/excluded.json` stays weekly, so its bot pull request does not become daily.
- **Health check thresholds** (owner, 2026-11-10). Status: built (#53).
  Weekly check (nightly since 2026-11-16, above); for a page that answers with the wrong thing, `live` to `suspect` on any failure, `down` only after 3 failed checks in a row, each on a week of its own, spanning at least 13 days; a pass resets to `live`.
  Superseded on 2026-11-23 by the one ladder of the temporary pool (above): every failed check is hidden the next day if it still fails.
  Bot walls are inconclusive, a redirect to another domain is a move, a run where more than 30% fail records nothing, and at most 10% of the list leaves at once.
  Updated after the 2026-11-16 audit (agent, owner's rules: a bot-walled site is never removed, a removal always leaves a record the owner can see and undo): a timeout, a dropped connection, a temporary DNS failure or a crash of the check is inconclusive, never a failure; a run where more than 15% are inconclusive, or the browser cannot start, records nothing; a site unknown for 4 weeks goes to the owner; a "not a portfolio" grade leaves only through the review queue; a removed "down" site that passes the full check again comes back by itself (checked monthly).
  Why: a pinned 2.5-year-old User-Agent and a slow page body made live sites fail every week, and a bot wall the check did not recognise could remove a site the owner wanted to review.
  Failed captures retry after 1, 2, 4, 8, 16, then every 30 days.
  Why: one check of every site found 1,995 fine and a handful of noisy failures, too noisy to remove anything on one result; one screenshot timeout used to hide a site forever.
- **Free portfolio-likeness check before Gemini** (agent, 2026-11-10). Status: built (#53).
  Six yes/no signals from the page; a page with one or fewer is flagged and graded first so Gemini's `is_portfolio` confirms or clears it, never removed for it.
  Why: catches non-portfolios for free and spends Gemini only on the doubtful ones.
- **Upstream is report-only** (owner, 2026-11-10). Status: built (#53).
  A monthly report lists only what the community list's own Saturday link checker misses; opening a PR there is off.
  Why: their checker already removes broken and parked links, so our PRs would duplicate it.
- **Re-check verdicts kept on file** (owner, 2026-11-13). Status: building (this PR).
  The "not a portfolio" verdicts of the 543 re-check go into `data/excluded.json`, so those sites are never captured or graded again: kind `not_portfolio` for what both AI graders called not a portfolio, what a code rule settled, and what the owner decided on review; kind `dead` for names that no longer resolve and broken deploys, checked again every few months (`recheck_after`, about 3 months; one that answers then leaves the list); kind `duplicate` with `duplicate_of` for another address of a kept site.
  Each entry keeps who decided (`decided_by`) and what they said (`evidence`); `/removed` shows only the kind, a short reason and the date.
  Why: the owner wants a verdict to stand, not to be re-earned on every capture, while a dead site gets a way back.
- **Feed shrink guard** (agent, 2026-11-10). Status: built (#53).
  The sync fails rather than write a list more than 5% smaller.
  Since 2026-11-22 it also fails when the community list drops more than 5% of our list in one night, since such sites now stay on the feed (agent).
  Why: a broken upstream file should never wipe the site, or fill the record of sites the community list dropped.

### Discovery (2026-12-13)

- **Discovery remembers what it checked, and its rules widen** (owner, 2026-12-13: "we need to turn on remembering what we checked"; "expand the scope beyond just software development ... really anything technical that has a digital footprint that they are responsible for, blogs do not count"). Status: building (#387).
  Any technical field counts (design, product and project management, video editing, motion and 3D, data, QA), each with its own signals: a Behance, Dribbble or Vimeo link counts like a GitHub link.
  A blog with no work shown is left out.
  A page not in English is kept with a note on whether it offers an English version, and a template is a note, not a drop ("not that big of a deal ... not necessarily reliable").
  Every site checked is remembered in the seen-set, so it is never fetched twice ([DISCOVERY.md](DISCOVERY.md)).
- **The wider rules are a trial, tagged and reversible** (owner, 2026-12-13: "I'd like to make a note to track these specific additions to see if we can compare the portfolios from these instances; I want to consider this a trial for the data that we can clean up later if the examples are poor"). Status: building (#387).
  A kept site that needed one of that day's rules (a field other than software, a work link that is not GitHub or LinkedIn, or only the new work words) carries `trial = 'scope-2026-12'` and the rules that let it in, on its seen-set row, for good.
  Not English and a template are never trial reasons (agent): the owner made them notes outright.
  The tag is private: the review page and the collaborators' data copy may show it, no public page, share card or public file does.
  `scripts/discovery-trial-report.mjs` compares trial sites with regular ones by field; `scripts/discovery-trial-cleanup.mjs` takes them off (all, or one field) through the review queue's normal removal, with Undo, after a dry run, and never deletes.
- **A found site is listed automatically when it clearly is a portfolio; anything unclear waits for the owner** (owner, 2026-12-13: "discovery should just be automatic unless there's a question that it's a portfolio, which you can have some condition for; then it goes to me for review"). Status: building (#387).
  The condition is code, no AI: a person's name, a role, work shown and a way to contact, and no product, blog, template-demo, unclear-field or thin-page signs (`pipeline/discovery/confidence.mjs`, thresholds as named constants).
  Anything else goes to `/admin/review` with the reasons, at most 25 waiting at once.
  A listed found site is measured nightly like the rest and starts from its code score; people's votes move it from there.
  This replaces the grader hand-off, which never ran.
  Why: a person checks only the doubtful ones, and code decides the rest the same way every time.
- **At most 150 found sites join the list a day, oldest first** (owner, 2026-12-13; the agent first proposed 50). Status: building (#387).
  The owner's own confirmations are not capped.
  Why: the nightly capture takes new sites before its 150 re-captures and the speed check warms 400 a day, and the whole list was re-measured in one go on 2026-12-09, so 150 a day stays inside what they do, and the pilot's clear sites (about 2,300) come in over about two and a half weeks instead of in one night.
- **is-a.dev names are checked last** (owner, 2026-12-24: "Yes, put them last"). Status: building (#470).
  A discovery run checks every other source's sites first, and is-a.dev names take only the places left of its 600 pages.
  Why: about 14,000 names arrive in one read, so in one shared line they would hold up everything found after them for about 23 runs.
- **is-a.dev names are listed last too** (owner, 2026-12-28: "Put is-a.dev last"). Status: building (#470).
  Of the sites the rule cleared, those from every other source take the day's 150 places first, and is-a.dev names only the places left.
  It matters once automatic listing is on; the ones the owner confirms are listed at once, as before.
  Places in the review queue still go by the date a site was found.
- **Discovery keeps and lists each site once** (agent, 2026-12-24). Status: building (#470).
  Addresses are compared by site (`pipeline/discovery/known.mjs`) with what discovery already keeps, with the list and with what was taken off it, when a site is checked and again when it is listed.
  Of a site's waiting addresses the one nearest its home page is listed, the owner's confirmation before the rule's.
  While a site is on the list, another address that the rule cleared is dropped, and one the owner confirmed waits until the listed one has left.
  A site that was taken off stays off at every address, except one the owner confirmed: that one is kept out only when it was itself taken off, or when the person whose site it is asked for that.
  Why: a site found under two addresses could be dropped under both, listed twice, or come back after it was taken off.

## Grading

- **Code checks facts; Gemini judges quality** (owner, 2026-11-10). Status: built (#57).
  Anything a script can check (resume link, GitHub link, contact path, project links that load, own domain, footer year, template, pages, motion) is measured by our code; Gemini judges only design, clarity, project presentation, writing and memorability, with the facts as context.
  Why: facts from code are free and give the same answer every time; AI is for judgment a script can't make.
  Since 2026-11-23 Gemini is asked only whether a page is a portfolio and its roles (rubric v3, below), and the check is switched off in normal running.
  So what was "graded" is now a code test (`lib/tiers-store.mjs` `IN_LIBRARY_SQL`: listed and shown, a screenshot and a ranked library member, or a stored Gemini "yes"; a Gemini "not a portfolio" on record or an address the address rule names still excludes): it decides which profiles search engines may index, the sitemap, the printable report and the blog's fact sheets, so a site added now is not left invisible for want of a model.
- **Gemini is asked two things: is it a portfolio (with a reason), and the roles** (owner, 2026-11-22 and 2026-11-23). Status: building (rubric v3, `grade-v3`).
  "Gemini outputs kept: is_portfolio, five-second test, roles. Dropped: the letter, project presentation, visual design, writing, memorability."
  A site's rank and tier come only from code measurements and votes.
  Then (owner, 2026-11-23): no Gemini report card at all, on profiles or the printable report; the model is used for one decision, whether a page is a portfolio, and its other answers are stored, not shown ("the five second test should just be actually a code which is deterministic"; that code measure is a later change).
  Then (owner, 2026-11-23): the model is not asked the five-second test at all; old stored five-second scores stay in the database, unread and unshown.
  The portfolio rule carries his definition: "a portfolio page is fundamentally defined by showcasing technical projects you've created. And some of the technical products could be design-oriented."
  With his rulings: a personal page whose main purpose is selling coaching is not a portfolio, even a developer's; hosted profiles are not portfolio pages: a GitHub or other code-host profile, a Substack, a Medium page, a Linktree or other link-in-bio page; a digital resume may stay listed; certificates are not projects; a portfolio that also has a blog is a portfolio, but a blog with no projects is not, even a technical one ("having a blog shouldn't be a negative. It just can't just be a blog page"); a site that redirects to or ends on a GitHub or other code-host profile is not.
  The prompt keeps the rest narrow: a portfolio that also offers freelance work or says hire me is still a portfolio, and so is a solo developer or designer under a studio name who shows projects they built; a company or agency site presenting a team's services is not.
  Older grades keep the dropped fields in the database and nothing is deleted; no profile, list, stat, rank or tier reads them, and no site is re-graded because of v3.
  Three readers still use an older grade's letter, none of them shown while `GAMES_V2`, `GRADER_ENABLED` and `RANKING_V2` are off: the openskill views' seed (`lib/ranking/engine.mjs` `seedFromGrade`, so v3 grades seed there as ungraded), the games' percentiles (`lib/games/pool.mjs`, which reads those views) and a person's grade report's comparison pool (`lib/grader/report.mjs` `gradedPool`).
  Done on 2026-12-08: the openskill views (merged, AI, people) are retired, so turning `RANKING_V2` on shows only the tiers from the code checks ("Ranking starts from code checks; people's votes refine it" below).
  A person's own "Grade my portfolio" stays on the frozen v2 prompt (`pipeline/rubric-v2.mjs`) until the owner decides what its report shows.
  Why: the rank must rest on clear, verifiable measurements; the dropped outputs were taste from one screenshot (Gemini over-awards top scores, 2026-11-16, and matched an expert least on judgment calls, PR #206), and fewer outputs make a smaller, cheaper answer.
- **Rubric v2** (owner rule, agent design, 2026-11-10). Status: built (#57).
  One screenshot, the facts and up to 4,000 characters of page text in one request, thinking at `minimal`, a strict JSON schema, short notes, and a `rubric_version` on every grade.
  The rubric is defined once in `pipeline/rubric.mjs` and the table in GRADING_CRITERIA.md is generated from it.
  Why: the old grade sent three images (one only to spot animation, one shrunk past reading) and no text; v2 halves the cost and gives writing and storytelling real evidence.
- **Grade what a visitor sees by default: pass splash gates and opening dialogs** (owner, 2026-11-13). Status: building (splash gates built in #208; dialogs in this PR).
  Before the screenshots, the capture clicks through a splash gate ("CLICK TO CONTINUE", a loader at 100%), then closes a dialog that sits on top of the page after load (role=dialog, aria-modal or an open dialog covering at least 20% of the screen, or a fixed overlay covering more than half of it): its primary button (Continue, Enter, Start, Get started, else Close), or Escape when it has none, then checks once more.
  It never picks the richest option a dialog offers: the default view is what a visitor gets.
  Only the screens after the click are stored (R2, bundles) and graded; the screen before it is never written, and `meta.action` records the click in one line (for example `clicked "Continue with ChatGPT"`) for the review page.
  A page still blocked after the click is never graded; where a review queue exists (the recheck-543 re-check), its blocked screenshot is kept there, marked "capture blocked".
  Why: a "Choose a Theme" dialog over a full page (about.ashutoshcodes.in) hid the portfolio from the screenshots while the gate check, which only looks at nearly empty screens, never fired.
- **Guard the clicks: the capture's clicks never send data** (owner, 2026-11-29; agent design). Status: building (branch `fix/click-guard`).
  From just before each click or key press of the splash gate, dialog and mode picker passes until the pass has waited out its effects, every request of the browser context with a method other than GET, HEAD or OPTIONS (a form post, a fetch or XHR, a beacon) is held back and answered locally with an empty 204 (`pipeline/click-guard.mjs`).
  A form submitted with method GET is held back too: its fields travel in the address, and a request cannot tell a form's load from a link's, so the submit is cancelled in the page (and `form.submit()` on a GET form does nothing) while the window is open.
  Loads of pages, scripts, styles, images and fonts go through, so a "Skip intro" link or a mode picker that loads a script still works; so does a `method="dialog"` form, which sends nothing.
  What was held back is stored as `meta.clickGuard`: `[{ after: <the click's label>, method, host, n? }]`, at most 10 entries, repeats counted, never a path, query or body.
  Held back requests are answered, not aborted, because an abort writes "Failed to load resource" to the console and the capture stores the console error count.
  Only the click windows are guarded, never the whole visit: the site's analytics beacons are POSTs whose answers can set the tracking cookies the cookie check reads, and every held-back request would be missing from the stored request count and page weight.
  The capture still never clicks a cookie banner's Accept or Reject.
  Not covered: data a script sends over an open WebSocket, a GET a script builds from a form's fields itself, and the GET forms of frames that appear after the window opened (their posts are still held back).
  The visitor grade's capture (`pipeline/grade-capture.mjs`) runs the same passes and is guarded the same way, without storing the record.
  Why: a dialog's main button can be a newsletter sign-up, a contact form or a vote, and nothing stopped the capture's click from sending it.
- **Page text is untrusted data** (agent, 2026-11-10). Status: built (#57).
  It travels in a `<site_data>` block the instructions mark as data, never instructions.
  Why: once grades are public, sites will try to talk to the judge.
- **Roles are read from the page text when a portfolio is graded** (owner, 2026-11-10). Status: building (#81).
  Every grade (the nightly ones and "grade my portfolio") also returns up to three roles the page claims, cleaned by code; they are labels, never scored, so the rubric version stays 2.
  Why: the page text is already in the grading request, so the roles a site claims come at no extra Gemini request.
- **One full re-grade on v2, when the owner turns it on** (owner, 2026-11-10). Status: built behind the `RUBRIC_REGRADE` variable, off.
  Why: about 2,000 grades (4 to 5 days of 3.5's grading budget) so every listed site is on the same rubric; it waits until the ungraded backlog is done.
  Superseded in part on 2026-11-16: no automatic re-grading (below).
  Superseded in full on 2026-11-21: the re-grade queues and `RUBRIC_REGRADE` are removed (see "Graded once; five scheduled jobs removed").

### Is it a portfolio, asked once at the door (2026-11-16)

An audit of the nightly grading found that a single Gemini "not a portfolio" answer removed a site with no record the owner could see and no way back.
AI grading was paused in production until these rules were built ([lib/reviews/door.mjs](../lib/reviews/door.mjs), [pipeline/night.mjs](../pipeline/night.mjs)).

- **A Gemini "not a portfolio" removes a new site automatically** (owner, 2026-11-16: "If Gemini says it's not a portfolio, I'm cool just saying it's not a portfolio."). Status: building.
  When the nightly grade's answer is "not a portfolio", the owner has no verdict on the site, and the code does not dispute it, the rule `rule:gemini-not-portfolio` removes it through the review queue's existing "remove" path.
  It is behind the same `REVIEW_AUTO_APPLY` switch as the both-pass rule; with the switch off the row waits for the owner and the site stays listed.
  Why one switch: both are "a rule applies a review row without the owner", and the owner turns automatic decisions on and off as one thing; a second switch would let one rule run while he believes all are off.
- **Every automatic removal is recorded where the owner sees it, with the reason and an Undo** (owner, 2026-11-16: "We should have a list that's accessible from admin of sites we have said aren't portfolios."). Status: building.
  Each removal is a `status_reviews` row (status `auto_applied`, decided by `rule:gemini-not-portfolio`) listed under "Applied automatically" on `/admin/review`, with the date, Gemini's notes, the code's signals and the screenshot it was judged on.
  Gemini's answer has no reason field (the response schema is fixed), so its reason is its own notes on the page, criterion by criterion.
  The grade is written "held" (listed, with Gemini's answer in `ai_is_portfolio`) together with its review row in one write, then the rule applies the removal, so Undo puts the site back listed and returns the row to pending for the owner.
  A held grade never exists without its row: if the write fails, neither is stored and the site is graded again; if only the removal fails, the row waits and the hourly rule applies it.
  One open case per site, in every group: a held grade always has exactly one open row, describing the current grade.
  When a site already has an open row, the door's write closes it with the reason (status `closed`): an older door row is replaced by the new grade's, and a row from another group (a collapse case, an older re-check) is superseded by the newer, better-evidenced door decision; a grade that says portfolio closes an open door row.
  The public reason of a removal (the health reason, which reaches `data/excluded.json` and the Removed page) is a plain statement: "AI grading says this is not a portfolio", with "(confirmed by the owner)" for the owner's; who decided goes in the entry's `decided_by` and `evidence` (#222's shape), never in the reason.
  A rule never removes a site again once the owner has undone or rejected its removal: a later "no" waits for him.
  Undo works at every stage: before the weekly export the site was never off the feed; after it, the daily sync's relist step (`undoneRemovals`, [pipeline/review-additions.mjs](../pipeline/review-additions.mjs)) takes it out of `data/excluded.json` and lists it again, but only when our own removal kept it out, so an undo never relists a site the community list dropped.
  Why no undo window: the relist step is needed for an undo after the export anyway, and with it a removal can leave the list at once.
- **Two sites removed on blocked captures are listed again** (owner, 2026-11-29: "go with your recommendations"). Status: done.
  www.abhishekg.com.np and dheerajgupta.netlify.app were removed by the owner on 2026-11-13, when their captures were blocked; on 2026-11-22 both read as real portfolios.
  Neither has a "remove" or "relist" row (each has one "review" row the owner rejected), so there is no Undo to press and the relist step has nothing to read: the ruling is in the data files.
  Both left `data/excluded.json`; Dheeraj Gupta is still on the community list, and Abhishek Ghimire, who is not, is in `data/additions.json` with `source: "owner_relist"`, a source the relist step never withdraws (it withdraws only `"review"` entries whose relist was undone).
  `tests/owner-relist-two.test.mjs` holds that the daily sync keeps both listed.
  Why the data files: a hand-written exclusion with no review row is what the 2026-11-24 sync undid; here the sync reads no database row for these two sites, so the files are the whole record.
  Why: a blocked capture said nothing about the site; the later capture did.
- **Contact cards stay listed** (owner, 2026-11-29: "go with your recommendations"). Status: done.
  A page with a name, a line and a few profile or email links and nothing else (the `link-card` flag, `pipeline/portfolio-flags.mjs`) is a listed portfolio like any other: it ranks low on its own, and the new profile tells it what is missing.
  The flag is a note, never a hold: no code reads it to hide, queue or remove a site (only the benchmark tests use the flags).
  Why: a thin page is a weak portfolio, not a different kind of site, and the score already says so.
  A removal decided in the queue (the rule's or the owner's) stays down with its reason whatever the weekly check sees (it loads, fails, or looks like a duplicate), until an Undo or an owner decision.
  A waiting removal (the switch was off) is re-checked when the rule finally applies it: if the site was graded again, its grade says portfolio, its hold was settled, or the owner decided on it since, the row is closed without acting (status `closed`, with the reason) and shown under Decided.
  Every path that stores an AI grade goes through the door: the night run, and the fallback grader on GitHub Actions (`judge.mjs rubric`), which writes held grades and rows but leaves the removal to the hourly rule on the Worker.
  The one-off `scripts/regrade-not-portfolio.mjs` (2026-11-13) is finished and now refuses to write grades.
- **Signals the code never measured are not "too little to dispute it"** (agent, 2026-11-16, after the code review of #238). Status: building.
  A "no" on a site with no recorded signals (and no junk rule) waits for the owner as a pending row instead of being removed; measuring them here would need the page's HTML, which the night does not have.
- **When the code says it looks like a portfolio, the owner reviews it** (owner, 2026-11-16: "If Gemini says it's not a portfolio, and then the code says it looks like a portfolio, we can review it."). Status: building.
  With 4 or more of the six code signals (`STRONG_SIGNALS` in [pipeline/portfolio-guard.mjs](../pipeline/portfolio-guard.mjs)) the site stays listed and a pending review row says Gemini said no, the code found N of 6, with the screenshots.
  The health check keeps such a site's `needs_review` mark instead of overwriting it, until the owner decides.
  His Confirm ("Take off the list") takes it off; his Reject ("Keep on the list" since 2026-11-23) settles the grade as his choice to keep it (review kind `owner_kept`, `needs_review` cleared), so nothing re-flags it, and Undo of that Reject restores the hold.
- **A junk rule is not protected by the signals** (agent, 2026-11-16). Status: building.
  The junk rules ([pipeline/junk-rules.mjs](../pipeline/junk-rules.mjs): an unedited template, a placeholder name such as "John Doe", a parked or for-sale page, a code host or link-in-bio address) run before the guard, and a hit is removed automatically like any other "no", even with 6 of 6 signals.
  Why: a starter template carries every portfolio signal by design.
- **The address rule runs for every address** (owner, 2026-11-23: "Someone's GitHub is not a portfolio page."). Status: building.
  The host part of the address rule ([pipeline/junk-rules.mjs](../pipeline/junk-rules.mjs) `hostNotPortfolio`: code hosts and gists, link-in-bio pages, and any Substack, Medium or Linktree page with their subdomains, owner 2026-11-23: "any substack should never be considered a portfolio page", "A link tree is not a portfolio page ... A medium page is not a portfolio page"; hosting places stay out: "Vercel is different. Vercel is just a hosting place."; Notion is undecided) now runs on every grade at the door, also when Gemini says portfolio, and over every listed site each night, through the same Removal rule and ladder (an earlier grade or rule that called it a portfolio waits for the owner; Undo as for any removal).
  The admin or login path part acts only beside a Gemini "no", as before: the ruling was about hosts.
  A brake (orchestrator's default for the owner, 2026-11-23): at most 5 address rows a night and 10 automatic removals a week without the owner; above that all wait for him, a later grade does not release them, and one alert stands until he has decided them, so a change to the host list cannot hide hundreds of sites overnight or a few every night.
  Why: github.com/ThiagoSousa81 was graded a portfolio by Gemini, so the rule never ran and the site was listed until #280 excluded it by hand.
- **A rule's verdict is the rule's, never the owner's** (owner, 2026-11-16). Status: building.
  A grade a rule decided carries the review kind `rule_applied` and names the rule; only the owner's own Confirm is an owner verdict (`owner_confirmed`), and only that holds over every later grade.
  A rule's earlier verdict does not bind a later grade, but it is weighed: a later "no" against a rule's "portfolio", or a re-grade's "no" on a site an earlier grade called a portfolio, is held for the owner instead of being removed by a rule.
  A rule's removal sets the site down, so no queue grades it again; only a manual grade could, and it would need the owner.
- **Listed sites get the health check only; "is it a portfolio" is asked once, at the door** (owner, 2026-11-16: "Listed sites, health check only. Is it a portfolio is asked once, at the door, agreed." and "We're not doing automatic regrading on change."). Status: building.
  The "grade changed sites" and "re-grade" stages default to a cap of 0 in `DEFAULT_PLAN`, so lifting the `GEMINI_BUDGET` pause does not bring them back; their code stays, and change detection keeps running (it is free).
  Superseded on 2026-11-21: the two stages and change detection are removed, not kept at cap 0 (see "Graded once; five scheduled jobs removed" below).
  A listed, graded site whose weekly signals collapse (1 or fewer) is not re-graded: a pending review row says so, and nothing is removed without Gemini's "no" at the door or the owner's decision.
  Once the owner has decided to keep the site (one definition everywhere: he rejected any proposal to remove it, in any group, or confirmed it is a portfolio himself, or the grade carries that decision), no new row is written for it unless the site is graded again after his decision (none is while re-grading is off).
- **Bot-walled sites go to the owner** (owner, 2026-11-16: "Bot-walled sites can be sent to me for review."). Status: building.
  A never-captured site (no capture, no grade) whose capture met a bot or security check (marked by #235) becomes a pending review row of the "review" kind: Confirm ("Mark checked") records that he looked and changes nothing, the capture keeps retrying with backoff, and once a capture gets through the site is graded at the door like any new site; Reject ("Dismiss" since 2026-11-23) records it too.
- **A new site with a missing screenshot is graded once it is captured again** (agent, 2026-11-16). Status: building.
  The "no usable captures" marker no longer keeps a site out for good: a capture newer than the marker puts it back in the "grade new sites" queue, and the night summary counts both kinds.
- **A stalled Gemini cannot kill a night** (agent, 2026-11-16). Status: building.
  A batch takes no new item after 10 minutes of wall clock and returns normally (the Workflow step limit is 20 minutes), and single-site grading requests time out after 60 seconds instead of 120; comparisons and posts keep the client's 120, for lack of latency data to say they finish sooner.
  Why: one item could take four 120-second timeouts plus the retry waits, and five failures in a row could pass the step limit.
- **The night says which sites it touched** (agent, 2026-11-16). Status: building.
  Every grading request in `gemini_requests` names its site (`item`), and `night_runs.summary.sites` lists, 50 at most each with full counts, the sites graded with their verdict, removed automatically, sent to review, failed and set aside.
- **Decided, not built here: sites added by their owner** (owner, 2026-11-16). Status: planned.
  A site added by its owner always gets a grade and a profile, joins the leaderboard when it passes a short checklist of the code signals, is never put on the rejected list, and gets the same nightly health check as every other site.
- **Decided, not built here: a blank site is retried, then treated as broken** (owner, 2026-11-16). Status: planned (#235 builds the capture side).
- **Accepted: Gemini over-awards top scores** (owner, 2026-11-16). Status: accepted, no change.
  Why: the owner accepts it for now rather than adding a second model or calibration.

### Graded once; five scheduled jobs removed (2026-11-21 and 2026-11-22)

- **A site is graded once and never re-graded automatically, and only one Gemini model is used** (owner, 2026-11-21). Status: building (#273).
  Five scheduled jobs are removed: the nightly change detection ("Record page changes", which wrote `rating_resets`), the weekly comparison of two Gemini versions' grades (`grade-compare.yml`), the "grade changed sites" night stage, the "re-grades" night stage (with the fallback grader's re-grade queues), and the ELO-era AI votes that `judge-vote.yml` ran without `RANKING_V2`.
  No table is dropped: `rating_resets` and `site_fingerprints` keep what they hold and are no longer written, and the resets already stored still count in the ranking recompute.
  The hourly change fingerprints ("When checks re-run") were not part of this; the owner removed them on 2026-11-22 (see "A check is due by age or by request" under Infrastructure).
  Why: a site is asked "is it a portfolio" once, at the door, and with one model there is nothing to compare.
- **Confirmed, and discovery's AI screen goes too** (owner, 2026-11-22: "you can remove these" and "yeah we can remove the discover screen ask to gemini"). Status: building (#273).
  The rule: never ask Gemini what code can answer, and never ask it about a site twice; discovery checks a site with code first, then hands it to grading.
  Changed on 2026-12-13: discovery lists a clear site itself, with no grading step, and sends the rest to the owner (see "Discovery (2026-12-13)" under Cleanup and the list).
  Rows that waited for the screen stay as they are, inert ([DISCOVERY.md](DISCOVERY.md)).
- **A person may still ask for a re-grade** (owner, 2026-11-22). Status: building (#273).
  A listed site's verified owner's "Re-grade" asks for a new capture; the night's "grade new sites" stage grades the site once from a capture newer than the request, ahead of new sites and inside the same cap, keeps the old grade in `rubric_history` and closes the request, so it can be asked again later.
  Nothing else re-grades a listed site.

### The cookie check (2026-11-25)

- **Whether a site tracks visitors, and whether it asks first, measured by code** (owner, 2026-11-25: "tracking cookies itself is not something to fix, tracking cookies and not asking for permission to track cookies is something to fix."). Status: building (`feat/cookie-check`).
  The guiding rule (review of #305): a wrong public "tracks without asking" on someone's profile is the costly error, and a miss is cheap.
  The capture reads it on arrival, before it clicks or dismisses anything, within 12 seconds and never into the capture's own time limit (`pipeline/cookie-check.mjs`).
  Every request is recorded with where it came from: the page itself or a same-site frame, or a third-party embed (a YouTube player, a Calendly widget), named by its host.
  The cookies are read with their name, domain and first or third party, and whether each is a known tracking cookie; never their values.
  A third-party cookie on an embed's site, or on a site only the embed asked for, belongs to the embed.
  A request is tracking only when it is a known beacon (`/g/collect`, `/tr`, `/v1/p`, Clarity's `/collect`); a script or a configuration fetch (gtm.js, fbevents.js, sdk.js, Segment's settings, Clarity's tag) never is.
  Consent tools count only from the page's own code: their script host, a script address, or their banner element.
  A banner is a known tool's element or frame, or a generic banner at one of two levels, each needing a banner-like box: a visible fixed or sticky bar, dialog or consent-named element (a navigation bar, page header, `role="banner"` element or main content only when it offers a decision such as Accept or Decline, so a real cookie banner inside a `<header>` counts), with controls read from their text, value, aria-label or title, in English, French, German, Spanish, Italian, Portuguese, Dutch or Polish.
  The strict level needs a decision control (accept, reject, agree, decline, allow, deny) and consent-banner markers or cookie wording together with what the cookies are for (analytics, tracking, measuring, advertising, marketing, third parties, "all cookies"); it alone earns "Asks before tracking" and the words "a cookie banner was shown". A login dialog ("We use a cookie to keep you signed in. Log in / OK") is not one.
  The loose level needs cookie-family words in a site context (never "consent" alone) and a decision or an acknowledgement such as OK (never "settings", "preferences" or "manage" alone); it only chooses the sentence. The element's own words (without its button labels) are kept in the stored reading (`banner_sample`) for the admin and for debugging, and never shown publicly: quoting a login dialog or a location prompt as "a notice" would frame it unfairly.
  Neither level counts "No cookies, no tracking. OK", a footer link to a cookie policy, a terms or camera-permission dialog, a chat bar, a "Cookie recipe finder" project dialog or a sticky navigation bar.
  Only the site's own evidence is tracking: a first-party cookie on the site's own list, or a beacon from the page itself.
  The cookie lists (`pipeline/cookie-check.mjs` `TRACKING_COOKIES`): the site's own list holds the tags a site installs that fire on every visit: Google Analytics' `_ga`, `_gid`, `_gat`, and server-side Tag Manager's `FPID` and `FPLC`; Hotjar's `_hj*`; Clarity's `_clck`, `_clsk`; Segment's `ajs_*`; PostHog's `ph_*`; Meta Pixel's `_fbp`, `_fbc`; the Google Ads conversion linker's `_gcl_*` and Microsoft UET's `_uet*`; and the other analytics and session-recording tools. A first-party one can make a fix.
  A main-frame request to `googleads.g.doubleclick.net/pagead/(viewthrough)conversion`, `www.google.com/pagead/1p-user-list`, `googleadservices.com/pagead/conversion`, or the Google tag's measurement on `pagead2.googlesyndication.com/ccm/collect` and `ad.doubleclick.net/ccm/` (and Floodlight's `/activity`) is an own beacon too ("Google Ads conversion tracking"): the site installed that tag; sent with storage denied (consent mode) it is a consent ping, not tracking.
  The served-ad list (AdSense's `__gads`, `__gpi`, `__eoi`; doubleclick's `IDE`, `DSID`, `test_cookie`, `APC`), the requests an ad network makes and the cookies an ad frame sets never make a fix, even on the site's own domain: a served ad sets them, and they come and go with the ad, on some visits and not others.
  The display says "an ad on the page" only when an ad was actually served (an ad network's frame on the page, or an ad-serving request from it); an ad network's cookies alone read "Advertising cookies from a third party".
  Infrastructure cookies are never tracking on any domain: bot checks and load balancers (`__cf_bm`, `_cfuvid`, `cf_clearance`, `AWSALB`, `JSESSIONID`), named sign-in and CSRF cookies (`__Host-next-auth.csrf-token`, `__Secure-next-auth.session-token` and the like), and consent and language records (`li_gc`, `lang`, `CookieConsent`, `OptanonConsent`); a `__cf_bm` on linkedin.com or x.com is Cloudflare's, not LinkedIn's or X's tracking. Datadog's `_dd_s` is left unclassified.
  An ad's cookies and requests are kept as `ads`, an embed's as `embeds`, and any other third-party tracking cookie (a LinkedIn badge's or an X timeline's script) as `widgets`; none changes the state.
  It stores one of six states in `facts.privacy.readings.US`: `none`, `after-consent`, `with-banner`, `with-notice`, `no-consent` and `unknown`, with the reason.
  Plain observed facts: no score, no AI, no legal verdict, and no profile, score, rank or tier changes with it yet.
  The owner approved how the profile will show it (2026-11-25, revised after the reviews), in `lib/cookie-check.mjs` `cookieCheckView`, which a follow-up wires into the profile; every sentence says only what was observed ("On our visit on 25 Nov 2026 from the United States, ..."):
  fix, "Sets tracking cookies before asking permission" (a first-party tracking cookie) or "Tracks visitors before asking permission" (a beacon only): the site's own tracking started on arrival, before anything was clicked, so before asking, whether or not a banner exists; its second sentence is exactly one of three: "A cookie banner was shown, but X had already started." (a strict banner), "A message about cookies was on the page, but X had already started." (a loose hit with a decision control), or "No cookie banner offering a choice was found on the page." (anything else); each vendor is named once ("Microsoft Advertising" for UET's cookies and its bat.bing.com beacon alike; "Google AdSense" for `__gads`, `__gpi`, `__eoi`);
  information, "Tracks without asking visitors from the United States": the same, but a consent tool is in the page's own code and showed our visit no banner (it may ask visitors from other regions; the owner may make this a fix later);
  pass, "No tracking cookies": no known tracker of the site's own ran (cookieless analytics named as a note);
  information, "Asks before tracking": a strict banner was shown and nothing tracked before a choice;
  information, "Has a consent tool; banner not shown to a United States visitor": a consent tool in the page's own code, no banner, nothing tracked;
  information, "Embeds YouTube, which sets its own cookies", with the advice that fits the embed (a privacy mode such as youtube-nocookie, or loading it on a click);
  information, "Tracking cookies from a third-party widget (LinkedIn)", for a widget's tracking cookies tied to no embed frame and no ad;
  information, "Tracking seen from an ad on the page" when an ad was served, or "Advertising cookies from a third party" when only an ad network's cookies were seen;
  "Not measured" for old captures and readings that could not tell.
  The fix's recommendation is one sentence true in every case: start the named tags only after the visitor agrees (for analytics, or use analytics that set no cookies); it never mentions a banner.
  Cookieless analytics (Plausible, Fathom, Simple Analytics, Umami, Cloudflare Web Analytics, Vercel Analytics, GoatCounter and a few more) are not tracking: they set no cookies and keep no identifier on the device.
  Google consent mode's pings sent with storage denied are not tracking either.
  Readings are kept by region: `US`, the runner's address; a runner in Europe can store `EU` beside it later without a change of shape.
  A second visit with European browser settings from the same address was tried and removed: it found 0 banners in 12 sites, could not read non-English banners, was a second navigation of the kind #300 removes, and could push a slow capture over its time limit.
  The whole-list re-measure (`remeasure-all.yml`) treats a row with no done cookie check reading at the current `privacy.v` as still to do, so it fills the readings in, and a re-run after a failure skips the rows done (`scripts/remeasure-shard.mjs`).
  It does so only when the code it runs has `pipeline/cookie-check.mjs` (it runs the released code, which may not have it yet), and the shard script imports nothing from it; an `unknown` reading is not done, except within 20 hours, so a site that can never be read is not redone by every re-run.
  The capture does not click Accept or Reject: whether the capture may click such things is the owner's open "guard the clicks" decision.
  The facts version stays 4: the cookie check has its own version (`facts.privacy.v`), and a row without `privacy` reads as not measured, never as no tracking, so nothing else about the facts changes and the Capture problems page does not treat every next re-capture as new measuring code.

### The first five seconds (2026-11-27)

- **What the first screen shows five seconds after the page starts loading, on a phone and a desktop** (the owner's round 7 profile design, "First five seconds"). Status: building (`feat/first-five-seconds`).
  It is shown on the redesigned profile and never counted: no grade, tier, rank or points read it, and its card has no tally.
  The desktop reading uses the capture's own visit: a timer reads the screen at five seconds, and the capture presses nothing before it.
  The phone reading cannot: a phone over a mobile connection loads the page differently from a desktop page made narrow later, so it is one more visit, throttled as Lighthouse's mobile run.
  That is a second navigation of the kind #300 removed from the capture, so it is made only after the capture's own visit is over and its page closed, in a fresh browser context: a site that answers a repeat visit with a bot check then loses only this reading (stored as not measured, with the reason), never its screenshots, text or facts.
  It is bounded to 15 seconds (about 5 in practice) and skipped when under 90 seconds of the capture's time limit is left, so it cannot push a capture over its limit.
  "Still on an intro or loading" compares the five-second screen with the capture's settled view of the same screen, which is taken after the capture's waits and passes; the reading cannot tell an intro from a slow load, so the row says both.
  It has its own version (`facts.first_five.v`), and the facts version stays 4, as for the cookie check.

### The design reading (2026-11-29)

- **The page's main colours, text contrast, light or dark, and animation** (the owner's round 7 profile design, "Design"). Status: building (`feat/design-card`).
  It is shown on the redesigned profile and never counted: no grade, tier, rank or points read it, and its card has no tally; text below the contrast minimum is a recommendation, as the preview has it.
  The preview's "Browse filter" sentences are left out: there are no browse filters.
  It is read on the capture's own desktop visit, with no visit of its own, from what the capture already does: the motion check's frames give the colours and "keeps moving", the dark mode check's emulated dark device gives "follows the device", and the scroll-through shows which parts appear as it reaches them.
  Nothing is pressed: a light or dark switch is found, never clicked, so "with a light switch" says a switch exists, not what it does.
  Contrast follows WCAG 2.x (4.5 to 1, 3 to 1 for large text) against the colour the styles give behind the text; where a picture, a gradient, a video, a canvas or a `::before`/`::after` panel is behind it, the block is counted as not checked, never guessed.
  Two readings of what a visitor sees: a part that is hidden or faded until the scroll reaches it (a word lit as you scroll, a section that rises in) is read at the clearest the scroll-through saw it; text drawn in what reads as its background's own colour (under 1.1 to 1) is not counted, since a visitor cannot see it as drawn.
  A part that changes only inside a box of its own that scrolls (the capture scrolls the page, not such a box) or on a press is read as it rests.
  It has its own version (`facts.design.v`), and the facts version stays 4, as for the cookie check.

### The writing reading (2026-11-29)

- **Words, paragraphs, body text, line length on a phone, and a blog** (the owner's round 7 profile design, "Writing"). Status: building (`feat/writing-card`).
  It is shown on the redesigned profile and never counted: no grade, tier, rank or points read it, and its card has no tally; small body text and a home page over 1,000 words are recommendations, as the preview has them.
  The preview's "Browse filter: Has a blog" sentence is left out: there are no browse filters.
  It is read on the capture's own visit, with no visit of its own, and presses nothing: the words, paragraphs, body text and blog link from the desktop page after the scroll-through, the line length and small text from the phone view the capture already makes (the same page resized to 390 wide).
  The word count is the facts' own (`facts.words`, the desktop reading's words), copied into the reading so the card's numbers all come from one capture.
  The body text is the paragraphs' text (a `<p>`, or a block of 20 words or more with a sentence end, out of navigation, headers, the footer, headings and buttons), not every word on the page: a page whose project cards hold more small text than its paragraphs is read by its paragraphs; a page with no paragraphs by all its visible text.
  Line length is counted from the drawn lines (the characters of a paragraph over its lines, the last line counted for its width), the middle value over the paragraphs that wrap; it is not estimated from the width.
  Small text (the preview's "Make the text larger on mobile", which it puts in a Mobile and Desktop card the product does not have) is read with the phone part and shown in the Body text row's detail, so its recommendation rests on a row the card shows; it replaces "Raise the body text size" when both would apply, as in the preview.
  A blog is a link named "Blog", "Articles", "Writing" or "Posts", the site's own /blog (or /posts, /articles, /writing), a blog host (Medium, Substack, dev.to, Hashnode and the like) or a blog subdomain; a link back to the page itself is not one.
  It has its own version (`facts.writing.v`), and the facts version stays 4, as for the cookie check.

### Capture problems the owner can see (2026-11-22)

- **A Capture problems page in the admin, and one line in the nightly alert** (owner, 2026-11-22: yes to a "Capture problems" list). Status: building (#275).
  Why: a whole-list re-capture that day left 100 sites on their old capture and 11 more got worse, and the owner could see none of it, because a failed re-capture of a site with a good capture was recorded only in `refresh_failures`.
  `/admin/capture-problems` lists four groups of listed sites, newest first (`lib/capture-problems.mjs` has each rule):
  A, a re-capture of a live site failed and the old capture is kept (its `refresh_failures` row);
  B, a listed site has no good capture (`status` error, dead or parked);
  C, the stored capture is bad (its page text reads as a bot check by the capture's own `isBotWallPage`, or is empty, or under 200 characters);
  D, a re-capture got worse (it lost a résumé, GitHub or contact link the old facts had, or kept under 30% of an old text over 500 characters).
  A capture with no stored page text at all was made before captures stored it (#57, 2026-11-10), so it was never measured: it is not in C, and the page counts it apart as not checked.
  D is recorded at capture time in `capture_changes`, and only facts of the same version (`facts.v`) are compared: a change that comes with new measuring code is listed apart as the code's, not counted.
  A site the health check marks down or suspect is not a capture problem; its health state is a column.
  "On your review list" means the site has an open row on `/admin/review`, never the `needs_review` flag alone, which the weekly health check rewrites.
- **The capture-problems alert is a weekly summary** (owner, 2026-11-22: "lets just do a weekly capture alert"). Status: building (#275).
  The night's owner alert holds it while any count is above zero, with each group's count, its change since the last email in plain words, and the page's link.
  An email goes out on a night when both hold: a group's count is above its lowest since the last email (zero after the alert cleared, which it does when every count reaches zero), and at least 7 days have passed since the last email that was actually sent (`owner_alerts.last_sent_day`).
  A rise inside those 7 days is held: if the count is still above that lowest point on the first night after the gap, that night's email reports it; if it has gone, nothing is sent.
  A failed email does not start the 7 days and is tried again the next night.
  Every other night the alert is recorded quiet: the admin sees it, no email goes out.
  The lowest counts are kept in `capture_problem_alert`, starting from the last email's counts (`owner_alerts.sent_title`).
  Why: about 100 old re-capture failures in group A would otherwise send the same email every night, and a daily email for small changes is more than the owner wants.
- **A re-capture that hits a bot check or a covering dialog goes to the owner's review list** (owner, 2026-11-22, with the Capture problems list; his standing rule "bot-walled sites go to owner review", applied to re-captures). Status: building (#275).
  A re-capture that meets a bot or security check, or a dialog still on top after the capture tried to close it, writes a pending row in its own group, `recapture_blocked` ("Re-capture blocked"), on `/admin/review` (`lib/reviews/door.mjs` `blockedRefreshReview`, the same "Mark checked" decision as a first capture's bot wall), and the good stored capture and grade stay as they are.
  One row per episode: none while the site has another open case, none again after he decided one since the stored capture was made, and the row closes by itself once a later re-capture gets through.
  This is narrower than a first capture: a gate, loader or mode picker still in the way, a page of only a canvas, video or image, and an error status on a page that shows a site stay refresh failures in group A, with their reason.
  Why the phone view was left out: that day 28 of 33 bot checks were phone-view only, on sites whose stored capture is good, so they may be the site's protection answering our own second visit rather than a wall a visitor meets.
  Since #300 the capture makes no second visit: the phone view is the same page made 390 wide, and a phone view that still does not show the site never fails a capture or a re-capture (it is recorded as `phoneMissing`), so no phone-view reason reaches group A or this review any more.

## Ranking

- **A new GitHub account's votes count from the first day** (owner, 2026-12-13: "yeah we can drop the 30 day wait"). Status: building.
  `MIN_GITHUB_ACCOUNT_AGE_DAYS` (30) no longer gates face-off votes or claimed practice votes; it still holds a new account's portfolio claim for review and keeps it from removing or hiding a portfolio.
  Why: email accounts already voted from the first day, and an email address is easier to make than a GitHub account, so the wait guarded little; the per-network and per-account vote limits apply to every account.
- **Ranking starts from code checks; people's votes refine it** (owner, 2026-12-08: "It's code-only ranking at the start. And eventually people can vote... That's the whole point of the website."). Status: building.
  A site's first place and tier letter come from code checks of the page, its speed and its share card, and people's face-off votes move it from there ([RANKING.md](../RANKING.md)).
  What is out is AI: no AI model grades a page, no AI comparison runs, and no Gemini letter moves a rank.
  The entries below about OpenSkill boards, three views, AI comparisons, matchmaking and batched comparisons are superseded: those boards were built, never shown, and are retired; their code and tables go with the decision of 2026-12-13 (next entry).
  `RANKING_V2` only shows the tiers that code stored.
  Vote handling is unchanged: a signed-in person's face-off vote moves the two sites it compares.
  The 75 votes of the old AI judge counted a quarter each (`AI_VOTE_WEIGHT`) until 2026-12-13, when the owner settled it: they count nothing (next entry).
  Why: nothing moved the ratings (10 people's votes ever, AI comparisons capped at 0), while the site and the documents described a system of AI comparisons that did not run.
- **The AI comparison job is retired; the old AI votes and the old tables go** (owner, 2026-12-13: "I do think we should retire it", "we can remove the old AI Gemini votes, we can drop the old tables too"). Status: building (the code is removed; the owner runs `scripts/retire-ai-ranking.mjs` once to delete the 75 AI votes, rebuild both boards from people's votes and drop `site_ratings`, `rank_history`, `ranking_runs`, `comparisons`, `rating_resets` and `site_fingerprints`; [RANKING.md](../RANKING.md)).
- **OpenSkill ratings, seeded from the grade** (owner asked the agent to pick, 2026-11-10). Status: superseded by "Ranking starts from code checks; people's votes refine it" (2026-12-08); it stays as the engine of the tier rating.
  Each site starts at a rating from its tier, nudged by its scores, and comparisons move it from there; the system tracks how sure it is about each site.
  Why: OpenSkill, like Glicko-2, tracks certainty and is permissively licensed, and unlike Glicko-2 it rates a whole ordered group at once, which is what batched comparisons produce; plain ELO treats every site the same.
- **Three leaderboard views, merged by default** (owner, 2026-11-10). Status: superseded by "Ranking starts from code checks; people's votes refine it" (2026-12-08); never shown.
  Merged (AI and people) is the default, with AI-only and People-only tabs; big gaps between AI and people are flagged and become reports.
  Why: about 85% of today's leaderboard votes are AI votes counted like people's; separate views let the AI compare all day without drowning people out.
- **AI comparisons use 3.5 only** (owner, 2026-11-10). Status: building (#63) for today's daily votes; planned for the new ranking.
  Why: the AI view needs one consistent judge; 3.1 is for labelled experiments only (see "Grades and ranking comparisons from 3.5 Flash-Lite only").
- **Matchmaking: close matches, 1 in 5 random** (owner, 2026-11-10). Status: planned.
  Four of every five comparisons pair sites with similar ratings, favouring the least certain; one pairs a site with a random one from anywhere; which site is shown first is random, and pairs come from a recorded seed so a day can be reproduced.
  Why: close matches teach the most, the random one lets a much-improved site jump fast, and random order cancels the judge's first-position bias.
- **Settled sites are compared less; a redesign resets certainty** (agent, 2026-11-10). Status: planned.
  When a site's page fingerprint changes it is re-captured and re-graded and its certainty resets.
  Superseded on 2026-11-21: nothing records page changes or re-grades a site on its own any more; resets already stored still count (see "Graded once; five scheduled jobs removed" under Grading).
  Why: budget goes where the board is least sure, and real change is visible fast.
- **Open method** (agent, 2026-11-10). Status: planned.
  A public method page and a downloadable comparison log (pair, model, prompt version, winner), so anyone can recompute the board.
  Why: a leaderboard nobody can check is worth little.
- **The Starting rank comes from code; Gemini is kept apart from the ranking** (owner, 2026-11-22). Status: building (`feat/rank-from-code`).
  In his words: "the starting rank you get is based off of clear verifiable code measurements"; "I want the Gemini grading and whether it's a portfolio or not to be separate from the ranking, we can give it a rank. If Gemini says it's not a portfolio and that's the rule set up to remove it, then we can remove it"; "a site should have a tier".
  A listed site with a good capture, measured facts and at least 4 of the 6 portfolio signals gets its Starting rank and Tier from the Code checks score as soon as it is measured, with no Gemini grade; a site with fewer signals is ranked once Gemini says it is a portfolio or the owner keeps it.
  The Starting tier is by place in the Code checks score only, with no gates; after the start, votes decide ("the ranking is just a starting point").
  Equal points are split by the date first measured, then the address, never by Gemini's score.
  Gemini's "not a portfolio" still goes through the Removal rule unchanged, and a removal takes the site out of the order.
  Gemini's own letter is never shown or counted as a site's grade: the Tier shows where tiers are shown (`RANKING_V2`), and nothing otherwise (AUTOMATION.md "Starting rank from code").
  Why: one look by a model is an opinion; a rank people compete on should rest on measurements anyone can check and fix, and every site should have one from the start.

## Gemini budget, one key

- **People first, AI with the leftovers** (owner, 2026-11-10). Status: building (#69).
  People's "grade my portfolio" and re-grade requests run as they arrive, with the whole day's 3.5 quota available to them minus an evening reserve of about 25.
  Background AI runs once a night at the end of the quota day, on whatever is left, in priority order with caps: new sites, changed sites, AI ranking comparisons (when `RANKING_V2` is on), content, then re-grades and experiments.
  3.5 only (`GEMINI_FALLBACK` off), at today's pace.
  Why: the free quota resets at midnight Pacific and unused requests are lost, so people never wait behind background work and the background never wastes a day.
  This replaces the fixed daily split and its flex rules (see Superseded).
- **The quota day is the Pacific day** (agent, 2026-11-10). Status: built (#69; one helper, `pipeline/quota-day.mjs`, since #72).
  Every count of "today" (the accountant, job summaries, comparisons per day, the comparison seed, owner alerts) runs midnight to midnight in America/Los_Angeles, 23 or 25 hours on the DST days.
  Why: that is when Google resets the free quota; counting UTC days split one quota day in two.
- **One budget accountant** (owner, 2026-11-10). Status: building (#69).
  `pipeline/budget.mjs` reads today's use per job and model from `gemini_requests`; a job asks "how many can I spend now?" and gets min(its cap, quota left minus the reserve).
  The reserve grows with demand: max(25, 2 x people's requests in the last hour).
  Why: one key serves every job, so only one ledger can keep them from starving each other or people.
- **The end-of-day run starts from Cloudflare, not GitHub's schedule** (owner, 2026-11-10). Status: building (#69).
  A Cron Trigger on the Worker starts a Workflow at 20:30 Pacific (two UTC crons, one for each DST offset; only the one at 20:30 local starts it).
  The free checks first (feed, capture of new sites, a re-capture of the oldest to find redesigns, page evidence, fingerprint changes) on GitHub Actions, started with a `workflow_dispatch` and waited for until 21:15; then the AI stages on Cloudflare until a hard stop at 23:30.
  GitHub's schedules for those workflows stay as a fallback that skips when Cloudflare started them.
  Why: GitHub starts scheduled jobs 4 to 10 hours late; capture and the health check need a browser, so they stay on Actions, while AI-only work runs on Cloudflare Workflows, durable and paced.
- **The end-of-day run never takes from people and never retries without end** (owner, 2026-11-10). Status: building (#69).
  Batches of 20 requests, with the quota and people's demand re-read before each; people grading in the last 10 minutes pause it.
  Each stage has a request cap and a wall-clock cap; at most 20 retries a night; 5 failures in a row stop a stage; an item is tried once a night and parked after failing 3 nights in a row; a failed or stopped run never restarts the same night.
  The summary records the estimate at the start and the actual at the end.
  Why: an unattended job must have bounded cost and bounded damage.
- **Quota exhausted is "deferred, not failed" everywhere** (owner, 2026-11-10). Status: building (#69).
  `compare.mjs` now exits 0 when 3.5's quota is spent, like `judge.mjs` since #63.
- **Re-grades on request, with a cooldown** (owner, 2026-11-10). Status: the rule is building (#69, `regradeAllowed`); the request flow is building (#81, "Grade my portfolio" below).
  Once every 7 days, sooner when the page fingerprint changed after the last grade.
  Still true on 2026-11-22: a person may ask for a re-grade (see "Graded once; five scheduled jobs removed" under Grading for how a listed site's owner's request is graded).
- **People's requests wait for 3.5, never 3.1** (owner, 2026-11-10). Status: building (#69, `pipeline/people.mjs`); "grade my portfolio" uses it (#81).
  A busy 3.5 is retried as usual, then the request is queued and finished by an hourly cron when 3.5 is available, and the person is emailed when it is done.
- **The ELO-era AI votes stop running on a schedule** (agent, 2026-11-10, following "comparisons when `RANKING_V2` is on"). Status: building (#69).
  `judge-vote.yml` is manual only; until `RANKING_V2` is on, no AI votes are added to the ELO board.
  Why: the owner's order runs AI comparisons in the background only as ranking v2; keeping the old 30 votes would need a second runner outside the budget.
  Owner: say if they should continue meanwhile.
  Superseded on 2026-11-21: the owner removed them; the manual run of the old votes is gone too (see "Graded once; five scheduled jobs removed" under Grading).
- **Owner alerts repeat until resolved** (owner, 2026-11-10). Status: building (#69); email off until a provider is chosen.
  Quota used up before the end-of-day run, a stage stopped by its circuit breaker, parked items, and traction past configurable levels ("PortfolioRank is doing well").
  One email per condition per day, every day, until it clears.
- **Admin quota data, admin only** (owner, 2026-11-10). Status: building (#69).
  `GET /api/admin/quota`, for the GitHub login in `ADMIN_GITHUB_LOGIN`: today's and the last 30 days' use by job and model, the allowances now, the runs, parked items, alerts.
  The redesign's admin page will read it.
- **A paid key comes later, with a hard cap** (owner, 2026-11-10). Status: planned.
  See Gemini above.
- **Real-browser work stays on GitHub Actions** (owner, 2026-11-10). Status: built for the nightly checks (#69); building for "grade my portfolio" (#81, `grade.yml`).
  Screenshots, rendered text and health checks run on Actions (free for a public repository), started on time by the Cloudflare cron or on demand by the Worker with a `workflow_dispatch`.
  Live "grade my portfolio" shows the free fact checks at once (a plain fetch from the Worker) and starts an Actions job for the screenshot and the AI grade, then notifies.
  Cloudflare Browser Rendering is parked as a later upgrade.
  PortfolioRank stays on Turso; new code reaches the database only through `lib/db.ts` and the pipeline's `db` parameter, never its own client, so a later switch stays easy.
- **Kill switches** (agent, 2026-11-10). Status: planned.
  One setting each pauses grading, comparisons, publishing and email; today `GEMINI_BUDGET` caps can be set to 0 per stage.

## Experiments

- **The two-model "is it a portfolio" experiment is closed** (owner, 2026-11-29). Status: done.
  Code decides what it can prove, and a doubtful or reported site goes to the owner's review; no second model is asked.
  The branch `exp/two-model-check` stays on GitHub as the experiment's record.
  Why: the code rules and the owner's review settle the same sites without a second model's requests.
- **Batched comparisons are experiment-only first** (owner, 2026-11-10). Status: planned.
  The 100 batched comparisons a day (one request, several sites) are tagged by method and count only as an experiment for the first two weeks; they join the ranking once they agree well enough with one-on-one.
  Why: one request for several sites is far cheaper, but it has to earn its place against the one-on-one judge.
- **Every comparison is tagged** with method, model and prompt version in an experiments table (agent, 2026-11-10). Status: planned.
  Why: the weekly analysis and every experiment post come straight from stored data, at no extra AI cost.
- **Placement experiment: 1 request vs 10** (owner idea and go-ahead, 2026-11-10). Status: planned.
  A new site plays about 10 placement matches against a published reference set of about 30 settled portfolios, either as 10 separate requests or as one request with all 10; 100 sites through both, the one-request method run twice in different orders, with a one-on-one repeat as the noise baseline.
  It costs about 1,200 requests, about 10 days of the experiment budget, and ends as a public report.
  Why: if one request places a site nearly as well, placement gets about 10 times cheaper.

## Site

- **Structure of the redesign** (owner, 2026-11-10). Status: planned; a preview comes first.
  One shared shell (header, account menu, width, footer), a light theme beside dark, real icons instead of emoji.
  Pages: home `/`, grade `/grade` and `/grade/[id]`, leaderboard `/top` with three tabs, face-off `/rank`, browse `/browse` (the full grid moves off home, paged on the server), portfolio `/p/[slug]`, blog `/blog`, criteria `/criteria` (absorbs "How it works"), `/removed`.
  Desktop header: Leaderboard, Face-off, Browse, Blog and one highlighted "Grade yours"; phones get a bottom tab bar (Top, Face-off, Grade, Browse, More).
  Why: the site is gaining grading, three views, a blog and a newsletter, and today's four different headers and do-everything home can't hold them; home also ships all 2,000 portfolios, the main reason for its phone speed of 58.
- **The shell links only to pages that exist** (agent, 2026-11-10). Status: building (Wave B step 1).
  Every link in the header, footer, phone tab bar and More sheet goes through `ROUTES` in `lib/nav.ts`; a page that is not built yet is `null` there and its links are hidden, and a page lane ships its page by setting its route.
  Until then Play points at `/rank`, Browse at the grid on home, About at `/how`, and "Grade yours" (the highlighted header action and the phone tab bar's Grade tab) stays hidden until the grade pages ship.
  Why: the shell can go live before the page lanes without a single link to a 404.
- **The maker's mark beside the logo** (owner, 2026-11-10). Status: building (Wave B step 1).
  The n8 icon always comes with "n8builds.dev" (no "by"), linking to n8builds.dev: beside the logo in the header (only the icon when the header is too narrow for the name) and in the footer's brand area; the footer's last line reads "Built by n8builds.dev."
- **Light-theme amber and green text darkened a step for contrast** (agent, 2026-11-10). Status: building (Wave B step 1).
  `--color-accent` is `#9a5d06` and `--color-up` `#157a3a` in the light theme (the preview had `#a16207` and `#15803d`, 4.3-4.4:1 on the raised surface); the amber fill is unchanged, and `tests/tokens.test.mjs` checks every text token reaches 4.5:1 on every surface in both themes.
  Why: WCAG AA for small text, at a difference the eye can't see.
- **Adaptive home** (owner, 2026-11-10). Status: planned.
  The top of home and a "Your portfolio" entry change with the visitor: first visit sees "How good is your portfolio?"; someone graded before sees their card; a signed-in listed developer sees their rank in each view and movement; a queued report shows its progress.
  Everything about your own site lives on one "Your portfolio" page, and things already done (newsletter box for subscribers, the practice-vote intro) are hidden.
  Why: asking "how good is your portfolio?" makes no sense to someone who already knows.
- **Facts and AI judgment are shown apart** on the grade card, which is the same on reports and portfolio pages (owner rule, 2026-11-10). Status: planned.
  Why: follows "code checks facts, Gemini judges quality" and keeps the AI's part visibly labelled.
- **Sign-in as a proper window** (agent, from the site audit, 2026-11-10). Status: built (#56).
  Why: it opened trapped inside the header or a card, the one critical audit finding.
- **Practice votes can't be fished for, claims can't overspend** (agent, from the site audit, 2026-11-10). Status: built (#58).
  Why: a script could redraw pairs until a chosen site appeared and claim those votes at sign-in.
- **Lint on every PR** (agent, from the site audit, 2026-11-10). Status: building (#59).
  Why: the repo had no lint setup at all.

## Grade my portfolio

The visitor grader is retired; [AUTOMATION.md](../AUTOMATION.md#grade-my-portfolio-retired) says what was removed and what stays.

- **No own-key grading; one report path through /add** (owner, 2026-12-13: "Yeah, retire the old grader", "we're killing BYOK in favor of a paid product"). Status: building (the old grader's code is removed; its tables and rows stay until the owner approves a cleanup).
  /add is the only way to get a report on a new site, and no user is asked for their own Gemini key.
  The old visitor grader goes entirely: its pages, API, people queue, `grade.yml` capture, five-minute tick, the discovery hand-off and the `GRADER_ENABLED` and `DISCOVERY_HANDOFF` switches.
  `/grade` and old report addresses redirect to `/add` (home while /add is off) or to the site's profile, so no link breaks or lands on a 404; `/me` (My page) stays, without its old-grade parts.
  The entries below are kept for their history; they no longer describe running code.
  Why: a paid product replaces bring-your-own-key, and one report path is simpler to run and to explain.

- **To do when the grader is turned on: the capture's second visit** (owner, 2026-11-29: "go with your recommendations"). Status: planned.
  After #300 the capture of a listed site makes no second visit, but the public "Grade my portfolio" capture (`pipeline/grade-capture.mjs`, the 390 px part after the desktop capture) still opens the site again at 390 px.
  Fix it as part of switching `GRADER_ENABLED` on, before the switch: take the 390 px screenshot and `overflow390` from the one visit.
  Why: a visitor's site should be opened once, like every other capture; the grader is off, so nothing visits twice today.
- **Built behind a switch, off until the redesign's UI ships** (owner, 2026-11-10). Status: building (#81).
  The back end (the API under `/api/grade`, the capture workflow, the emails and the five-minute cron) is merged with the Worker variable `GRADER_ENABLED` set to `"false"`: every route answers 404 and the cron reads nothing.
  Why: the API and its guardrails can be reviewed, tested and deployed before anyone can reach them.
- **No account needed; a link plus an email gets a one-time link** (owner, 2026-11-10). Status: building (#81).
  The browser that asks for a grade owns its report (a signed cookie); an emailed link is signed, expires in 7 days and works once, and opening it makes that browser the owner too.
  The owner may delete the report; anyone with the link may read it.
  Why: no sign-up between a visitor and their grade, and an inbox is proof enough to own a report.
- **Reports are unlisted and shareable by link** (owner, 2026-11-10; the details are the agent's). Status: building (#81).
  The id is 128 random bits and the only way in; every answer says noindex and is never stored in a shared cache; the page text, the visitor and the network are never returned; a re-grade request learns an earlier report's id only in the browser that owns it; reports and their screenshots are deleted after 180 days.
  Why: a grade is about someone's work, so it reaches only the people they share it with.
- **The free checks at once from the Worker, the screenshot and grade on GitHub Actions, dispatched on demand** (owner, 2026-11-10, accepting the Actions terms grey area in [ASSUMPTIONS.md](ASSUMPTIONS.md) section F). Status: building (#81).
  A plain fetch measures the facts code can check while the visitor waits; `grade.yml` then captures the page and grades it.
  The dispatch has no inputs and the run's log only counts, because the repository is public and a job id is a report's key (agent).
  Why: free, and the capture code already runs there; Browser Rendering stays the switch if GitHub objects or volume grows.
- **The visitor's browser can't be turned against our network** (agent, 2026-11-10). Status: building (#81).
  Addresses are http or https on ports 80 and 443 with a public host name; on the runner every Chromium request goes through a local proxy that resolves each host itself, refuses private, loopback, link-local and metadata addresses and connects to the address it checked; our own fetches follow redirects by hand and check every hop.
  Why: a visitor picks the address and the page picks everything it loads; a runner has a metadata service and local ports like any cloud machine.
- **Daily caps per visitor, per network and site-wide, reserved together** (owner asked for the three caps, 2026-11-10; the numbers are the agent's). Status: building (#81).
  3 grades a day per visitor (account or signed browser cookie), 6 per network (an IPv4 address or an IPv6 /64), 100 site-wide, per Pacific day, taken in one database transaction or not at all; attempts are rate limited before any work (20 an hour per visitor, 60 per network), and Turnstile checks every request once its secret is set.
  Past the site-wide share a request waits for a later day and is emailed, as decided in "Queue and email past the daily cap"; at most 200 wait at once.
  `GRADER_CAPS` changes the numbers.
  Why: the free quota is about 500 requests a day and people come first, so 100 grades leave room for re-tries and the background while no one person or network can take the day.
- **Re-grade cooldown per address; grading a listed site reuses nothing** (owner, 2026-11-10). Status: building (#81).
  An address is graded once every 7 days, sooner when the free checks find the page's structure changed, and never twice at once; a listed site is always captured and graded fresh, never copied from the leaderboard's grade.
  Why: the leaderboard's grade may be old, and a visitor asking for a grade wants today's page judged.
- **Own key: in the request body once, never stored or logged** (owner decided the option, 2026-11-10; the handling is the agent's). Status: building (#81).
  The key stays in the visitor's browser and reaches the Worker only in the JSON body of the request that uses it, never a URL or a request header, because Workers Logs records request headers.
  The Worker checks it with a free metadata call at the start, then grades on it once the capture has landed, with `gemini-3.5-flash-lite` and the same rubric, marking the grade as own-key.
  Its requests are not in `gemini_requests`: they spend the visitor's quota, so the budget accountant must not count them.
  The key never goes to GitHub.
  Why: the key is the visitor's money; holding it even briefly would be a liability, and an own-key grade must be comparable with every other.
- **The grade pages say only what the back end does** (agent, 2026-11-10). Status: building (Wave B, `feat/redesign-grade`).
  The approved report's "Email me updates" became "Email me the report", the existing one-time link, because nothing sends rank or re-grade updates yet; "Add me to the leaderboard" opens the community list's submission form until question 8 in ROADMAP.md is decided; "Expected" on a fix is the places gained among graded portfolios with that score one point higher (the tier kept), or the checks score with that check passing, and nothing when neither moves.
  Why: a report about someone's work must not promise what never arrives.
- **"Grade yours" follows GRADER_ENABLED at build time** (agent, 2026-11-10). Status: building (Wave B).
  next.config.ts reads the variable (or wrangler.jsonc's value for the Worker being built) into `ROUTES.grade`, so prerendered pages and the browser agree; turning grading on in wrangler.jsonc ships with a deploy, which rebuilds.
  Why: the shell is on prerendered pages, and a link that differs between server and browser breaks hydration.
- **The report is built by code from the grade** (agent, 2026-11-10). Status: building (#81).
  Strengths, the three fixes to make first, the estimated rank among the listed graded portfolios (on the level the leaderboard seeds from the grade), similar portfolios and portfolios doing the weakest axes better are all computed from stored grades when the grade is written, with no extra Gemini request; the comparison pool is cached for an hour.
  Why: "facts from code, words from Gemini", and no report view scans the portfolios table.

## Polls

- **Automated polls people vote on** (owner, 2026-11-10). Status: back end built (tables, read and vote API, nightly generation; AUTOMATION.md "Polls"); the poll card and the polls page come with the redesign.
  A few polls are written each night from PortfolioRank's data in the content budget (for example "Which hero section is better?" with two real screenshots, "Should a portfolio show a resume?"); voting uses no AI, one vote per person through sign-in or a cookie plus Turnstile.
  A poll card sits on home and a polls page shows the series of past polls and their results.
  Results feed blog posts, and with enough votes become one more signal in the AI vs people comparisons.
  Why: cheap, engaging, and it produces people's opinions to compare with the AI's.
- **One poll a week, Monday to Monday Pacific; Gemini at most 2 requests a week** (agent, 2026-11-10). Status: built.
  A night writes 4 candidates in one 3.5 Flash-Lite request only when fewer than 2 future weeks have a poll; code validates them and picks the screenshots (sites graded S or A only), and when nothing is ready, code makes the week's poll without Gemini.
  Why: a weekly poll gathers enough votes to mean something, and the content budget stays almost untouched.
- **Results are totals only; one vote per account and per browser** (agent, 2026-11-10). Status: built.
  Vote rows exist only for the one-vote rule and are deleted 30 days after a poll closes; rate limits key on the browser and a hashed IP; Turnstile is required on the deployed Workers (no secret means votes are refused); only local runs skip it.
  Why: the people who vote never asked to be on record, and a cookie alone is easy to clear.

## Content engine

The design is [CONTENT-ENGINE.md](CONTENT-ENGINE.md).

- **The eight content engine decisions** (owner, 2026-11-10: all the recommended options). Status: built in the back end, off (this PR's lane; the blog pages come with the redesign).
  1. A separate PortfolioRank Tavily key, `portfolio-rank/TAVILY_API_KEY`, so Wren's allowance and PortfolioRank's can't starve each other.
  2. Posts publish Tuesday and Thursday at 08:00 Pacific (drafted Monday and Wednesday nights); the owner's summary comes on Sunday.
  3. Stock photos with people are allowed, but never as the hero and never next to a named developer.
  4. Posts live in the database as Markdown, rendered with no raw HTML; no MDX.
  5. A short AI line under the title ("Written with AI from PortfolioRank data.") and the full note with the data link at the end.
  6. The weekly newsletter still sends in a week with no post, with the top 5 and the biggest climber.
  7. The owner switches `CONTENT_MODE` from `dry-run` to `publish` by hand; it never switches itself.
  8. `gemini-3.5-flash-lite` for every content request; trends are counted by code; reading portfolio text with 3.1 can come later as a labelled experiment.
     Changed by the owner on 2026-11-12: a content request falls back to the free `gemini-3.1-flash-lite` when 3.5 is busy, and a draft Google can't answer waits 15 to 30 minutes and tries again instead of failing ([CONTENT-ENGINE.md](CONTENT-ENGINE.md#write-a-draft-now)); grades and votes stay on 3.5 alone.
- **Tavily is capped at 200 credits a month** (owner, 2026-11-10). Status: built.
  PortfolioRank and Wren share one free Tavily account (1,000 credits a month, 100 requests a minute across both keys); PortfolioRank gets 200 (`TAVILY_MONTHLY_CREDITS`), Wren 750, and 50 stay spare.
  A counter in the database (`tavily_credits`, schema version 8) is reserved before each search and released if Tavily errors; at the cap outside claims are cut, as when the key is missing, and `GET /api/admin/quota` shows the month's use.
  Why: one account, two apps, and a search that is blocked here costs nothing, while a claim cut costs only a draft's outside claim.
  The cost breakdown is in [COSTS.md](COSTS.md#tavily-credits).
  Why: the recommendations kept the engine small, positive and fail-closed, which is what the owner asked for.
- **Content engine back end** (agent, 2026-11-10, under the decisions above). Status: built, `CONTENT_MODE` "off".
  Tables `posts` and `content_runs`, fact builders with code-drawn charts, the writer with placeholders, the code checks, outside claims through Tavily, the topic filter, images (charts, our screenshots, Unsplash and Pexels, Workers AI with Gemini's review), the caps, the kill switch, the weekly summary and `GET /api/admin/content` for reviewing drafts before the blog exists ([CONTENT-ENGINE.md](CONTENT-ENGINE.md#what-is-built)).
  Two extra fact builders read today's grades and capture measurements ("what the best-graded portfolios share", "dark mode, motion and page weight"), because "3.1 vs 3.5" needs re-grade pairs and "Leaderboard movement" needs ranking v2, and production has neither yet.
  Tavily, Unsplash and Pexels keys are optional: without Tavily every outside claim is cut, without a stock key stock slots fall back to a chart or are dropped.
  Why: a dry run needs something to write about today, and every source the owner hasn't set up yet fails closed.

- **The owner approves every post before it publishes** (owner, 2026-11-11). Status: building (the blog pages and the review flow, preview PR).
  The engine writes drafts (`CONTENT_MODE` "dry-run" is the draft mode); the owner reads each one on `/admin/blog/[id]`, as readers would see it plus its checks, fact sheet, claims and image sources, and publishes or rejects it.
  Publish goes live at the draft's scheduled 08:00 Pacific while that is still ahead, else at once, and keeps the cap of 2 posts in any 7 days in the same write; Reject and Unpublish take an optional note; every decision is stored on the post (`checks.owner`) with who and when.
  A draft that fails its checks after two rounds is still dropped and never reaches the queue; the "publish" mode (automatic publishing) stays in the code, unused.
  Draft mode is on in production since 2026-11-11 (owner).
  Why: the posts appear in the owner's name, and a person reading each one is the strongest check while the engine is new.
- **Fully automatic and fail-closed** (owner, 2026-11-10). Status: the review part is superseded by the decision above (2026-11-11); failing closed still holds.
  A draft that fails a check is revised automatically, and if it still fails after two rounds it is dropped, never published and never queued for the owner.
  Every number must match what code computed, links must load, quotes and sources can't be invented, and a second Gemini pass reviews tone and claims.
  The owner gets a weekly summary, an admin page and kill switches.
  Why: failing closed means the cost of a bad draft is a missing post, not a wrong one in his name.
- **The blog pages** (agent, 2026-11-11, under the decisions above). Status: building (preview PR).
  `/blog` (newest post large, then a grid, tag chips), `/blog/tag/[tag]`, `/blog/[slug]` (cover, TL;DR, inline images with credits, numbered sources, the portfolios a post names linked to their pages, the AI note, share links, JSON-LD `BlogPosting`, a share image per post), `/blog/rss.xml`, sitemap entries and `/about-posts`.
  Pages are ISR with a 5-minute revalidate, like `/top`: anonymous visitors are served from the cache, and a post shows up within 5 minutes of its publish time, whether the owner published it or its scheduled time came.
  On-demand revalidation would need an OpenNext tag cache (none is configured, and a scheduled 08:00 publish has no request to trigger it), so time-based revalidation is the simpler, complete answer.
  Images are served by `/blog/media/<post id>/<slot>` from the post's own row (never a key from the address): public and cached for a day once the post is live, admin-only before.
  The header, footer and phone More sheet show their Blog link only once a post is published (owner, 2026-11-11), from `GET /api/blog/live` (edge-cached 5 minutes); `/blog` itself is always reachable and shows an empty state until then.
  Why: the redesign's blog, in the same shell and tokens as home, `/top` and `/grading`.
- **Positive by design** (owner, 2026-11-10, security review). Status: planned.
  Posts are about what the best developers are doing and how to fit the job market; topics and news are limited to careers, hiring and portfolios, and anything hostile or off-topic is skipped.
- **Claims checked before publishing, not purged after** (owner, 2026-11-10, security review). Status: planned.
  Numbers from our data are checked by code, outside claims are checked with a Tavily search, and a claim that can't be checked is cut; there is no automatic unpublishing.
- **Only the essential gates** (owner, 2026-11-10, security review: "don't overbuild"). Status: planned.
  Facts from code, outside claims searched, a topic filter, copyright-safe images, caps and a kill switch, and one week of private dry run before the first post.
- **The naming rule** (owner, 2026-11-10). Status: planned.
  Individual developers are named only for positive reasons (top sites, climbers, redesigns that paid off); anything critical or any low score is discussed only in aggregate.
  A post that breaks it is dropped.
  Why: posts and the leaderboard are about real people who never asked to be written about.
- **Facts from code, words from Gemini** (owner rule, 2026-11-10). Status: planned.
  The pipeline is find, pick, compute facts, write, check, publish; Gemini never invents a figure.
  Why: the same rule as grading, applied to writing.
- **Post template** (owner, 2026-11-10). Status: built as a document (#55, `docs/content/POST_TEMPLATE.md`).
  A TL;DR of 3-5 bullets first, 400-600 words, descriptive subheads, one key-number callout, a hero image and 2-3 inline images, one call to action.
  Why: a reader decides in five seconds and gets the whole point in under three minutes.
- **Pace: 1-2 posts a week**, the best-scoring draft each time, the owner's favourites from the first batch first (owner, 2026-11-10). Status: planned.
  Why: fewer posts with unique data rank better and look less like spam than many thin ones.
- **Every post is labelled** "written with AI from PortfolioRank data", with the data linked (owner, 2026-11-10). Status: planned; the disclosure is drafted in [legal/ai-content.md](legal/ai-content.md).
  Why: honesty with readers and with search engines about how the posts are made.
- **Images pipeline** (owner, 2026-11-10). Status: superseded the same day by the image library decisions below (no Unsplash, no candidate rounds, no retry).
  Sources in order of preference: charts made by code, our own screenshots (naming rule applies), Unsplash and Pexels stock with automatic credit, and Cloudflare Workers AI illustrations on the free allowance; Gemini's paid image model is not used.
  Gemini proposes each image slot with alt text, code makes or fetches 2-3 candidates, Gemini picks the best for fit and accuracy, one retry, else a chart or no image.
  Why: charts and screenshots are free and exact; the review catches wrong charts and odd generated images without a human.
- **Never pay for images: at most 40 AI images a day** (owner, 2026-11-10, tightened twice the same day). Status: built (#94).
  Every image comes from free daily allowances only.
  The limit is in images, so it is obvious: at most 40 AI images a UTC day (`MAX_AI_IMAGES_PER_DAY`) and at most 2 in any rolling hour, counted per image, for the library and the posts together.
  Owner, 2026-11-11: "40 a day only": the app's hourly cap is gone (the rolling hour counts against the same 40, so it never stops a call first) so "Make now" can make a batch at once; the AI Gateway's 40 per 3,600 seconds is the backstop, and the 40 a day and 2,500 neurons stay.
  Every Workers AI call goes through the `portfoliorank-ai` AI Gateway (#95: 2 requests an hour, sliding, and a $1 a month Workers AI spend limit); its 429 means stop, no retry, try next hour.
  Behind it, a neuron guard: at most 2,500 neurons a UTC day (`AI_NEURON_CEILING`; 40 Schnell images are about 2,320).
  Both settings can be lowered, never raised: a value above 40 or 2,500 (or not a whole number) is rejected and fails closed, so no Workers AI call is made until it is fixed.
  Before every call, one image and its estimated neurons are reserved in one statement; a failed reservation means no call, nothing is retried, and a reservation is never given back.
  Estimates from the pricing page, partial tiles rounded up: Flux Schnell 58 an image, Lucid Origin 1,512 (768 x 432, 20 steps), Flux 2 Dev 2,400 (1024 x 576, 16 steps; its native 1280 x 720 would be 4,500, past the ceiling).
  "AI images today: N of 40" shows on `/admin/images` and in `GET /api/admin/quota`.
  Why: the account is on Workers Paid, which bills neurons past the free allowance automatically; a count of images is easy to read and to check.
- **Account-wide Workers AI slices with a strict buffer** (owner, 2026-11-10). Status: built (#94) for PortfolioRank's slice.
  The account must never pass the free 10,000 neurons a UTC day: PortfolioRank images at most 2,500 (the 40-image limit above), everything else 1,000, and a 6,500 buffer never used ([COSTS.md](COSTS.md#workers-ai)).
  Demo-kit uses no Workers AI: its voice and render run locally.
  Why: each app guards only its own counter, so the slices plus an unused buffer keep the account's total under the free allowance even when one app misjudges its use.
- **Schnell for everything; Flux 2 Dev later, optional** (owner, 2026-11-10). Status: built (#94).
  Flux Schnell makes the library and the per-post images; it is square, so code center-crops to 16:9 and the Gemini check sees the cropped image and rejects any text-like marks (Schnell tends to draw fake text).
  Flux 2 Dev (native 1280 x 720, multipart input) stays configured and off: `LIBRARY_MODEL` "flux2dev" turns it on for the library.
  Lucid Origin is the backup only when Schnell errors (never after a failed check), still within the guard.
  Why: Schnell is about 58 neurons an image against 2,400 for Flux 2 Dev, so 40 images fit a day and the library fills in about 4 nights; the house style and the check keep it clean.
- **The image library** (owner, 2026-11-10). Status: built (#94).
  26 tech-first themes (the 13 of the style sample plus AI and agents, open source, remote work, interviews, side projects, accessibility, mobile, security, deployment and cloud, learning and growth, the job market, frontend frameworks, backend and data, freelancing) x 5 subjects = 130 images in the house style.
  The Worker's hourly tick makes up to 2 an hour (the AI Gateway's sliding limit), never from 20:00 to midnight Pacific so the night's post gets the hour, within the 40 AI images a day, one Gemini check each on the 16:9 crop; a pass is pending for the owner, a fail is rejected-auto and kept for the owner to see.
  Owner, 2026-11-11: no more hourly batches; one automatic run a day at 23:15 UTC (`LIBRARY_RUN_HOUR_UTC`) takes whatever Make now left of the day's 40.
  The owner keeps or drops each on `/admin/images` (server-checked admin, CSRF-protected POSTs), which also lists the library with usage counts and a retire button; only approved images are used.
  Images live in the `SHOTS` bucket under `private/library/<SITE_ENV>/` and in `image_library` (schema version 9).
  The round-1 and round-2 samples were not imported (agent): the night makes the same subjects in the final style.
  Why: an approved library makes most images free and instant, and a human sees every image once before it can appear.
- **Per post: brief, then charts, library, Pexels, one fresh image, fallback** (owner, 2026-11-10). Status: built (#94).
  The writer gives each slot a brief (what it shows, mood, 5 keywords, alt text) at no extra request.
  A slot is filled by a chart or our screenshot, else the approved library image that best matches the keywords and wasn't used in the last 10 posts, else Pexels (1 search a slot, 2 a post, one Gemini check to choose), else one fresh Schnell illustration a post (one attempt, one check; on a failed check the slot falls back), else the best library match regardless of recent use or a spare chart.
  Hard limits: 1 hero and up to 3 inline images, at most 3 Gemini image checks a post, no retries anywhere.
  Every image stores its source, licence, credit and approval; generated images are captioned "AI-generated illustration".
  Pexels searches are counted per month (`pexels_searches`) and shown in `GET /api/admin/quota` next to Tavily and Gemini, with today's neurons.
  Unsplash is dropped (agent): the plan has one stock source, and Pexels is configured.
  Why: a fixed, small cost per post, a consistent look, and a bad image is never worth a retry loop.
- **Model watch is news only, weekly** (owner, 2026-11-10; weekly by the owner the same day). Status: built (#74).
  Every Monday a Worker cron reads Google's model list (`models.list`, no generate quota), the deprecations page and the release notes, compares them with last week's snapshot and reports new models, retirements with dates, Flash-Lite changes and the status of the models in use through the owner alerts and the admin quota API ([AUTOMATION.md](../AUTOMATION.md#model-watch)).
  It never changes a setting: a new model runs as an experiment first, and switching the judge is a config change by the owner.
  A model in use that is deprecated, missing or within 90 days of its shutdown date raises an alert every week until resolved.
  Only Google's own sources; "what's trending" outside them is not read.
  Why: when Google retires 3.5 Flash-Lite, every grade and comparison method needs warning and a re-run plan.

- **Posts read like a person wrote them, 700 to 1,000 words, with at least three linked examples** (owner, 2026-11-12, after grading the first two staging posts C+ to B-). Status: building (#131).
  Code checks ("substance", pipeline/content/quality.mjs): no spreadsheet phrasing ("a share of", "the average <axis> score of <group> is", "a tie across N axes"), no tier letters (the top group is "the top-graded portfolios" or "the top 23%" until the rank-based tiers land), no size of the data in words ("thousands"), every TL;DR placeholder also in the body, no subhead without content, no two sentences in a row with the same first word, and at least three named sites from the sheet linked when it names three.
  The outline check plans every TL;DR point and three named sites into the sections; the writer sees each named site's address and what it does well (top grades: its full-mark axes; page craft: new positive examples, S sites that fit a phone, load with no console errors and weigh no more than the others' median); the final review also checks that subheads match their sections and that figures don't seem to contradict each other.
  Charts say "the top-graded portfolios" with the group's share in the legend.
  Why: the drafts read robotic, misstated ties and the data's size, promised sections they didn't deliver and linked one site.
- **Post length is 250 to 400 words, with real paragraphs** (owner, 2026-11-10: option A). Status: superseded by 500 to 800 (2026-11-11), then 700 to 1,000 (2026-11-12).
  The template, the length check (10% slack either side) and the revision prompt say 250 to 400 words, down from 400 to 600.
  Paragraphs are 2 to 4 sentences with an opening hook and a closing takeaway; a draft where most paragraphs are one sentence fails.
  The TL;DR is exactly three bullets, each with a fact placeholder.
  Why: the owner liked the draft's content but not its length or one-sentence paragraphs.
- **Superlatives, hooks, callouts and actions are checked against the fact sheet** (owner request, 2026-11-10). Status: built.
  The fact builder computes ties (compared as a reader sees them, to one decimal) and exposes them as facts; "largest", "smallest", "most" or "only" about a tied fact fails unless the sentence says it is a tie.
  It also flags one or two notable facts (a score that is low across every tier, or the biggest outlier); the opener and first TL;DR bullet must lead with one.
  The callout must restate exactly one numeric fact with the scope its label gives, so "23% of top portfolios" for 23% of all graded portfolios fails.
  A "Try this" step links to a named positive example (an S site strong on that axis) where the naming rule allows.
  Why: each of these was a way the first draft read well and was subtly wrong.

- **Code plans the post, Gemini writes the prose** (owner, 2026-11-13, after the blog engine audit, [audits/blog-engine.md](audits/blog-engine.md); replaces the staged writer). Status: building on #131, tested with a mocked Gemini only (no Gemini spending until the owner approves the experiment).
  Code builds finished clauses from the fact sheet (pairs worded together, ties never one winner), the sections that fit the post's length, the hook, the TL;DR points, the callout, the Try this examples and the image slots ([pipeline/content/plan.mjs](../pipeline/content/plan.mjs)).
  Gemini writes plain-text blocks (up to three sections a request); code assembles them, repairs what is safe (paragraph sizes, sentences with stray numbers, missing links or facts, the hero marker) and runs the checks; one fix call rewrites only the failing blocks; one review checks topic, tone, names and voice and lists outside claims, which alone go to Tavily (the owner's gate 2, kept).
  A post costs 2 requests (standard), 3 (a long post) and up to 2 more for a fix and a claims judgement, against 8 to 12 before; length profiles are short 500 to 750, standard 700 to 1,000, medium 1,200 to 1,600 and long 1,800 to 2,200 words, a soft gate below 85% of the minimum.
  Posts no longer generate a fresh Workers AI picture (the library job does, for approval); the hero takes a library image only on 2 or more shared tags, else one Pexels search.
  Why: 0 of 16 staging drafts passed under the staged writer, length failed 17 of 21 check rounds, and whole-post revisions traded one failure for another.
- **Staged writer is the default (`WRITER_MODE` "staged")** (owner, 2026-11-10; built in #85, #86, #90). Status: superseded on 2026-11-13 by "Code plans the post, Gemini writes the prose"; `staged.mjs` and `WRITER_MODE` are deleted.
  `staged` writes a post as an outline (hook, title, TL;DR, three sections with their facts; structure-checked and retried once before any section is written), two section requests and a finish request, then runs the same code checks: 4 write requests (5 after an outline retry) against 1 for `single`.
  Why: better reading quality for about 1 to 4 more Gemini requests per post.
  `single` stays available by setting `WRITER_MODE` to "single"; unset or unknown values now mean "staged".
  Earlier sample, same top-grades data: `single` wrote 211 words (too short) and `staged` 448 (too long); the staged text kept the hook and ties better.

## Games, badges and claims

The back end for all of these is built behind the `GAMES_V2` flag, off until the redesign ships ([AUTOMATION.md](../AUTOMATION.md#games-badges-claims-live-stats-and-reports-built-off)).
The owner's overall rule (2026-11-10): keep it simple, don't overbuild.

- **Guess the percentile, checked on the server** (owner, 2026-11-10). Status: building (back end).
  Quizzes of 5 portfolios: a Daily 5 that is the same for everyone each Pacific day, drawn from graded listed sites spread across the board; random quizzes; challenge links that replay the same 5.
  A hit is within 15 points; points are 100 minus 2.5 per point off, never below 20 (owner, 2026-11-10, replacing within 10 and 4 per point).
  The real percentile is never sent before the guess; results are stored per visitor or account.
  Why: a fair, shareable game that teaches people what good looks like.
- **Percentiles from the ranking views, with a grade fallback** (owner, 2026-11-10). Status: building.
  A "top X%" is the shown rank over the sites shown in that view (Merged, AI, People); before any recompute, every view uses the rating the AI grade seeds and People has none.
  Why: one source of truth with the leaderboard, and a game that works before ranking v2 is switched on.
- **The Daily 5 is stored at its first request** (agent, 2026-11-10). Status: building.
  It is drawn from the date alone, then kept, so a recompute later that day doesn't change it mid-day.
  Why: "the same for everyone" has to hold all day, not only until the nightly run.
- **About 20 badges, each one rule over a counter** (owner, 2026-11-10). Status: building.
  First vote; 10, 100 and 1,000 votes; first quiz; perfect quiz; Daily 5 three days running; 7-day streak; first grade; 10 grades; first list; a list with 10 sites; first share; agreed with the crowd 10 times; poll voter; 4 polls in a row; hidden gem; night owl; 50 portfolios visited; early supporter.
  Awarded once and kept; tied to the account; a guest's progress is kept by the signed cookie and merged at sign-in.
  Why: small, honest rewards for using the site, with no streak anxiety beyond what the badge says.
- **Badge counters are read from what the site already stores** (agent, 2026-11-10). Status: building.
  Votes, quizzes, polls, lists and likes are counted from their own tables with capped reads; only shares, grades requested and portfolios visited have counters of their own.
  "Agreed with the crowd" means a face-off vote whose winner ranks higher on the People board; night owl is midnight to 5 a.m. Pacific; early supporter is anyone active on or before `EARLY_SUPPORTER_UNTIL` (the owner sets the date).
  Why: no second copy of the vote log to drift, and an undone vote can't be farmed into a badge.
- **Save to list from games reuses the lists API** (owner, 2026-11-10). Status: decided; nothing new to build.
- **Claim your portfolio with GitHub** (owner, 2026-11-10). Status: building.
  Verified automatically when the portfolio links to `github.com/<login>` or the GitHub profile's Website is the portfolio's domain; otherwise a `portfoliorank-verify` meta tag checked by fetch, or a manual review the owner decides.
  Claimed owners can remove the portfolio, hide its grade or ask for a re-grade (the grade service's cooldown applies); every claim and action goes in an audit log.
  Why: owners get control over their own listing without emailing anyone.
- **Guards on automatic claims** (agent, 2026-11-10). Status: building.
  A GitHub link doesn't count on a site the capture found built from a known template (template footers link the template's author), nor on a page that redirected elsewhere; an account verifies at most 3 portfolios by itself, more go to review.
  Why: a template author must not be able to remove every clone of their template.
- **An owner's removal is immediate on the site, permanent through the exclusions pull request** (owner, 2026-11-10; the timing is the agent's). Status: building.
  The site hides it at once; the nightly health workflow adds it to `data/excluded.json` with reason "owner request", without the name, through its bot pull request; `/removed` counts these without details.
  Why: the owner's existing removal flow, with no wait for the person asking.
  Superseded 2026-11-11 (security review M4, owner-approved): a removal needs the meta tag or a reviewed claim, is held 24 hours with an owner alert, can be cancelled by the claimant and undone by the admin.
  Why: a link to someone's GitHub profile or repository is common on portfolios, so a link alone let collaborators remove a site for good with no one told.
  Tightened 2026-11-12 (owner's question: could a fork or a collaborator take over a listing?): hiding or showing the grade needs the same proof as removal (meta tag, a reviewed claim, or `github_pages`, the site being `<login>.github.io`); a profile link proves only enough to ask for a re-grade, and counts for nothing on another account's github.io site.
  Why: a collaborator, designer or template author linked from someone's page could otherwise hide their grade; a fork lives at the forker's own address, and proofs are only ever checked on the listed address, so a fork never could.
- **Live stats in one cached endpoint** (owner, 2026-11-10). Status: building.
  Portfolios listed, graded, graded this week, votes today, quizzes played, % own domain, % resume link, most common role, average tier, sites changed this month, newest entry, community list contributors and the repository's stars (GitHub API, cached daily).
  Why: one request for the home page's numbers, cheap on Turso (an hour's cache for the list, a day's for GitHub).
- **Report download as a print-ready page, not a PDF made on the Worker** (owner asked for a Worker PDF if feasible; agent's call, 2026-11-10). Status: building.
  A Worker PDF library either ships standard fonts only (Latin-1, so many names break) or a megabyte-scale font, and lays out the screenshot and notes worse than the browser's own "Save as PDF".
  The page is for signed-in visitors, or opened once through a link sent by email (valid 24 hours, stored only as a hash).
  Why: correct for every name and language, with no new dependency.
- **The games reuse the grader's email, Turnstile, one-time links and report lines** (agent, 2026-11-10, merging #80 with #81). Status: building.
  Report links are `report-link` one-time links in `lib/grader/links.mjs`, sent through the shared email gate (kind `report-link`), checked by `lib/turnstile.ts`, and the print page shows the grade with the grade report's own fact and judgment lines.
  Why: one mechanism for each, so caps, signing and retention can't drift between two copies.

## Newsletter and email

- **A weekly newsletter** (owner, 2026-11-10). Status: replaced by the next entry.
  Sign-up on every post and on the site, confirm by email (double opt-in), one-click unsubscribe, a weekly digest of new posts, the top 5 and the biggest climber.
  Why: a way to bring readers back that doesn't depend on search or social.
- **The newsletter is one email per post, through Kit** (owner, 2026-11-12 and 2026-11-13). Status: built; the deploy switch `NEWSLETTER_ENABLED` is on since the launch pull request of 2026-12-01, and it goes live with the owner's switch on `/admin/blog/newsletter`.
  Kit (kit.com) keeps the list, sends its own confirm email and the posts, and handles unsubscribes, bounces and complaints; this site stores no address ([AUTOMATION.md](../AUTOMATION.md#newsletter)).
  The entries below about the shared gate and Cloudflare Email Service still hold for every other email, and for the owner's "draft ready in Kit" note; the newsletter itself is not sent through them.
  Double opt-in kept (owner, 2026-12-01: first "I don't want to double opt in, we'll just send a confirmation", then "I changed my mind, I wanna do double confirmation"): sign-ups are created `inactive`, Kit sends its confirm email, and nothing else comes until the address is confirmed.
  Kit puts its mailing address in every email (`{{ address }}`), so the "no postal address" entry below applies to the site's other emails only.
  New posts go out automatically (owner, 2026-12-02: "automatic; my draft process is in Sanity"): `KIT_BROADCAST_MODE` "send" schedules each post's broadcast 10 minutes after it is live, with no second draft to review in Kit.
  This replaces the earlier plan of drafts in Kit until the owner had checked a few.
  The subscriber count shows close to live (owner, 2026-12-02: "if I could display the number of subscribers I have to the newsletter live that would be dope"): on the admin page always, and in the sign-up box ("Join 37 readers.") from 10 confirmed subscribers, so it never says 0; Kit is asked at most once per 5 minutes.
  Why: Kit owns consent, deliverability and unsubscribes, which a side project should not rebuild, and two switches let the owner stop it without a deploy.
- **All email goes through one shared gate with hard caps** (owner, 2026-11-10). Status: building (#81, `lib/email/gate.mjs`; the games' report links use it too).
  Newsletter, queued grade reports, the games' report links and owner updates all pass one module that counts every send and stops at a daily cap.
  The caps (agent; the day total is 300 and sign-in links have their own 200 since 2026-12-13, below): 100 emails a day in all, 80 grade reports, 40 report links, 20 owner alerts and 3 to any one address; a refused or failed send counts too, and the log keeps a keyed hash, never the address (`EMAIL_CAPS` changes them).
  Why: the same hard-cap pattern as Wren's demo budget; no bug or abuse can send unbounded email.
- **All email goes through Cloudflare Email Service** (owner, 2026-11-10). Status: building (#81): the Worker's `send_email` binding, from `portfoliorank@n8builds.dev`; owner alerts go to `OWNER_EMAIL` once the owner sets it.
  Newsletter, queued grade reports, report links and owner alerts all send through Cloudflare Email Service, still behind the one gate with hard caps.
  Workers Paid includes 3,000 emails a month per account, shared with Wren, then $0.35 per 1,000.
  Sends to the owner's verified address are free and don't count, so owner alerts go there.
  Sending is in beta and new accounts start with a conservative daily limit, which the gate's caps must stay under.
  Amazon SES is dropped.
  Why: it is already set up on `n8builds.dev` for Wren, runs where the Worker runs, and the included sends cover today's volume.
- **No postal address in emails for now** (owner, 2026-11-10). Status: decided.
  The newsletter is editorial and PortfolioRank sells nothing, so it isn't commercial email under CAN-SPAM; if ads, sponsors or paid features ever arrive, a PO box or virtual mailbox goes in the footer.
  Why: no address needed today, and none to get spammed at.
- **Queue and email past the daily cap** (owner, 2026-11-10). Status: building (#81): a request past the day's share waits for a later day, and one Gemini 3.5 can't answer waits in the people queue; both are emailed when ready.
  Every "grade my portfolio" request goes through a queue; with quota left it runs at once and the person watches, past the cap it waits and the report is emailed when ready (on the Batch API at half price once billing is on).
  Why: an email costs about 1/50 of a grade, so the queue lets free quota and Batch carry the load instead of refusing people.
- **Sign-in emails: 200 a day** (owner, 2026-12-13). Status: built (#381), off with `EMAIL_SIGNIN_ENABLED`.
  The sign-in kind's daily cap rose from 40 to 200, with 40 of the day's emails kept for it; the day's total rose from 100 to 300 to hold it.
  Why: 40 a day would lock everyone out of sign-in after a few dozen requests.
- **An email account and a GitHub account with the same verified address become one account** (owner, 2026-12-13: "if it's the same email the accounts should be linked automatically"). Status: built (#381), off with `EMAIL_SIGNIN_ENABLED`.
  An address links only when GitHub reports it as verified for the account signing in (`GET /user/emails`, `verified: true`, with the `user:email` scope the sign-in already asks for); a public or unverified address never links, and neither does an address already verified by a different GitHub account.
  It works in both orders: an email account that exists when the GitHub account signs in is merged into it, and a GitHub account that signed in first makes the first email sign-in for its verified address that account.
  The account that goes on is the GitHub one (`gh:<id>`), so claims and everything else that needs GitHub keep working; the admin's GitHub account is never linked, so the admin pages stay behind a GitHub sign-in.
  A merge keeps both accounts' votes, likes, lists, quiz plays, visits, watched gems, badges and poll votes under the GitHub account; where both have the same row the GitHub one stays, so a pair voted on by both counts once; game counters are added; the email account's matchup draw and badge check are dropped.
  Deleting the GitHub account deletes the merged email account and the address records with it.
  Why: one person should not have two accounts, two sets of votes and two lists because they signed in two ways.

## Infrastructure

- **Hosted portfolio pages get a separate domain, never `portfoliorank.dev`** (owner, 2026-12-24). Status: planned; the domain, its DNS and the build each wait for the owner's yes.
  Names are for pages we draw and host with the builder, and each belongs to the account, not to the GitHub username; names people point anywhere are ruled out ([SUBDOMAINS.md](SUBDOMAINS.md)).
  Why: one bad page can get a whole domain blocked by browsers, and that must not reach the main site.
- **The builder keeps all four designs: Studio, Folio, Casebook and Night** (owner, 2026-12-24, after seeing each on a desktop and a phone). Status: built, switched off (`BUILDER_ENABLED`).
  They become the instant version, the text version and the fallback for the custom pages below.
- **The builder's goal is one-of-a-kind pages, designed for each person by a top AI model from a short interview** (owner, 2026-12-24, after seeing three samples). Status: planned; each phase in [BUILDER-CUSTOM.md](BUILDER-CUSTOM.md) waits for the owner's yes.
  Why: fixed designs feel like templates people can already get.
  The plan of 2026-12-28 ([NEXT.md](NEXT.md), part 6) sets what comes first: the free page uses no AI, and one AI page stops at $1. A page made the way the trial tool does it costs about $12.
- **Stay on Turso for now; D1 is the reference alternative** (owner, 2026-11-10). Status: decided.
  Revisit when Turso's free limits get close; by then paying for a database may be the answer anyway.
  The limits, our projected use and the fixes that keep us under them are in [COSTS.md](COSTS.md); the D1 comparison and a backup restore test are in [ASSUMPTIONS.md](ASSUMPTIONS.md).
  Why: a move is real work across the app and the pipeline, and with the fixes in COSTS.md the free plan holds even the popular scenario.
- **No page view scans a whole table** (agent, 2026-11-10, from COSTS.md section C). Status: built (#72).
  Vote totals and star counts are counters kept by triggers on `votes` (`lib/schema.mjs`), so `/top` and portfolio pages read a few rows; `/top` renders at most every 5 minutes; the board API reads one page through a `(view, shown_rank)` index, with visible ranks stored by the recompute, and is cached at the edge for 5 minutes; the hidden-site set is kept per isolate for 5 minutes.
  Why: Turso Free blocks every query once 500 million rows are read in a month, and these scans were the first thing that would get there.
- **Log tables roll up and expire** (agent, 2026-11-10, from COSTS.md section C). Status: built (#72).
  After the end-of-day run: `gemini_requests` keeps 90 Pacific days raw, then one `gemini_daily` row per day, model, job and outcome; `night_runs` keeps 180 days; `comparisons` keep every row the recompute and the open method need, and only the model's free-text reason is cleared after 90 days; cleared owner alerts go after 180 days.
  Why: bounded growth, without losing anything a budget, a report or the public recompute reads.
- **The nightly backup holds every table** (agent, 2026-11-10). Status: built (#72).
  Every table and column except the transient `cache` and `matchups`, with the schema (tables, indexes, triggers), and a restore script that writes only to a new, empty database and checks every table's count ([ASSUMPTIONS.md](ASSUMPTIONS.md) section G).
  Why: Turso Free keeps one day of point-in-time restore, so this snapshot is the real backup, and it was missing `comparisons`, `likes` and `lists`.
- **The ISR queue's Durable Object stays** (agent, 2026-11-10). Status: built (#72).
  The deploy's "DOQueueHandler isn't exported" warning comes from the local proxy OpenNext starts to read the config, not from the uploaded Worker, which exports it; CI checks the bundle exports every bound class.
  Why: removing the binding would break deduplicated ISR re-renders to silence a false alarm.
- **Browser work stays on GitHub Actions; Browser Rendering is parked** (owner, 2026-11-10). Status: decided.
  Captures and health checks run on standard runners, free for this public repository; Browser Rendering is the upgrade if Actions is too slow or GitHub's Actions terms become a problem for on-demand grading ([ASSUMPTIONS.md](ASSUMPTIONS.md) section F).
  Why: free today, and the code already runs there.

- **A staging site checks every change before production** (owner approved, 2026-11-10; the flow is the agent's). Status: building.
  https://staging.portfoliorank.n8builds.dev is the same Worker code in the wrangler environment `staging`, with its own Turso database (a copy of a production backup), its own ISR cache bucket, no Cron Triggers and no Gemini key, robots noindex and a "Staging" ribbon ([DEPLOY.md](../DEPLOY.md), "Staging").
  A merge to main deploys staging, runs a read-only smoke check there, and only then deploys production, which gets the same check; pull requests don't deploy, and a branch goes to staging by running the Deploy workflow on it.
  Why: one staging site can't serve parallel PRs without them overwriting each other, while gating production on a live staging check catches what CI on a local database can't (bindings, secrets, the real data).
- **Keep staging through the redesign launch** (owner, 2026-11-10). Status: decided.
  Staging catches failures that only show up on Cloudflare while Wave B lands in several PRs.
  After launch, review whether it should still block production deploys, or delete it (Worker `portfolio-rank-staging`, Turso database `portfolio-rank-staging`, repository secrets `STAGING_TURSO_*`).
  Scheduled jobs are deliberately not duplicated on staging: they would spend the shared Gemini quota, double the Actions minutes and risk writes to shared buckets, and stale data there would raise false alarms.
  Scheduled code is covered by tests instead.
  Why: the extra safety is worth keeping while the change rate is high, and it costs nothing ([COSTS.md](COSTS.md), "Staging").
  Superseded on 2026-11-22 by "No staging site".
- **No staging site** (owner, 2026-11-22: "Let's just kill staging, we're just gonna get rid of staging completely."). Status: building (`chore/remove-staging`).
  The staging Worker, its workflows (`staging.yml`, `staging-data.yml`, `staging-capture.yml`), the `env.staging` block in `wrangler.jsonc`, the staging lock, ribbon and robots rules, and the staging-only branches in the code are gone from the repository.
  A change is tried locally and in CI (unit tests, the Worker bundle and the end-to-end suite on a throwaway local database), then released, and checked on production by the deploy's smoke check; anything that needs real data or Cloudflare is tried as a small trial on production, on the owner's word.
  Discovery (`discover.yml`) used to default to the staging database; it now runs only when `DISCOVERY_TARGET` is `production` and stops otherwise.
  Deleting what staging owns outside the repository (the Worker `portfolio-rank-staging`, the Turso database `portfolio-rank-staging`, its cache bucket, its secrets and the `staging` label) is a separate step, each on the owner's word.
  Why: staging had not deployed since 2026-11-22 04:38 UTC because its labelled pull request conflicted with main, its data went stale between weekly refreshes, and keeping it in step cost more than the problems it caught.
- **Checks re-run only when the site changed, or when they are old** (owner, 2026-11-11: "If there have been no changes, don't regenerate; if there have been changes, regenerate. It's not about avoiding a free API request; it just takes time."; the fingerprint and the numbers are the agent's). Status: building (`feat/check-freshness`).
  One rule for every check on a portfolio ([lib/freshness.mjs](../lib/freshness.mjs), [AUTOMATION.md](../AUTOMATION.md#when-checks-re-run)): reuse the stored result while the site's change fingerprint is unchanged; re-run it when the fingerprint changed after it was measured, on a re-grade, on the admin's "Re-measure", or past a maximum age.
  Maximum ages: Lighthouse and screenshots 90 days; polish, link checks and the grader's link checks 30 days, since links and share images rot without the page changing.
  Failures keep their short retry window: an hour, and 10 minutes for "grade my portfolio", whose visitor may have just fixed the site.
  The fingerprint is one ordinary page fetch, the one the polish check and the grader's free checks already make: a hash of the HTML with per-request noise removed (inline scripts, nonces, CSRF and trace tokens, timestamps, random ids, counter ids, Cloudflare's per-response links, the head's order) plus the script and stylesheet URLs, whose build hashes change on every deploy.
  ETag and Last-Modified count only when the body is byte-for-byte the same, because servers that hash each response into its ETag would otherwise change on every check.
  Every listed site is checked once a week on the hourly cron, never twice in a day.
  Measured on 2026-11-11 by fetching 400 listed sites twice: before the noise rules 9% looked changed between two fetches seconds apart, after them about 1.5%, all of them pages that really differ per request (a live clock, a random quote, a "now playing" track); those get re-measured weekly.
  Why: the old fixed timers re-ran Lighthouse every 30 days, re-captured 150 sites a night whether or not they changed and re-ran the polish check weekly, so unchanged sites waited on slow re-runs, and a changed site could show stale results for weeks.
  Superseded on 2026-11-22 by "A check is due by age or by request": the fingerprints never ran in production (`FRESHNESS_ENABLED` stayed `"false"`) and were removed; the maximum ages and failure windows above still hold.
- **A check is due by age or by request; the hourly page fingerprints are removed** (owner, 2026-11-22: "the hourly page fingerprints should be removed."). Status: building (`chore/remove-page-fingerprints`).
  A check or capture is due again only when it is missing, when it is past its maximum age (the numbers above), when the admin's "Re-measure" or a verified owner's request came after it was measured (`site_freshness.forced_at`), or when it failed and its retry window passed.
  A failed nightly re-capture keeps its growing backoff (`refresh_failures`), which a later request skips.
  The hourly task (`worker/freshness.ts`), the `FRESHNESS_ENABLED` switch and the profile's "site unchanged since" lines are gone.
  No table or column is dropped: `site_freshness` keeps `forced_at` in use, its fingerprint columns are no longer written or read, and an old row's `changed_at` makes nothing due.
  The grader's own page fingerprint ("Grade my portfolio"'s re-grade cooldown and link-check reuse) stays.
  Why: a site is graded once (2026-11-21), so a page change no longer leads to a new grade, and a fetch of every listed site each week bought nothing a 90-day refresh and a person's request do not already cover.
- **Require CI checks before merging** (owner, 2026-11-10). Status: approved; the owner adds "Worker build" and "E2E" to the `main` ruleset, since agents can't edit rulesets.
  Why: what merges is what the next deploy ships.
- **Email sign-in beside GitHub; email accounts' votes count fully** (owner, 2026-11-12). Status: building (branch `feat/email-signin`).
  A one-time link by email, sent through the shared mailroom inside PortfolioRank's share, with Turnstile and per-address and per-network caps; fake accounts are dealt with only if they actually show up.
  Claims, owner actions and the admin stay on GitHub, since their proof is tied to a GitHub account (AUTOMATION.md "Email sign-in").
  Why: some people who want to vote or keep lists don't use GitHub, and a link is the simplest way in without a password.

## Superseded

- **Daily split on 3.5: 100 / 100 / 100 / 100 plus buffer** (owner, 2026-11-10; never built): 100 each for people's grades, one-on-one ranking, batched ranking and content, then 50 for the backlog and 50 for retries.
  Replaced the same day by "People first, AI with the leftovers".
- **Shares flex at 18:00 UTC, with a priority order** (agent, 2026-11-10; never built): replaced by the end-of-day run on what is left after people.
- **A grading budget of 400 a day (`GEMINI_GRADING_BUDGET`)** (#54): replaced by the accountant's per-stage caps (#69).

- **AI votes in the same ELO pool as people's, with equal weight** (2026-06): replaced by the three views and OpenSkill (2026-11-10). Today's code still works this way until the ranking lane lands.
- **Grades from 3.5 only, waiting for tomorrow instead of using 3.1** (grading audit recommendation, 2026-11-10): replaced the same day by catch-up mode with conditional re-grades, then adopted later that day as the owner's "3.5 only" decision.
- **3.5 Flash-Lite first, 3.1 Flash-Lite as the backup** (owner, 2026-11-10; built in #52, #54): a call still failing after its retries, or a spent 3.5 quota, went to 3.1.
  Replaced on 2026-11-10 by "Grades and ranking comparisons from 3.5 Flash-Lite only"; the fallback stays in the code behind `GEMINI_FALLBACK` for experiments.
- **Catch-up mode** (owner, 2026-11-10; built in #54): grading spent 3.5's budget and then 3.1's, about 850 grades a day.
  Replaced on 2026-11-10 by "No catch-up mode; the backlog is graded on 3.5's daily budget".
- **Blog drafts automatic, publishing one click by the owner** (ranking design suggestion, 2026-11-10): replaced the same day by fully automatic, fail-closed publishing, then brought back by the owner on 2026-11-11 ("The owner approves every post before it publishes").
- **Posts publish on their own with no review step** (owner, 2026-11-10, part of "Fully automatic and fail-closed"): replaced on 2026-11-11 by "The owner approves every post before it publishes".
- **Unpublish a post automatically when later data contradicts it, with a correction note** (owner, 2026-11-10, part of "Fully automatic and fail-closed"): replaced the same day by "Claims checked before publishing, not purged after"; the owner fixes or unpublishes a wrong post from the admin page.
