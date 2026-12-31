# Changelog

## 0.36.3 - 2026-12-30

### Fixed

- When you have your portfolio removed, any open review of it ends too, so it can't be put on the list afterwards
- What you change on your profile shows right away, and so does a re-check or a portfolio you just added

## 0.36.2 - 2026-12-28

### Fixed

- If we had already found your portfolio, adding it now runs its checks and puts it in line to be measured, and its page says where it stands.

## 0.36.1 - 2026-12-27

### Fixed

- A few portfolios that never got a screenshot, because our nightly check misread them, now get one.
- Ticking Cloudflare's box no longer loses your vote, sign-in link or newsletter sign-up, the sign-in window fits a phone held sideways, and it says that GitHub shares your email addresses too.

## 0.36.0 - 2026-12-25

### Fixed

- The claim page now fits a phone, and My profile lists the sites you have claimed.
- Polls keep their totals after a reload, a face-off fits a laptop screen without scrolling, and sites with equal votes share a place.
- Buttons lead where they say, and the pages about adding a site, removals and grading say what is true today.
- Going back from a portfolio keeps your place in Browse, and the privacy page now covers signing in with email.
- A portfolio's page says how it got its place whatever its tier, your claim page can check your site again right away, and the privacy page covers adding a portfolio.

## 0.35.0 - 2026-12-24

### Fixed

- A portfolio whose address now shows someone else's gambling or spam page leaves the list on its own.

## 0.34.0 - 2026-12-23

### New

- The leaderboard names a shared place once and shows what puts each portfolio there, and How it works is now four short steps.

### Fixed

- Submit yours now opens the site's own Add page, the claim form is easy to use on phones, and the site says plainly what ranks a portfolio.

## 0.33.2 - 2026-12-22

### Fixed

- Working portfolios are no longer marked as down when only our checker has trouble reaching them.

## 0.33.1 - 2026-12-22

### Fixed

- Portfolios found by discovery now show the owner's real name instead of words from the page's menu.

## 0.33.0 - 2026-12-22

### Fixed

- New sites found by discovery are no longer listed automatically while we improve how it recognizes portfolios.

## 0.32.0 - 2026-12-16

_Maintenance release: no user-facing changes._

## 0.31.0 - 2026-12-14

### New

- Follow discovery's trial week day by day ([#408](https://github.com/n8watkins/portfolio-rank/pull/408))

## 0.30.0 - 2026-12-14

### New

- A one-week trial that logs every site and emails the owner when it ends ([#406](https://github.com/n8watkins/portfolio-rank/pull/406))

### Fixed

- Back up discovery's 64-bit ids exactly instead of failing ([#407](https://github.com/n8watkins/portfolio-rank/pull/407))

## 0.29.0 - 2026-12-14

### New

- List engineering portfolios and more sites in other languages ([#405](https://github.com/n8watkins/portfolio-rank/pull/405))

## 0.28.0 - 2026-12-14

### New

- Add your portfolio at /add, and sign in by email ([#404](https://github.com/n8watkins/portfolio-rank/pull/404))

## 0.27.0 - 2026-12-13

### New

- Find portfolios in other languages and JavaScript-built pages ([#402](https://github.com/n8watkins/portfolio-rank/pull/402))

## 0.26.0 - 2026-12-13

### New

- PortfolioRank now finds portfolios from designers, video editors, data analysts and other technical fields, not just developers.

## 0.25.0 - 2026-12-13

### New

- Download your portfolio's full report card from its profile, with every check and how to fix it, ready to print.
- Play now has a Badges tab with 18 badges to earn from face-offs and the quiz, and My page shows how many you have.

## 0.24.0 - 2026-12-13

### New

- Own a portfolio on PortfolioRank? Claim it right on its profile, then check it again after a fix, hide its report or remove it.
- The leaderboard now ranks every portfolio by tier: it starts from what the code checks and people's votes move it, with shared places for true ties and the old votes-only board at its own page.

## 0.23.0 - 2026-12-13

### New

- If you just made your GitHub account, your face-off votes now count straight away.

### Fixed

- Pages that load their last section as you scroll to it are now read in full when they are measured.

## 0.22.3 - 2026-12-13

### Fixed

- Pictures on a site's profile no longer break for a while after the site is re-measured.

## 0.22.2 - 2026-12-13

### Fixed

- Only people's votes move a site's place now; the old AI judge no longer counts.

## 0.22.1 - 2026-12-13

### Fixed

- The leaderboard and How grading works now explain that a site's place starts from its code checks and people's votes refine it.

## 0.22.0 - 2026-12-08

### New

- Every portfolio's page is the new profile, and it says where a site stands in plain words, from "Top 10%" to "Bottom 25%"

## 0.21.0 - 2026-12-08

### New

- Lighthouse speed numbers are now the average of three runs ([#340](https://github.com/n8watkins/portfolio-rank/pull/340))

### Fixed

- The email's picture is the post's own cover, never a site screenshot ([#365](https://github.com/n8watkins/portfolio-rank/pull/365))

## 0.20.1 - 2026-12-08

### Fixed

- The email shows one footer and no broken picture ([#364](https://github.com/n8watkins/portfolio-rank/pull/364))

## 0.20.0 - 2026-12-02

### New

- New blog posts now arrive by email automatically, and the sign-up box shows how many readers have joined.

## 0.19.0 - 2026-12-02

### New

- Sign up on the blog to get each new post by email ([#345](https://github.com/n8watkins/portfolio-rank/pull/345))

## 0.18.0 - 2026-12-02

### New

- The new profile preview now shows each listed portfolio's tier letter and its top percentage next to its code score.

### Fixed

- The picture of a site's first five seconds no longer goes missing on slow sites, and a screen that was still blank says so.

## 0.17.0 - 2026-12-02

### New

- The new profile preview shows each site's code score, folds long explanations under one line and adds icons to its contents.

## 0.16.0 - 2026-12-01

### New

- The new profile's hero scrolls through the whole page ([#344](https://github.com/n8watkins/portfolio-rank/pull/344))
- The first five seconds now come with pictures of the screen, taken in the same moment as the reading.

### Fixed

- Contents on their own side, and one first-five card per device ([#346](https://github.com/n8watkins/portfolio-rank/pull/346))

## 0.15.1 - 2026-12-01

### Fixed

- A site's share image shows when it gives a relative address ([#342](https://github.com/n8watkins/portfolio-rank/pull/342))

## 0.15.0 - 2026-12-01

### New

- The new profile leads with fixes you tick and copy as a prompt ([#341](https://github.com/n8watkins/portfolio-rank/pull/341))

## 0.14.0 - 2026-11-30

### New

- Each fix is said once, on its card, with its verdict in the header ([#336](https://github.com/n8watkins/portfolio-rank/pull/336))

## 0.13.1 - 2026-11-30

### Fixed

- Pages no longer show up unstyled after a release ([#335](https://github.com/n8watkins/portfolio-rank/pull/335))

## 0.13.0 - 2026-11-30

### New

- The new report is more compact and lists what to fix on each card ([#334](https://github.com/n8watkins/portfolio-rank/pull/334))

## 0.12.2 - 2026-11-30

_Maintenance release: no user-facing changes._

## 0.12.1 - 2026-11-29

### Fixed

- Two portfolios removed by mistake are listed again ([#330](https://github.com/n8watkins/portfolio-rank/pull/330))
- The capture never submits a newsletter sign-up, contact form or vote when it clicks past a site's intro or dialog.

## 0.12.0 - 2026-11-29

### New

- A contents rail, TL;DR, image motion and More articles on posts ([#131](https://github.com/n8watkins/portfolio-rank/pull/131))

## 0.11.4 - 2026-11-29

_Maintenance release: no user-facing changes._

## 0.11.3 - 2026-11-29

_Maintenance release: no user-facing changes._

## 0.11.2 - 2026-11-27

_Maintenance release: no user-facing changes._

## 0.11.1 - 2026-11-27

_Maintenance release: no user-facing changes._

## 0.11.0 - 2026-11-26

### New

- The redesigned profile is on, at /p/<address>/next ([#313](https://github.com/n8watkins/portfolio-rank/pull/313))

## 0.10.0 - 2026-11-25

### New

- Failing sites go to a temporary pool and an archive, not to review ([#292](https://github.com/n8watkins/portfolio-rank/pull/292))
- PortfolioRank is now dark only: every visitor gets the dark look, whatever their device setting or earlier choice, and the theme switch is gone.
- Profiles now say "Not measured yet" for a Lighthouse result that has not been measured, instead of waiting for it to run.

### Fixed

- Read the finished page, and know a page that is not the site ([#294](https://github.com/n8watkins/portfolio-rank/pull/294))
- A site the owner ruled off the list no longer comes back by itself ([#299](https://github.com/n8watkins/portfolio-rank/pull/299))
- Sites that turned away our second visit with a bot check are captured again, with their phone view taken from the same visit.

## 0.9.0 - 2026-11-23

### New

- Report a problem with a site's screenshot or measurements ([#285](https://github.com/n8watkins/portfolio-rank/pull/285))
- Gemini is asked only whether a page is a portfolio and its roles ([#289](https://github.com/n8watkins/portfolio-rank/pull/289))

### Fixed

- Honest check scores, and blog or link-in-bio hosts are never portfolios ([#286](https://github.com/n8watkins/portfolio-rank/pull/286))
- Count project links right on the five sites the version 3 trial got wrong ([#287](https://github.com/n8watkins/portfolio-rank/pull/287))

## 0.8.0 - 2026-11-23

### New

- Every listed portfolio now gets its starting rank from clear code checks as soon as it is measured, and the AI's letter no longer stands in for a site's grade.

### Fixed

- A domain that has expired and now shows a parking page is taken off the rankings instead of staying listed as a working portfolio.
- Project links are now read from your projects section and your own projects page, and count as working when at least three load; footer years written as "2026 ©" are recognised, and content shown only on phones is counted.
- Only links you present as projects count toward your project links now, so certificates, employers and footer credits no longer do, and project sections in other languages are recognised.

## 0.7.0 - 2026-11-22

### Fixed

- A portfolio the community list drops now stays on PortfolioRank, and 25 sites dropped earlier are back; only our own checks and an owner's removal take a site off.
- A portfolio's automated check points, fix list and report card now reflect its latest re-measure instead of the facts from the day it was graded.

### Safer

- When an owner removes their site or hides its grade, that now covers every spelling of the address, and a removed site can't be added again.

## 0.6.1 - 2026-11-22

### Fixed

- Resume, GitHub, contact and project checks now see buttons and pages that load late, so fewer sites are wrongly marked as missing them.
- A site the community list respells keeps its grade, votes and rank.

## 0.6.0 - 2026-11-18

### New

- Sites that stopped working are now re-checked on time, every hour one is due.

## 0.5.0 - 2026-11-18

### New

- Screenshots on /shots links load again.
- Lighthouse scores and page checks on portfolio pages load instantly once measured, and show the date they were measured.
- Share image for link previews ([#41](https://github.com/n8watkins/portfolio-rank/pull/41))
- Undo a deleted list, a removed portfolio or an unlike instead of confirming first ([#42](https://github.com/n8watkins/portfolio-rank/pull/42))
- PortfolioRank's own cleanup: roster-aware jobs, weekly health check, /removed ([#53](https://github.com/n8watkins/portfolio-rank/pull/53))
- 3.5 first with catch-up on 3.1, shared pacing, request log, re-grade history ([#54](https://github.com/n8watkins/portfolio-rank/pull/54))
- AI grades read your page text, and code checks your links and contact details ([#57](https://github.com/n8watkins/portfolio-rank/pull/57))
- Grades and AI votes from 3.5 only, no fallback to 3.1 ([#63](https://github.com/n8watkins/portfolio-rank/pull/63))
- Pacific quota day, cut-off answers fail, contact redaction, Turso reads, full backups ([#72](https://github.com/n8watkins/portfolio-rank/pull/72))
- Weekly polls back end: tables, read and vote API, nightly generation ([#76](https://github.com/n8watkins/portfolio-rank/pull/76))
- Weekly model watch reports Gemini model changes to the owner ([#74](https://github.com/n8watkins/portfolio-rank/pull/74))
- Staging site at staging.portfoliorank.n8builds.dev, deployed before production ([#78](https://github.com/n8watkins/portfolio-rank/pull/78))
- Grade my portfolio back end, switched off until the redesign ([#81](https://github.com/n8watkins/portfolio-rank/pull/81))
- Back end for games, badges, claims, live stats and report downloads, behind GAMES_V2 ([#80](https://github.com/n8watkins/portfolio-rank/pull/80))
- The redesign's shared shell on every page, with a light theme ([#84](https://github.com/n8watkins/portfolio-rank/pull/84))
- Shorter posts, real paragraphs, tie-aware facts, staged writer ([#90](https://github.com/n8watkins/portfolio-rank/pull/90))
- The redesigned home page and /me on real data ([#87](https://github.com/n8watkins/portfolio-rank/pull/87))
- Cap PortfolioRank's Tavily use at 200 credits a month and show usage in admin quota ([#91](https://github.com/n8watkins/portfolio-rank/pull/91))
- Staged writer is the default for the content engine ([#92](https://github.com/n8watkins/portfolio-rank/pull/92))
- Route Workers AI through the portfoliorank-ai gateway with a hard rate limit ([#95](https://github.com/n8watkins/portfolio-rank/pull/95))
- Blog images from an owner-approved library, at most 40 free AI images a day ([#94](https://github.com/n8watkins/portfolio-rank/pull/94))
- A settings menu, self-serve data download and account deletion ([#99](https://github.com/n8watkins/portfolio-rank/pull/99))
- Grade your portfolio, How grading works, and self-serve portfolio removal ([#96](https://github.com/n8watkins/portfolio-rank/pull/96))
- The redesigned leaderboard and Play, with Guess the percentile behind GAMES_V2 ([#89](https://github.com/n8watkins/portfolio-rank/pull/89))
- Answer GET /healthz with ok for uptime monitors
- Lock the staging site inside the Worker ([#105](https://github.com/n8watkins/portfolio-rank/pull/105))
- A polls page with this week's poll, what is coming and past results ([#107](https://github.com/n8watkins/portfolio-rank/pull/107))
- The blog: short posts from PortfolioRank's own data, each one read by a person before it goes out.
- Image library review with tabs, Make now feedback and 40 a day ([#117](https://github.com/n8watkins/portfolio-rank/pull/117))
- Write a draft now, rewrites, guidelines and a scorecard for blog drafts ([#118](https://github.com/n8watkins/portfolio-rank/pull/118))
- Automatic library images run once a day at 23:15 UTC ([#126](https://github.com/n8watkins/portfolio-rank/pull/126))
- PortfolioRank moves to portfoliorank.dev ([#163](https://github.com/n8watkins/portfolio-rank/pull/163))
- Privacy, terms and removal pages, linked from every page's footer ([#155](https://github.com/n8watkins/portfolio-rank/pull/155))
- An Alerts page with a Send test alert button ([#160](https://github.com/n8watkins/portfolio-rank/pull/160))
- Owner goals with a weekly check and a calendar invite when one is first reached ([#161](https://github.com/n8watkins/portfolio-rank/pull/161))
- /admin is an overview with a card for each admin page, one admin layout and a usage page ([#134](https://github.com/n8watkins/portfolio-rank/pull/134))
- A Limits page with every free allowance against its limit ([#151](https://github.com/n8watkins/portfolio-rank/pull/151))
- Blog posts tell search engines their author, last edit and place in the blog ([#180](https://github.com/n8watkins/portfolio-rank/pull/180))
- Grading budget goes to new sites, Lighthouse for every graded site, safer AI prompts ([#148](https://github.com/n8watkins/portfolio-rank/pull/148))
- Site alert emails say they come through Cloudflare Email Service, not Kit ([#177](https://github.com/n8watkins/portfolio-rank/pull/177))
- Code plans each blog post and Gemini writes it in one plain-text call ([#187](https://github.com/n8watkins/portfolio-rank/pull/187))
- Tiers by ELO kept incrementally, shown only while RANKING_V2 is on ([#189](https://github.com/n8watkins/portfolio-rank/pull/189))
- With RANKING_V2 on, reports, share images, /me and emails show the tier by ELO ([#190](https://github.com/n8watkins/portfolio-rank/pull/190))
- Add your portfolio and the free tools, behind TOOLS_ENABLED ([#191](https://github.com/n8watkins/portfolio-rank/pull/191))
- Profiles tell search engines who the person is, described from their grade ([#192](https://github.com/n8watkins/portfolio-rank/pull/192))
- The sitemap is an index of pages, blog and profile files, with real change dates ([#193](https://github.com/n8watkins/portfolio-rank/pull/193))
- Sign in with an emailed one-time link, beside GitHub ([#124](https://github.com/n8watkins/portfolio-rank/pull/124))
- Get new blog posts by email through Kit, off in production until launch ([#196](https://github.com/n8watkins/portfolio-rank/pull/196))
- Find new portfolios automatically, every run off by default ([#197](https://github.com/n8watkins/portfolio-rank/pull/197))
- Checks re-run only when a portfolio changed or got old, behind FRESHNESS_ENABLED ([#199](https://github.com/n8watkins/portfolio-rank/pull/199))
- Verify ownership by file or meta tag; check a site exists before adding ([#202](https://github.com/n8watkins/portfolio-rank/pull/202))
- Letters from day one, S earned, D reserved ([#210](https://github.com/n8watkins/portfolio-rank/pull/210))
- Splash screens that ask for a click are clicked through first ([#208](https://github.com/n8watkins/portfolio-rank/pull/208))
- Strong page signals keep a not-a-portfolio site listed ([#213](https://github.com/n8watkins/portfolio-rank/pull/213))
- A capped re-check of not-a-portfolio grades ([#214](https://github.com/n8watkins/portfolio-rank/pull/214))
- Close a dialog on top of the page before the screenshots ([#215](https://github.com/n8watkins/portfolio-rank/pull/215))
- A template is not a fault ([#217](https://github.com/n8watkins/portfolio-rank/pull/217))
- A template never counts in the checks score ([#219](https://github.com/n8watkins/portfolio-rank/pull/219))
- Review queue for proposed status changes, applied only on confirm ([#216](https://github.com/n8watkins/portfolio-rank/pull/216))
- Review passes apply themselves behind REVIEW_AUTO_APPLY, with Undo ([#220](https://github.com/n8watkins/portfolio-rank/pull/220))
- Review rows that both graders agree on are now confirmed automatically, with Undo on /admin/review.
- Keep the 543 re-check verdicts in excluded.json; dead sites rechecked ([#222](https://github.com/n8watkins/portfolio-rank/pull/222))
- Portfolios that stop loading are hidden within a day and come back on their own, with their grade and votes, when they work again.

### Fixed

- TS narrowing lost in closure — capture anonVotesUsed in a const
- Run the daily sync on Ubuntu 24.04 so new portfolios get captured again ([#5](https://github.com/n8watkins/portfolio-rank/pull/5))
- Upgrade next, next-auth and transitive deps to clear Dependabot alerts ([#6](https://github.com/n8watkins/portfolio-rank/pull/6))
- Use plain hyphens instead of em dashes in page titles and copy ([#9](https://github.com/n8watkins/portfolio-rank/pull/9))
- A clearer 404 and error page, page-visit counts, and error reports ([#39](https://github.com/n8watkins/portfolio-rank/pull/39))
- Gemini key in header, 3.5 Flash-Lite with 3.1 fallback ([#52](https://github.com/n8watkins/portfolio-rank/pull/52))
- Sign-in opens as a proper window, and keyboard voting waits for it ([#56](https://github.com/n8watkins/portfolio-rank/pull/56))
- Shareable browse filters, honest grading copy, diagnostics Retry, no sideways scroll ([#64](https://github.com/n8watkins/portfolio-rank/pull/64))
- Deploy-time schema migrations, HSTS, Sentry source maps, lint clean ([#66](https://github.com/n8watkins/portfolio-rank/pull/66))
- The blocked share image note is readable ([#67](https://github.com/n8watkins/portfolio-rank/pull/67))
- Cached leaderboard keeps its 5-minute max-age; email via Cloudflare Email Service ([#73](https://github.com/n8watkins/portfolio-rank/pull/73))
- Flux-1-schnell calls no longer send a seed ([#93](https://github.com/n8watkins/portfolio-rank/pull/93))
- Turnstile refuses on deployed Workers without a secret ([#104](https://github.com/n8watkins/portfolio-rank/pull/104))
- Account export and deletion include grades requested while signed in ([#111](https://github.com/n8watkins/portfolio-rank/pull/111))
- Sign everyone out once, restore undone removals weekly ([#114](https://github.com/n8watkins/portfolio-rank/pull/114))
- A grade that can't take screenshots shows its free checks instead of "couldn't grade" ([#119](https://github.com/n8watkins/portfolio-rank/pull/119))
- Each leaderboard view shows exactly one gold, one silver and one bronze ([#121](https://github.com/n8watkins/portfolio-rank/pull/121))
- The owner is emailed when a nightly run never starts or dies partway ([#153](https://github.com/n8watkins/portfolio-rank/pull/153))
- A Worker without its database URL says so instead of trying a local file ([#167](https://github.com/n8watkins/portfolio-rank/pull/167))
- The sitemap lists only graded portfolio profiles ([#169](https://github.com/n8watkins/portfolio-rank/pull/169))
- The owner is emailed before the GitHub dispatch token expires ([#170](https://github.com/n8watkins/portfolio-rank/pull/170))
- The checks and social links no longer move the page as they load ([#174](https://github.com/n8watkins/portfolio-rank/pull/174))
- Every table is in the schema, so staging and restores have them all ([#165](https://github.com/n8watkins/portfolio-rank/pull/165))
- One failing hourly task no longer skips the rest of the hour ([#166](https://github.com/n8watkins/portfolio-rank/pull/166))
- When Cloudflare asks you to tick its box, the grade waits for the tick ([#138](https://github.com/n8watkins/portfolio-rank/pull/138))
- Leaderboard rows show each site's icon, not a placeholder ([#200](https://github.com/n8watkins/portfolio-rank/pull/200))
- A full-screen app container is not an overlay; gate overlays are clicked ([#218](https://github.com/n8watkins/portfolio-rank/pull/218))
- Blocked pre-checks go to the browser, slow pages get time, screenshots retry ([#225](https://github.com/n8watkins/portfolio-rank/pull/225))
- Failed captures retry the next night, not two nights later ([#227](https://github.com/n8watkins/portfolio-rank/pull/227))

### Safer

- Rankings only count votes on the pairs PortfolioRank shows you, so nobody can vote their own site to the top.
- Practice votes can't be fished for, and claims can't overspend ([#58](https://github.com/n8watkins/portfolio-rank/pull/58))
- Claiming a portfolio now needs proof on the site itself (a link to your GitHub profile or the verification tag), so nobody else can claim or remove your portfolio.
- 30-day GitHub account age for votes and owner actions; admin by id; origin checks ([#109](https://github.com/n8watkins/portfolio-rank/pull/109))
- Removing a portfolio needs the meta tag, waits a day and can be undone ([#113](https://github.com/n8watkins/portfolio-rank/pull/113))
- Hiding a grade needs owner-only proof; a github.io site belongs to its account ([#128](https://github.com/n8watkins/portfolio-rank/pull/128))
- "use the free tier" only queues the grade, never calling Gemini on our key ([#159](https://github.com/n8watkins/portfolio-rank/pull/159))
- Test stand-ins work only in test runs and next dev ([#168](https://github.com/n8watkins/portfolio-rank/pull/168))
- The CSP refuses inline event handlers and plugins ([#173](https://github.com/n8watkins/portfolio-rank/pull/173))
- Sign out everywhere, and the admin's session lasts 12 hours ([#175](https://github.com/n8watkins/portfolio-rank/pull/175))
- Only someone who can deploy to a site can cancel its removal from PortfolioRank.

### Faster

- Screenshots load from our own domain with long caching, the main image first ([#61](https://github.com/n8watkins/portfolio-rank/pull/61))
- Public pages load from the edge cache, scanner probes get a plain 404 ([#101](https://github.com/n8watkins/portfolio-rank/pull/101))
- Profiles, the blog and share images stay cached at the edge for days ([#157](https://github.com/n8watkins/portfolio-rank/pull/157))
- Answer a signed-out session read before Next starts ([#156](https://github.com/n8watkins/portfolio-rank/pull/156))
- The edge cache keys profiles by site, ready for readable profile addresses ([#181](https://github.com/n8watkins/portfolio-rank/pull/181))
- Stay inside Turso and R2 free tiers to 50,000 portfolios ([#150](https://github.com/n8watkins/portfolio-rank/pull/150))
- Client navigation in the header and tab bar, one session read ([#135](https://github.com/n8watkins/portfolio-rank/pull/135))
- 404 file-like paths that are not routes before Next ([#228](https://github.com/n8watkins/portfolio-rank/pull/228))

