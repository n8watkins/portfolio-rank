# Discovery

How PortfolioRank finds portfolios that are not on the community list yet, checks them for free, and hands the good ones to the grader.
The code is `pipeline/discovery/`, the memory is `lib/discovery/sites.mjs`, and the job is `.github/workflows/discover.yml`.
The design, the trial run and the open decisions are in [audits/discovery-pipeline.md](audits/discovery-pipeline.md).

## One run

`node pipeline/discovery/run.mjs` runs four stages.
Each stage reads only its own queue in `discovery_sites`, so a run can stop anywhere and the next one carries on.
There is no AI screen: the owner removed it on 2026-11-22, so Gemini is asked about a site once, when it is graded, and the code check and filter come first.
Rows an earlier run left in the old `screen` status stay there, inert: they were never screened, so they must not go ahead of sites people add, and nothing hands them off or writes that status again.
To put them through this pipeline's code checks and filter by hand, set them back to `found` (`UPDATE discovery_sites SET status = 'found' WHERE status = 'screen'`, they still have their address); the next runs fetch each once, at `found` a run, and the ones that pass wait for the hand-off like any new site.

1. **Sources.** Each source that is due reads from its watermark.
   Every address is normalized (`normalize.mjs`), checked against the list (`data/feed.json`, `additions.json`, `excluded.json`) and the seen-set (one primary-key read each), and new ones are written as `found`.
   Only then does the watermark move, so a crash never skips anything.
2. **Recheck.** Dropped rows whose recheck date has come go back to `found`.
3. **Check.** Up to `found` rows a run are fetched once (robots.txt first, private addresses refused), run through the code checks (`check.mjs`) and the topic filter (`filter.mjs`), under the rules in "What counts" below.
   Each becomes `dropped` with a reason, or `pending` with its evidence (title, description, headings, 1,200 characters of text, link counts), its field of work and its notes.
4. **Hand-off** (`handoff.mjs`, off unless `DISCOVERY_HANDOFF=on`).
   `pending` rows become waiting jobs in the grader's queue (`grade_jobs`, visitor `discovery`), at most `handoffPerDay` a day, at most `handoffWaiting` waiting at once, and never while today's grading share has fewer than `handoffReserve` places left.
   People's waiting requests always start first, and discovery's jobs don't count against people's waiting line.
   Finished grades come back as `graded`, or `dropped` when the grade says it is not a portfolio.

## What counts

The owner's rules of 2026-12-13, all in code (no AI decides):

- **Any technical work with a digital footprint the person is responsible for.**
  Software first, and also design, product and project management, video editing, motion and 3D, data, QA and the like.
  The words for each field are in `pipeline/discovery/scope.mjs`, and a kept site records its field (`software`, `design`, `management`, `video`, `motion_3d`, `data`, `qa`, `other`).
  Each field counts its own signals: a link to Behance, Dribbble, Vimeo, YouTube, ArtStation, Sketchfab, Kaggle, IMDb or Figma counts like a GitHub link, so a video editor or a designer is not marked down for having no GitHub.
- **Blogs on their own do not count.**
  A page whose title says blog (or newsletter, notes, writings and the like) and that shows no work (projects, case studies, a resume, a reel) is dropped as `not_portfolio` (`blog_only`).
  Photography, fashion, law and similar work stay out unless the page also names technical work.
- **Not English is a note, not a drop.**
  The page's language is kept, and whether it offers an English version: an `hreflang="en"` link, a link to an `/en` path, an `en.` subdomain or `?lang=en`, or a language switch that reads English or EN.
- **A template is a note, not a drop** ("not that big of a deal ... not necessarily reliable").
  The template credit on the page (`page:<name>`), "template" in the address (`address`, a template's own demo site), the repo README's fork or theme credit (`readme`), or "template" in the repo's description or topics (`repo`) is kept as the note.
  Demo text left in (lorem ipsum, "John Doe", "your name here") is an unfinished page, dropped as `empty` and looked at again later.

The notes are kept on the site's seen-set row (`notes`, JSON) while the site is waiting, handed off or graded, and cleared when it is dropped.
They are private: nothing public shows them yet, and the grade job's public text does not carry them.

## Sources

| Key | What | Every | Cursor |
|---|---|---|---|
| `github:portfolio`, `github:portfolio-website`, `github:personal-website`, `github:developer-portfolio` | Repos with the topic and a website set; a github.io site becomes the owner's own domain when the profile names one | 7 days | Creation days read: forward to yesterday, then `backMonths` older months a run, back to 2012 |
| `hn:comments` | Comments sharing "my portfolio", "personal website" | 7 days | Comment time |
| `hn:hired` | "Ask HN: Who wants to be hired?" top-level posts | 7 days | Post time, plus `hnBackThreads` older threads a run |
| `hn:share` | "Ask HN: Share your personal site" threads | 30 days | Threads done, `hnShareThreads` a run |
| `personalsites` | xdesro/personalsit.es, one file per site | 7 days | Commit; only files added since |
| `uses` | wesbos/awesome-uses (uses.tech) | 7 days | Commit; only entries added since |

A Hacker News post gives at most two links, reduced to the site's home page, and a host three or more people posted is a library or a product, so it is dropped without a fetch.
emmabostian/developer-portfolios is not a discovery source: `sync-upstream.yml` already lists everything it merges.
Reddit, Lobsters and design showcases are left out on purpose: their terms or robots rules say no.

## The seen-set

One row per normalized address, keyed by the first 64 bits of its SHA-256 (see `lib/discovery/sites.mjs`).

| Status | Means | Keeps the address |
|---|---|---|
| `found` | Collected, waiting for the fetch | Yes |
| `screen` | Only in old rows: waited for the removed AI screen; inert, never handed off, never written again (see above) | Yes |
| `pending` | Waiting to be graded (passed the free checks, or added by the free tools) | Yes |
| `queued` | Handed to the grader | Yes |
| `graded` | Graded | Yes |
| `dropped` | Left out, with a reason | Only for `dead`, `empty`, `parked`, `blocked`, `unsure` |

This is how discovery remembers what it checked: a site found again by any source, or by the free tools, is one primary-key read and is never fetched again, unless its reason is one that is rechecked.
A rechecked reason comes back after 90 days (dead, empty, parked), 30 (blocked) or 180 (unsure), each wait longer than the last, and its third failure forgets the address.
`not_portfolio`, `duplicate` and `owner_removed` keep only the hash, the reason and the dates.
`template` and `not_english` are retired reasons: since 2026-12-13 they are notes on a kept site, `settle` refuses to write them, and rows dropped for them earlier keep only their hash.
A kept site's notes (see "What counts") are in the row's `notes` column, added by `lib/schema.mjs` at deploy and by `ensureDiscoveryTables` before a run or an import.
`discovery_work` holds a row's working data (its repo, then its evidence; older rows may also hold the removed screen's answer) and is deleted when the row leaves the queues.
`discovery_sources` holds one watermark per source, and the hand-off's count for the day.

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
| `handoffPerDay` | 10 | Sites handed to the grader a quota day |
| `handoffWaiting` | 10 | Discovery jobs waiting in the grader's queue at once |
| `handoffReserve` | 40 | Places in today's grading share always left for people |

## Switches and target

- `DISCOVERY_SCHEDULE`: `on` lets the daily schedule (22:00 UTC) run. Off until the owner turns it on: until then nothing runs unless someone starts the workflow by hand.
- `DISCOVERY_TARGET`: `production` points the job at the production database; without it (the default) the job stops at its first step and writes nothing, since staging was removed on 2026-11-22.
- `DISCOVERY_HANDOFF`: `on` hands sites to the grader. Off until the owner turns it on.

## The pilot

`scripts/discovery-import.mjs <pilot folder>` imports the pilot of 2026-11-12 once: its 10,000 checked sites and the GitHub rows that did not fit its cap (as `found`).
Each checked site is judged again under "What counts" (`pilotVerdict`), from what the pilot kept of its page, with the pipeline's own filter: a site the rules keep is `found`, so this pipeline fetches and checks it once more before it can wait for grading, and the rest are dropped with their reason.
On the pilot's 10,000 checked sites that gives 4,780 `found` (the recount of 2026-12-13 counted 4,784), plus the GitHub rows the pilot never checked; run it with `--dry-run` to see the counts without writing.
An import made before 2026-11-22 wrote the pilot's kept sites as `screen`, which stay inert.
It sets `github:portfolio` and `hn:comments` to where the pilot stopped.
The import has not been run against production; that waits for the owner.

## A dry run on a local database

`scripts/discovery-dry-run.mjs <pilot folder> --db <file> [--sample N]` checks a sample of the pilot's sites against a local SQLite file, never production: it refuses to start when `TURSO_DATABASE_URL` is set.
It fetches each page for real, runs the code checks and the filter, writes the outcomes to the local seen-set, and prints the counts by outcome, field and note.
Run it twice on the same file: the second run reads the same addresses and the seen-set skips every one it checked (only rechecked reasons come back, and only once their date has come).

## Tests

`tests/discovery.test.mjs`: normalize, the seen-check, settle and rechecks, the filter on fixtures for each field (developer, video editor, motion designer, project manager, designer, data analyst, QA, a Spanish page, a blog, a photographer), the code checks (templates as notes, a video editor with only a Vimeo, the English-version signals), the notes kept through the hand-off and the retired reasons refused, the notes column added to an older table, the sources' planning, the watermark, old screen rows staying inert, the hand-off, the pilot import's verdicts, and one whole run with stand-ins for every source and page.
