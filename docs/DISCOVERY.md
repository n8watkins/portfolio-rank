# Discovery

How PortfolioRank finds portfolios that are not on the community list yet, checks them for free, and lists the ones that clearly are portfolios, with anything unclear waiting for the owner.
The code is `pipeline/discovery/`, the memory is `lib/discovery/sites.mjs`, and the job is `.github/workflows/discover.yml`.
The design, the trial run and the open decisions are in [audits/discovery-pipeline.md](audits/discovery-pipeline.md).

## One run

`node pipeline/discovery/run.mjs` runs four stages.
Each stage reads only its own queue in `discovery_sites`, so a run can stop anywhere and the next one carries on.
There is no AI screen: the owner removed it on 2026-11-22, so Gemini is asked about a site once, when it is graded, and the code check and filter come first.
Rows an earlier run left in the old `screen` status stay there, inert: they were never screened, so they must not go ahead of sites people add, and nothing routes them or writes that status again.
To put them through this pipeline's code checks and filter by hand, set them back to `found` (`UPDATE discovery_sites SET status = 'found' WHERE status = 'screen'`, they still have their address); the next runs fetch each once, at `found` a run, and the ones that pass are routed like any new site.

1. **Sources.** Each source that is due reads from its watermark.
   Every address is normalized (`normalize.mjs`), checked against the list (`data/feed.json`, `additions.json`, `excluded.json`) and the seen-set (one primary-key read each), and new ones are written as `found`.
   Of one site's addresses read in the same run the first is written, and a later one only when it is nearer the home page.
   Only then does the watermark move, so a crash never skips anything.
2. **Recheck.** Dropped rows whose recheck date has come go back to `found`.
3. **Check.** Up to `found` rows a run, oldest first with is-a.dev names last (see "is-a.dev" below), are fetched once (robots.txt first, private addresses refused), run through the code checks (`check.mjs`) and the topic filter (`filter.mjs`), under the rules in "What counts" below.
   Each becomes `dropped` with a reason, or `pending` with its evidence (title, description, headings, 1,200 characters of text, link counts, the person's name, a way to contact), its field of work, its notes and its trial rules.
   Each site is kept once (`keepOnce` in `run.mjs`; `known.mjs` says what counts as one site).
   A host that several people share counts as one site until it is in `PATH_SIGNIFICANT` there, so only the first person found on it is kept.
   An address is dropped as `duplicate` when its site is on the list or was taken off it, when discovery already keeps the site at an address as near its home page or nearer, or when it only leads to an address that has a row of its own.
   One that leads to a new address moves there.
   Of one site's addresses checked in the same run, the one nearest its home page is kept.
   An address found in a later run that is nearer the home page than the one kept is kept too, and the listing takes the nearer one.
4. **Route** (`route.mjs`, off unless `DISCOVERY_HANDOFF=on`).
   Each `pending` row goes where "Joining the list" below says: clearly a portfolio becomes `approved`, anything unsure becomes `review` with a row on `/admin/review`.
   A run goes through every one of them, so unsure sites that wait for room in the review never hold up a clear one found after them.
   A site its verified owner removed is dropped for good (`owner_removed`); one whose removal is only held stays `pending`, since the owner may still cancel.
   A site added through `/add` (source `tools`) is never routed: the nightly capture measures it and the owner's OK lists it ([TOOLS.md](TOOLS.md)).
   Any other `pending` row with no evidence (an old row) goes back to `found`, so the code checks look at it first.

The listing itself is not part of the run: the daily upstream sync runs `pipeline/discovery/list.mjs`, which writes the cleared sites into `data/additions.json` with its data pull request.
The grader hand-off this replaced (2026-12-13) never ran in production; its `queued` and `graded` statuses are only read now.

## Joining the list

Owner, 2026-12-13: "discovery should just be automatic unless there's a question that it's a portfolio, which you can have some condition for; then it goes to me for review."
The condition is code, in `pipeline/discovery/confidence.mjs`, with its thresholds as named constants (no AI decides).

- **Clearly a portfolio** when the page has all four of: a person's name (see "How a name is read"), a role or technical words (`MIN_ROLE_WORDS`), work shown (at least `MIN_WORK_LINKS` project, demo or work link, a projects or work heading, or a resume), and a way to contact (an email link, a contact page or form, LinkedIn, a booking link, or contact words).
  And none of: product, company or school words, a blog title, one project's page (`/projects/<name>`), a demo or template's own page, an unclear field (`other`), or a thin page (fewer than `MIN_TEXT_CHARS` characters of text, or a page built only by scripts).
  A page the rule could not read (a bot checkpoint, or a language it cannot read) is never clear: it always goes to the owner.
  The site becomes `approved`, decided by `rule:discovery-clear`.
- **Anything else** gets a row on the owner's review page (`status_reviews`, batch `discovery`, group "Found by discovery, not clearly a portfolio") with the reasons it was unsure, at most `REVIEW_WAITING_MAX` waiting at once; the rest stay `pending` until he has decided some.
  "Add to the list" makes it `approved`, decided by him; "Leave it off" drops it as `not_portfolio`, and discovery never suggests it again.
  "Leave it off" can be taken back: Undo and then "Add to the list" make it `approved` after all, also when a run has dropped it meanwhile, and its name, notes and trial tag come back from the review row (`confirmedAfterAll` in `route.mjs`).
- **Listing** (`list.mjs`, in `sync-upstream.yml` after the owner's relists): every `approved` site goes into `data/additions.json` as `{ name, url, source: "discovery" }` and into `feed.json`, and its row becomes `listed` with the time.
  The sites the owner confirmed go first and are not capped; the rule's are listed oldest first with is-a.dev names last (owner, 2026-12-28), at most `AUTO_LIST_PER_DAY` (150) a Pacific day.
  The rule's listing is paused since 2026-12-21 (`AUTO_LISTING` in `confidence.mjs`): its sites stay `approved` and wait, and only the owner's confirmations are listed.
  A site its verified owner removed is never listed, whoever cleared it: it is dropped for good (`owner_removed`), and its open question on `/admin/review` is closed (`lib/reviews/owner-removed.mjs`).
  While a removal is on hold (a day in which it can still be cancelled) the site waits as it is, neither listed nor dropped, and its question stays open.
  The run's summary says how many sites were left out and how many wait, never which.
  From there it is like any listed site: the roster sync adds it, the nightly capture measures it, and its place starts from its code score; people's votes move it from there.
  A site an exclusion keeps out (`data/excluded.json`) is never listed and is dropped as `excluded`; one already on the list is marked `listed` without a new entry and uses no place in the day's pace.
  Discovery lists each site once, so both are looked up by site too: another address of it may have been listed, or taken off, while it waited.
  One whose site is on the list at another address is dropped as `duplicate`; one the owner confirmed waits instead, until the other address has left the list.
  Of one site's waiting addresses the nearest to its home page is listed, the owner's confirmation before the rule's.
  The community list can still bring a second address of a site discovery listed, because the feed build (`pipeline/build-feed.mjs`) compares addresses, not sites.
  One whose site was taken off at another address is dropped as `excluded`, unless the owner confirmed this very address and the person whose site it is did not ask for the removal.
  A `listed` site whose entry is missing from `additions.json` (a data pull request that never merged) is written again on the next run, unless it was taken off or is on the list at another address.

The pace: the nightly capture takes new sites first and re-captures 150 more, and the speed check warms 300 a day, so 150 new sites a day (owner, 2026-12-13) stays inside what they do now; the whole list was re-measured in one go on 2026-12-09.
At 150 a day the pilot's clear sites (about 2,300 of its 4,780, see "The pilot") take about two and a half weeks to list, oldest first.

Taking "Add to the list" back (`taken-back.mjs`, run by `list.mjs` before it lists anything): Undo works at any time, also before the site's first capture.
The next daily sync takes discovery's entry out of `additions.json` and `feed.json` and puts the site back in `review`, so it is off the list while the question waits; "Add to the list" lists it again.
When the owner has pressed "Leave it off" by then, the site is dropped as `not_portfolio` instead.
An entry with another `source`, or a site the community list has too, stays on the list.
`tests/discovery-undo.test.mjs` checks each of these.

## The trial

Owner, 2026-12-13: the wider technical field and the "no GitHub" change are "a specific change to the database ... a trial for the data that we can clean up later if the examples are poor".
Every kept site that needed one of that day's new rules carries a tag on its seen-set row: `trial = 'scope-2026-12'` and `trial_rules`, a JSON list of the rules that let it in (`filter.mjs` `trialRules`):

- `field:<name>`: its field is not software (design, management, video, motion_3d, data, qa, marketing, engineering or other);
- `work-link`: it passed on a work link (Behance, Vimeo, Dribbble and the like) with no GitHub or LinkedIn;
- `wider-words`: the page showed it is a portfolio only in the new work words (showreel, case studies, a role such as video editor);
- `unread-language`: the page is in a language whose words the rule cannot read, and was kept on a person's name in its title (it always goes to the owner's review).

A software site the earlier rules would have kept is not a trial site.
Not English and a template are never trial reasons: the owner made them notes outright, not part of the trial.
Trial sites join the list by the same rule as the rest and keep their tag.

The tag stays in the database for good, with the site's address, through every status (`pending`, `review`, `approved`, `listed`, `held`), so a listed trial site can always be found; only a drop clears it, or someone adding the site.
It is private: never on a public page, the share card or the public data files (`additions.json` says only `source: "discovery"`).
It shows on the owner's review page (the reason of a trial site's review row names its rules) and in the data copy for collaborators (`scripts/scrub-snapshot.mjs` keeps `trial` and `trial_rules`).

- **Report**: `node scripts/discovery-trial-report.mjs [--json]` compares the listed trial sites, by field, with the regular sites discovery listed: how many, code score (quartiles), tiers, people's votes and win rate, and how many went dead or were taken off; the whole list is the last row, for scale.
- **Cleanup**: `node scripts/discovery-trial-cleanup.mjs [--field video]` is a dry run that lists what it would do; `--write` does it, and never deletes anything.
  A listed trial site gets a "remove" row on `/admin/review` (batch `discovery-trial-cleanup`, group "Discovery trial site, cleaned up") applied at once through the same path as the owner's "Take off the list", so each has Undo there, and the health run's weekly export moves it to `excluded.json`.
  A trial site not listed yet (`pending`, `review`, `approved`) becomes `held`, and a waiting review row is closed.
  A site whose listing has not reached the database yet is reported and left alone; run it again after the next sync.
  `--restore --write` undoes the removals and puts held sites back to `approved`.

## What counts

The owner's rules of 2026-12-13, all in code (no AI decides):

- **Any technical work with a digital footprint the person is responsible for.**
  Software first, and also design, product and project management, video editing, motion and 3D, data, QA and the like.
  The words for each field are in `pipeline/discovery/scope.mjs`, and a kept site records its field (`software`, `design`, `management`, `video`, `motion_3d`, `data`, `qa`, `marketing`, `engineering`, `other`).
  Digital marketing (SEO, paid media, growth, conversion work) counts too, as a trial field (owner, 2026-12-13).
  Engineering beyond software (mechanical, electrical, civil, mechatronics, CAD) counts as well, also a trial field (owner, 2026-12-14).
  Round three of the rules (2026-12-14) also reads a "Work" or "Projects" menu as shown work, the site's own handle and names in Persian or Arabic script as a person's name, and drops a product's own page (an icon library, a template shop) whatever name its title reads as.
  IT administration (system administrator, help desk, endpoint management) counts as software, and so does AI agent and LLM work (agentic AI, AI agents, LLM apps, generative AI).
  Each field counts its own signals: a link to Behance, Dribbble, Vimeo, YouTube, ArtStation, Sketchfab, Kaggle, IMDb or Figma counts like a GitHub link, so a video editor or a designer is not marked down for having no GitHub.
- **Blogs on their own do not count.**
  A page whose title says blog (or newsletter, notes, writings and the like) and that shows no work (projects, case studies, a resume, a reel) is dropped as `not_portfolio` (`blog_only`).
  Photography, fashion, law and similar work stay out unless the page also names technical work.
- **Not English is a note, not a drop.**
  The page's language is kept, and whether it offers an English version: an `hreflang="en"` link, a link to an `/en` path, an `en.` subdomain or `?lang=en`, or a language switch that reads English or EN.
  "Projects", "Contact" and "Résumé" are read in the common languages too (Projetos, Contato, 项目, 联系, Kontakt, Lebenslauf and the like), in headings, the menu, links and the text.
  A page in Spanish, Portuguese, French, German, Italian, Indonesian, Turkish, Vietnamese, Polish, Czech, Russian, Chinese, Japanese, Korean or Arabic is judged by its words like an English page (`READ_LANGUAGES` in `check.mjs`), so a local business in one of them is dropped as it would be in English.
  A page in any other language is not dropped for having no portfolio words when its title holds a person's name: it goes to the owner's review.
  A person's name is also read in capitals ("SONG RUOHAN") and in Chinese characters or Hangul on their own at the start of a title or heading.
- **A "Documentation" menu item does not make a docs site.**
  A page with a person's name that shows work (projects, a resume) is never dropped as `docs`.
- **A page built by JavaScript is read as a browser draws it.**
  When the plain fetch sees almost nothing (under 600 characters, an empty app shell, or a default title over little text), the page is opened once more in a real browser (Chromium, through the nightly capture's renderer in `pipeline/render.mjs`) and judged on what it draws.
  A page the word rules would drop (`no_portfolio_words`, `no_person_signal`) is opened too when it has a script and under 200 characters of text, because the plain fetch read little more than its title.
  What the browser draws decides: a page that is not a portfolio then is dropped for good.
  At most `render` pages a run are opened, and one that takes longer than 60 seconds or loads more than 20 times is given up on ("Limits for one page").
  When no browser saw a page that scripts draw (the run's pages are used up, no browser, an error, a bot checkpoint the plain fetch did not meet), or it drew nothing at all, neither the word rules nor the topic filter drops it for good on its title: it is dropped as `empty` (`script_page_unread`) and looked at again.
  Every other page no browser saw keeps the plain fetch's verdict.
  A redirect written in the page (a refresh tag or a script) is followed the same way, and the page it ends on is judged: a site is kept at that address, a platform such as LinkedIn is dropped for good, and an address the browser cannot open is `empty` (one that only keeps it waiting counts as not seen, as above).
  A script can also show an address the server does not have (`/home` for the page at `/`), so on the same host the browser's address counts only when the server answers at it; else the site keeps the address the plain fetch ended on.
  On github.io a path can be a site of its own, so there the browser's address also counts when the server gives no clear answer (429, 5xx or none).
  Not covered: a redirect page with 200 characters of text or more that the word rules drop is not opened, and one that waits longer than about 15 seconds is judged as it stands.
  An error page at the end of a redirect is judged by its words, since the renderer gives the first page's status.
  An address on another host is kept without asking for it first.
  A project page on github.io whose script shows the address of its account's home page is taken for that page, if there is one.
- **A freelancer is not a company.**
  A page whose title names a person and says Portfolio or Freelance is not marked a product for "clients" or "let's work together".
  A page with no person's name and company words ("our team", "we build", "agency", and the same in Spanish, Portuguese, German, French and Italian) is dropped as `not_portfolio` (`company_no_person`), and menu words in those languages are never read as a name.
- **A bot checkpoint goes to the owner.**
  A page hidden behind Vercel's or Cloudflare's bot checkpoint cannot be read by code, so it is kept with nothing but its address and always goes to the owner's review ("discovery could not read the page"); he opens it to judge.
  A plain refusal (403 or 429 with no checkpoint) is still `blocked`, looked at again later, and a robots.txt refusal is always respected.
- **A template is a note, not a drop** ("not that big of a deal ... not necessarily reliable").
  The template credit on the page (`page:<name>`), "template" in the address (`address`, a template's own demo site), the repo README's fork or theme credit (`readme`), or "template" in the repo's description or topics (`repo`) is kept as the note.
  Demo text left in (lorem ipsum, "John Doe", "your name here", a `name.example` or `@example.com` address) is an unfinished page, dropped as `empty` and looked at again later.

The notes are kept on the site's seen-set row (`notes`, JSON) while the site is waiting, cleared or listed, and cleared when it is dropped.
They are private: nothing public shows them yet.

### How a name is read

The name becomes the title of the list entry when a site is approved, so a wrong name is worse than none.
A page whose name is not sure is read as having none, and its site goes to the owner's review ("no person's name").
`pageOwner` in `pipeline/discovery/name.mjs` reads it by code from the title, the preview title, the headings, the first words, the description, the address and the copyright line.

- **What can be a name:** two to five words with a capital, such as "Mira Tanaka" or "Ana de la Cruz Rojas", with their hyphens, apostrophes, accents and initials.
  A word that is a role, a subject, a technology, or part of a page or a slogan is never part of one, in English and in the common languages ("Theme Maker", "Marine Geology", "Privacy Policy", "Meine Projekte").
  Some of those words are names as well ("Dev", "Will", "Grant") and count beside a word that is only a name.
  Neither is a place ("Engineer in San Diego"), nor the words in front of "Studio", "Technologies" or "Ltd", unless the page introduces its owner by them.
- **Other scripts:** Cyrillic and Greek have capitals and follow the same rules.
  Two or three Chinese or Korean characters count like a full name when they start with a common family name.
  Without one, and for two to four words in Hebrew, Arabic, Persian, Hindi, Bengali, Tamil, Thai or Georgian, nothing in the letters says that it is a name.
  Such words count when the page introduces its owner by them, when the description opens with them as somebody's ("晓晓的个人主页"), or when a second place has them and the page says "portfolio" or a trade.
- **What is taken off first:** a greeting or an introduction ("Hi, I'm", "Ich bin"), "portfolio" and words like it, also in front ("Portafolio Profesional de"), what the page is to its owner ("Nilo's Corner", "Mira Tanaka Pages"), the ending of an address ("Nilo.dev"), and a nickname in quotes or brackets.
- **One place is enough** for an introduction in a heading or the first words ("Hi, I'm Mira", and the same in about twenty other languages), where the name ends with its line, and for a full name the title starts with ("Mira Tanaka | Maps").
  When the title's name could be a product or a slogan (four words or more, one word and initials, four Chinese characters, or a word with another meaning), the title has to say a role or "portfolio" too, or three places have to give the name.
  One that starts like a phrase ("Meet Tanaka", "My Tanaka") needs an introduction, the address or the copyright line.
- **The main heading** is enough when the title names nobody ("Portfolio", "Software Engineer in Porto", "Vite App") or only one word beside a role ("Lantern | Portfolio"), when the address has a word of the name with four letters or more, or when the description or the end of the page repeats it.
- **Anywhere else a second place has to give the name too:** an introduction, the other one of title and heading, the address or the copyright line.
  That goes for a later part of the title, which a description with the name backs as well when the title says a role, and for a name among other words.
  In the page's first words only the address counts, because two capitalised words there are usually the menu.
- **One word** ("Nilo") counts when the page introduces its owner by it, or when the title says a role, "portfolio" or whose page it is and the address has the word.
  As the title's first word it can be in the description, the copyright line or the end of the page instead.
  When the description starts with a full name that begins with the word, or a heading is one, that is the name.
- **Small letters and digits** ("mira tanaka", "nilo04") count only when the address has them, and the name is kept with capitals.
- **The longest form counts:** "Mira Aiko Tanaka-Rojas" in the title stays whole when the heading says "Mira Tanaka".
- **Two names:** a full name the page introduces its owner by beats one in the title that nothing else repeats ("Copper Lantern | Web apps").
  If the title says a role as well, a third place decides between the two, or the page has no name.
  A brand or a project in the title also gives way to a full name that two other places give: the heading or an introduction anywhere on the page, the start of the description, the copyright line, the address.
  The copyright line and the address are not enough together, because the next link of a footer can run into the name.

A looser reading, `namesSomeone`, only helps decide which pages are kept.
It takes two capitalised words in the title or the main heading, one word at the start of a title with a role or "portfolio" ("Nilo | Engineer"), or one after an introduction ("Hi, I'm Nilo").
A page where it sees a name and `pageOwner` is not sure of one (`nameUnsure`) is not dropped for having no person, and is never clear by itself.

On the 443 pages of the is-a.dev sample of 2026-12-24, 21 of the 213 that passed had a wrong name before these rules.
With them 19 of the 21 are right and two are empty, and no page lost a right name.
On 2026-12-30 the rules were measured again on the 1,723 sites that were approved or listed, and 25 more pages got a name, 15 a better one, 4 lost a wrong one, and none lost a right one.

A site that was checked before a change to these rules keeps the name it has until it is checked again, also when it is approved and listed later.
Set its row back to `found` for that (not one added through `/add`, which has its own path).
A wrong name that is already on the list is corrected in `data/additions.json`, and the daily sync brings it to the site.

## Sources

| Key | What | Every | Cursor |
|---|---|---|---|
| `github:portfolio`, `github:portfolio-website`, `github:personal-website`, `github:developer-portfolio` | Repos with the topic and a website set; a github.io site becomes the owner's own domain when the profile names one | 7 days | Creation days read: forward to yesterday, then `backMonths` older months a run, back to 2012 |
| `hn:comments` | Comments sharing "my portfolio", "personal website" | 7 days | Comment time |
| `hn:hired` | "Ask HN: Who wants to be hired?" top-level posts | 7 days | Post time, plus `hnBackThreads` older threads a run |
| `hn:share` | "Ask HN: Share your personal site" threads | 30 days | Threads done, `hnShareThreads` a run |
| `personalsites` | xdesro/personalsit.es, one file per site | 7 days | Commit; only files added since |
| `uses` | wesbos/awesome-uses (uses.tech) | 7 days | Commit; only entries added since |
| `is-a-dev` | is-a-dev/register, one file per name; `jane.json` is `jane.is-a.dev` | 1 day | Commit; only names added since |

A Hacker News post gives at most two links, reduced to the site's home page, and a host three or more people posted is a library or a product, so it is dropped without a fetch.
emmabostian/developer-portfolios is not a discovery source: `sync-upstream.yml` already lists everything it merges.
Reddit, Lobsters and design showcases are left out on purpose: their terms or robots rules say no.

### is-a.dev

- Only file names are used, never the files: they can hold people's contact details.
- Names that start with `_` (service records) and names with a dot in them (`blog.jane`) are skipped.
- It is read daily because GitHub compares at most 300 files: a week of changes there was past that in each week checked, and a day's was under it on 83 of the 90 days to 2026-12-23.
  At 300 files or more, or when the last commit read is gone, the whole folder is read again and the seen-set skips the old names.
- If GitHub says the file tree is cut short, the source stops with an error and its cursor stays.
- **The first read**, measured on 2026-12-24 with that day's folder on a local database: 14,050 names, 42 already on our list or taken off it, 14,008 added.
  That is 28,018 writes (14,008 rows, as many index entries, and 2 for the cursor), 0.3% of Turso Free's 10 million a month, and 2.5 MB.
  So it is not split.

**Order in the queue: last** (owner, 2026-12-24).
A run checks every other source's sites first, oldest first, and is-a.dev names fill only the places left of its `found` (600) pages (`foundRows` in `run.mjs`).
Without this, anything another source finds after the first read would wait behind 14,008 names, about 23 runs.
About 63% of the names pass the checks, and the rule clears 43% (a sample of 500, 2026-12-24).
In the pilot 71% of the sites from GitHub topics and 46% of those from Hacker News comments passed the checks, under older rules, so this is only a rough comparison.
The 15,800 or so already waiting take about 27 runs, and whatever the other sources find meanwhile goes first too, so the first is-a.dev names are checked after about 27 runs at the earliest.
The cost: is-a.dev waits for as long as the others fill every run; if that lasts, keep it 100 places a run.
The run's summary says how many of the `found` sites are is-a.dev names.
A site keeps the source that found it first, so an is-a.dev address that another source finds later, or that another site leads to, still waits with the is-a.dev names.
The listing has the same order (owner, 2026-12-28): the sites the rule cleared from other sources take the day's places first, oldest first, and is-a.dev names the places left.
A site has another source's place only when that source's own row for it, at another address, was cleared too; the ones the owner confirmed are listed at once, whatever their source.
Only the owner's review has no such order: names that passed wait for it by the date they were found, like any other site.

## The seen-set

One row per normalized address, keyed by the first 64 bits of its SHA-256 (see `lib/discovery/sites.mjs`).

| Status | Means | Keeps the address |
|---|---|---|
| `found` | Collected, waiting for the fetch | Yes |
| `screen` | Only in old rows: waited for the removed AI screen; inert, never handed off, never written again (see above) | Yes |
| `pending` | Passed the free checks, waiting for the route; or added through `/add`, which the route leaves to its own path | Yes |
| `review` | Waiting for the owner on `/admin/review` | Yes |
| `approved` | Cleared, by the rule or the owner, waiting for its day's place on the list | Yes |
| `listed` | In `data/additions.json` | Yes, for good |
| `held` | Held back from the list by the trial's cleanup; `--restore` clears it again | Yes |
| `queued`, `graded` | Only in old rows of the retired grader hand-off | Yes |
| `dropped` | Left out, with a reason | Yes since 2026-12-14, except the old address of a site that moved; before that only for `dead`, `empty`, `parked`, `blocked` and `unsure` |

This is how discovery remembers what it checked: a site found again by any source is one primary-key read and is never fetched again, unless its reason is one that is rechecked or someone adds the site ([TOOLS.md](TOOLS.md) "What happens to an added site").
A rechecked reason comes back after 90 days (dead, empty, parked), 30 (blocked) or 180 (unsure), each wait longer than the last, and after its third failure it is not looked at again.
`not_portfolio`, `owner_removed` and `excluded` are final for discovery; a site a rule dropped as `not_portfolio` still becomes an added site when someone adds it.
Every dropped row keeps its address (owner, 2026-12-14: "we should know we dropped it so if we see it again we don't have to waste time regrading it, unless someone wants us to manually check it"): a site seen again is skipped by its hash, and the owner can see what was dropped and reopen one by hand.
Only the old address of a site that moved keeps no address: the row at the address it led to holds the site.
`template` and `not_english` are retired reasons: since 2026-12-13 they are notes on a kept site, `settle` refuses to write them, and rows dropped for them earlier keep only their hash.
A kept site's notes (see "What counts") are in the row's `notes` column; its trial tag in `trial` and `trial_rules`; the page's name in `name`; who cleared it in `decided_by` (`rule:discovery-clear` or the owner); and when it was listed in `listed_at`.
These columns are added by `lib/schema.mjs` at deploy and by `ensureDiscoveryTables` before a run, a listing or an import.
`discovery_work` holds a row's working data (its repo, then its evidence; older rows may also hold the removed screen's answer) and is deleted when the row is dropped.
`discovery_sources` holds one watermark per source.

## Caps

`DISCOVERY_CAPS` (a repository variable, JSON) changes any default in `pipeline/discovery/run.mjs` `DEFAULT_CAPS`; a manual run can pass its own.
A key that is not a cap (the removed `screenRequests`, for one) is ignored.

| Cap | Default | What it limits |
|---|---:|---|
| `found` | 600 | Pages fetched and checked a run |
| `perSource` | 3,000 | Repos one GitHub topic reads before it stops opening windows |
| `backMonths` | 2 | Older GitHub months a topic reads a run |
| `hnBackThreads`, `hnShareThreads` | 1, 1 | Older Hacker News threads a run |
| `recheck` | 200 | Rechecks reopened a run |
| `render` | 200 | Pages opened in a real browser a run because a plain fetch saw almost nothing: about 182 in a run of 600 is-a.dev names (by a sample of 2026-12-24), not known for the other sources; 200 take about 6 minutes of the job's 90, 25 at the very most |
| `reviewWaiting` | 25 (`REVIEW_WAITING_MAX`) | Discovery rows waiting for the owner on `/admin/review` at once |

The day's pace of listing, `AUTO_LIST_PER_DAY` (150), is a constant in `confidence.mjs`, not a cap: the listing runs in the daily sync, not in this job.
The retired hand-off's caps (`handoffPerDay`, `handoffWaiting`, `handoffReserve`) are ignored if an old `DISCOVERY_CAPS` still has them.

## Limits for one page

These are constants in the code, not caps.

- **Plain fetch**: a request for a page or its robots.txt has a time limit of 10 seconds, and at most 1.5 MB of the page and 200 KB of the robots.txt are read (`pipeline/discovery/check.mjs`).
- **Reading**: each part of a page is read once, whether a plain fetch or the browser brought it (`pipeline/page-parts.mjs`).
- **Real browser**: a page has a time limit of 60 seconds (`cappedRenderer` in `pipeline/discovery/run.mjs`) and may load 20 times (`MAX_PAGE_LOADS` in `pipeline/render.mjs`).
  A server's redirects belong to one load; the frames in a page and an address changed in place are no loads.
  A page that passes either limit is closed at once and counts as one no browser saw.
  The health check, the measuring of a page before its grade (`pipeline/evidence.mjs`) and the AI grade use the same renderer, so the limit of loads holds for them too.
  The health check calls such a page inconclusive.

## Switches and target

All three are repository variables the owner set on 2026-12-14: the schedule and the hand-off are `on`, and the target is `production`.
A run still starts every day, but it has written nothing since the week in `lib/discovery/trial-week.mjs` ended on 2026-12-20 (see "The trial week").

- `DISCOVERY_SCHEDULE`: `on` lets the daily schedule (22:00 UTC) run.
  Without it nothing runs unless someone starts the workflow by hand.
- `DISCOVERY_TARGET`: `production` points the job at the production database; without it the job stops at its first step and writes nothing, since staging was removed on 2026-11-22.
- `DISCOVERY_HANDOFF`: `on` routes the sites that pass: clear ones are cleared for the list, unsure ones go to the owner's review page.
  Without it nothing is cleared, so the daily sync's listing step has nothing to list.

### The decision log

Every decision discovery makes on its own is kept in `discovery_decisions` (owner, 2026-12-14: "keeping track of all things we put through discovering whether it passes or not or goes to review"): a site a rule cleared for the list (`listed`), dropped (`dropped`, with its reason) or sent to the owner's review (`review`, with the rule's reasons), with its address and the time.
The owner's own review decisions are not logged there; `lib/discovery/decisions.mjs` reads them from `status_reviews` (approved, rejected, still waiting, or closed without an answer because somebody added the site or the trial's cleanup held it back).

### The trial week

Discovery runs for one week at a time, set in `lib/discovery/trial-week.mjs` (`DISCOVERY_WEEK`, the one place the dates live): the first was 2026-12-14 through 2026-12-20, seven daily runs.
After its last day a production run writes nothing (`pipeline/discovery/run.mjs`), whatever the switches say.
From 00:00 UTC on the second day after it, the hourly Worker task "discovery week end" (`worker/discovery-trial.ts`, `pipeline/discovery/trial-end.mjs`) emails the owner once that discovery is switched off, with every site of the week in four lists (added: listed on its own or approved by the owner; removed: rejected by the owner; dropped, by reason; still waiting for the owner's review; and one more, only when there is any, for those closed without an answer) and the same as a CSV attachment; `discovery_week_reports` records that it went out.
To run discovery again, set a new week there and release.
The owner follows the week day by day at `/admin/discovery` (`lib/discovery/week-days.mjs`): each run's sites, listed, dropped or sent to review, with his answers and whether each listed site is on the site yet.
`scripts/discovery-decisions.mjs` lists them for a window (`--since`, `--until`, `--json FILE`), the latest decision per site, so the owner can check them after the trial week (owner, 2026-12-14); `confirmed` holds his later verdict.
The site as it was before discovery first ran in production is the nightly backup of 2026-12-13 (`backups/portfoliorank-2026-12-13.json.gz` in the backup bucket).

## The pilot

`scripts/discovery-import.mjs <pilot folder>` imports the pilot of 2026-11-12 once: its 10,000 checked sites and the GitHub rows that did not fit its cap (as `found`).
Each checked site is judged again under "What counts" (`pilotVerdict`), from what the pilot kept of its page, with the pipeline's own filter: a site the rules keep is `found`, so this pipeline fetches and checks it once more before it is routed, and the rest are dropped with their reason.
On the pilot's 10,000 checked sites that gives 4,780 `found` (the recount of 2026-12-13 counted 4,784), plus the GitHub rows the pilot never checked; run it with `--dry-run` to see the counts without writing.
Of those 4,780, the joining rule would list about 2,300 (48%) by itself and send about 2,470 to the owner, by an estimate from the 300 characters of text the pilot kept; the most common question is no way to contact found in that text (1,749), which the full page usually answers, so the real share listed by itself is higher (see the dry run below).
An import made before 2026-11-22 wrote the pilot's kept sites as `screen`, which stay inert.
It sets `github:portfolio` and `hn:comments` to where the pilot stopped.
The import ran against production on 2026-12-13, and the 3,277 sites it dropped as not a portfolio were reopened there the same day, to be judged again by the current rules (`scripts/discovery-recheck-pilot.mjs`).

## A dry run on a local database

`scripts/discovery-dry-run.mjs <pilot folder> --db <file> [--sample N] [--offset 0.5] [--dropped] [--caps <json>] [--no-browser]` checks a sample of the pilot's sites (with `--offset 0.5`, a second sample with none of the first's sites; with `--dropped`, every site the pilot import dropped as not a portfolio) against a local SQLite file, never production: it refuses to start when `TURSO_DATABASE_URL` is set.
It fetches each page for real, runs the code checks, the filter and the route, writes the outcomes to the local file, and prints the counts by outcome, field and note, and how many would be listed by the rule and how many would wait for the owner.
It opens pages a plain fetch can't read in a real browser, up to the `render` cap, as production does; `--caps '{"render":900}'` changes a cap for the run, and `--no-browser` leaves the browser out.
It never lists anything: listing is `list.mjs`, in the daily sync.
Run it twice on the same file: the second run reads the same addresses and the seen-set skips every one it checked (only rechecked reasons come back, and only once their date has come).

## Tests

`tests/discovery.test.mjs`: normalize, the seen-check, settle and rechecks, the filter on fixtures for each field (developer, video editor, motion designer, project manager, designer, data analyst, QA, a Spanish page, a blog, a photographer), the code checks (templates as notes, a video editor with only a Vimeo, the English-version signals), the notes kept through the route and the retired reasons refused, the notes column added to an older table, the sources' planning, is-a.dev with a stand-in GitHub (first read, names added since, 300 files or more, a tree cut short, skipped names) and its names checked last (and counted in the run's summary), the watermark, old screen rows staying inert, the pilot import's verdicts, and one whole run with stand-ins for every source and page.

`tests/discovery-listing.test.mjs`: the joining rule (each signal on its own), the trial tag (which sites get it, and that it survives the route and the listing and stays out of the public files), the route (clear, unsure with reasons, the review queue's size, the owner's decisions, `/add` rows left alone, a clear site behind many unsure ones), the listing (the owner's first, the day's pace, oldest first, is-a.dev names last, each site once, exclusions by site and the owner's word for one address, a lost entry written again), the review page's words for a discovery row, the trial report, and the cleanup (dry run, removal through the review queue with Undo, held rows, restore).
`tests/discovery-known.test.mjs`: when an address is a site we already have, however it is spelled, and one site found under several addresses kept once: whichever is checked first, its home page before its other pages, across runs, after a run stopped halfway through a move, and when it was listed or taken off while it waited.
`tests/owner-same-site.test.mjs` checks that the route drops a site its owner removed and waits on a held one.
`tests/review-answers.test.mjs` checks the owner's answers where they cross something else: a site its verified owner removed, or asked to remove, while it waited, and an answer changed after a run had read the first.

The limits for one page: `tests/page-parts.test.mjs` checks that each part of a page is found where its pattern finds it, on pages put together at random, that the checks read what they always read, and that each part is read once.
`tests/discovery.test.mjs` checks the 60 seconds, the 20 loads and that a page given up on is closed, with a stand-in browser, and `tests/reading-finished-page.test.mjs` checks the limit of loads in a real one.
