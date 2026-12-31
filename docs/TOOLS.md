# Free tools

The free tools check any portfolio address without an account.
They are built and on; with the switch off, every page and API answers 404 until the Worker variable `TOOLS_ENABLED` is `"true"` (`wrangler.jsonc`; on in production since v0.28.0, 2026-12-13).

| Tool | Page | API | Saved under |
| --- | --- | --- | --- |
| All of them in one run | `/tools` | the three below, in turn | - |
| Speed and Lighthouse check | `/tools/speed` | `POST /api/tools/speed` | `psi:<url>` (mobile), `psi-desktop:<url>` |
| Share preview checker | `/tools/share-preview` | `POST /api/tools/share-preview` | `share:<url>` |
| Portfolio checklist | `/tools/portfolio-checklist` | `POST /api/tools/checklist` | `grader:quick:<site key>` |

Every API takes `{ url, turnstileToken, fresh? }` and answers `{ url, listed, profile?, <result>, discovery }`; the routes' comments list the errors.
`lib/tools/keys.ts` holds the cache keys.
Where the tools appear in the site (their own pages, the grade flow, the profile) is still an owner decision; the engines, saved results and APIs above are the same either way.

## No throwaway results

Every run is saved where the rest of the site already reads it, so a check is never wasted.

- **A listed portfolio** (its address matches one on the list by host and path, ignoring `www`, the scheme and a trailing slash) is saved under its listed address.
  Lighthouse mobile is `psi:<url>`, the key `/api/psi` and the profile read, so a check refreshes the profile.
  The checklist is the grader's own free-checks record, so a grade asked for the same day reuses it.
- **Any other site** that loads is saved the same way and added to the discovery seen-set as `pending`, source `tools` (below).
  There is no opt-in box (owner, 2026-11-12): one line under the button says it, and so does the privacy policy draft (`docs/legal/privacy.md`, "If you check a site with the free tools").
  A pending site is never on PortfolioRank's lists or in search engines; with `TOOLS_ENABLED` on, its profile opens for anyone with the link (unlisted, "noindex").
- A failed run is never saved, so it can't replace a good result.

A result younger than a day is reused for anyone who checks the same address, at no cost.
"Check again" sends `fresh: true`: the tool measures again now (counted against the caps), saves over the old result, and so clears whatever was fixed.

## "To improve"

`lib/tools/improve.ts` derives a site's failed or weak items from those saved results: failed checklist items, share-card fixes, and Lighthouse categories under the line (performance under 50, the others under 90 on mobile).
Each item links to the tool that explains it and tests it again, with the address filled in.
It is computed when read (one query for the three keys), so re-running a tool clears an item; nothing is stored or emailed for it.
Where the list is shown (a signed-in owner's profile, the report card) waits on the owner's decision about placement.

## Guards: the tools never cost money

- **Switch:** `TOOLS_ENABLED`.
- **Same origin** and a public address only (`lib/grader/url.mjs` normalizeGradeUrl: http or https, standard ports, no IP literals or private names); every fetch goes through `safeFetch` (redirects re-checked, bodies capped, time limits) and the Worker's `global_fetch_strictly_public`.
- **Attempts:** 40 an hour per visitor and 120 per network, counted before anything else (`rate_limits`).
- **Turnstile** on every request, action `tools` (`lib/turnstile.ts`; fails closed on the deployed Workers).
  When Cloudflare shows its checkbox, the form waits for the tick and says so.
- **Daily caps** (`lib/tools/caps.mjs`), reserved in `grade_caps` before a run, all or none, reset at midnight Pacific with Google's quota.
  Past any cap the request is refused, never queued; a result already saved can still be read.
  `TOOLS_CAPS` (JSON, e.g. `{"speed":{"site":100}}`) can only lower them.

| Tool | Per visitor | Per network | Per IPv6 /48 | Site-wide |
| --- | --- | --- | --- | --- |
| Speed (2 PageSpeed runs each) | 10 | 20 | 40 | 250 checks = 500 PageSpeed runs |
| Share preview and checklist (one page fetch, plus the share image or up to 8 project links) | 30 | 60 | 120 | 3,000 |

PageSpeed's free quota is 25,000 runs a day on `PSI_API_KEY`, a key in a Google project with no billing account, so going over stops it instead of charging.
The tools take at most 500 of those; the rest stays for the nightly pipeline.
Keyless PageSpeed has a quota of zero today, so a Worker without the key answers "couldn't check" for every run.
No tool calls Gemini.

## Adding a site: is it really there?

`POST /api/add` (owner, 2026-11-13) first dedupes: an address on the list answers `{ already: "listed" }`, and one added before or about to join the list `{ already: "added" }`, each with its profile, and nothing runs.
An address discovery found and nobody added is checked like a new one, and counts like one (the table in "What happens to an added site").
Then a limit against spam: 25 adds a day per account, or 5 per address when signed out (`add_limit`); adding is otherwise welcome, so there is no tighter cap.
Then one GET ([lib/tools/exists.mjs](../lib/tools/exists.mjs), 8 seconds, at most 3 redirects on the same site): it must answer 200 with HTML that isn't a parked, for-sale, expired or default server page, else 422 with why (`parked`, `not_ok`, `not_html`, `redirects_away`, ...) and nothing is saved.
Only then do the checks run: the basics, the link preview, the polish check and Lighthouse on a phone and a laptop ([lib/tools/run.ts](../lib/tools/run.ts)).
Nothing on this path calls an AI.
/add is the one way a visitor gets a report on a site (owner, 2026-12-13); the old visitor grader is retired (below).

## What happens to an added site

The chain, in [pipeline/added.mjs](../pipeline/added.mjs) (owner, 2026-12-13):

1. **Added.** Its checks are saved and its profile opens at once, unlisted, with its steps under the hero and its code score marked "Estimated" (items only a capture measures count at the listed sites' typical value).
2. **Measured that night.** The nightly capture (`pipeline/capture.mjs`, in sync-upstream) takes up to 100 added sites a night, oldest first, after the list's own work: pictures, page text, facts, the first five seconds and the design reading, exactly as for a listed site.
   A site the list already has under another spelling (with or without `www` or the final slash) is not taken.
   Its `portfolios` row is marked `added_at` and kept delisted in the capture's own write, so a run killed mid-queue never leaves it looking listed: the roster sync never counts it as a site leaving the list and the list's jobs (`ACTIVE`) leave it alone.
   A row an older capture left unmarked is marked at the start of the next run (`healAdded`), and the review rows are queued every night /add is on, so a killed run's sites still reach the owner.
   The purge deletes only our own removals, and never an added site while it waits for the owner's review.
   A failed capture is retried on the usual backoff; after the third one the site goes to the owner without pictures (step 4).
   A site PortfolioRank took off its list (`data/excluded.json`: down, gone, a duplicate, not a portfolio, an owner's request) is never added: /add refuses it with the reason (409 `excluded`), the free tools don't add it, and the nightly capture never takes it.
3. **Measured daily for speed.** The daily Lighthouse refresh (`scripts/prewarm-metrics.mjs`) takes added rows too, without the polish lookup, which `/api/inspect` answers only for the list (the add saved it).
4. **The owner's OK.** Each captured added site gets one row on `/admin/review` (group "Added through /add", proposed "List and rank it", not pre-ticked, no model verdicts, so no rule applies it).
   A site the browser could not take in three tries gets its row too: it says so and asks the owner to open the site, and the pictures join it if a later try works.
   Confirm lists it the way every relist is listed (`pipeline/review-additions.mjs`: `data/additions.json`, then the roster sync), and from there its code score seeds its tier and people's votes move it.
   A site its verified owner removed is not listed, whatever the answer, and its question is closed ([lib/reviews/owner-removed.mjs](../lib/reviews/owner-removed.mjs)); when the admin takes the removal back, the question is asked again.
   While a removal is on hold (a day in which it can still be cancelled) a confirmed site waits, and is listed after a cancel.
   A site has one open question at a time: while another review of it waits, this one is not written yet.
   Reject leaves it unlisted, and its profile says so.

Discovery has a row for many sites nobody added.
What /add does with one depends on where the site stands (`seenForAdd` in [lib/discovery/sites.mjs](../lib/discovery/sites.mjs)):

| The site's row | What /add does | Why |
| --- | --- | --- |
| `pending` from `tools` | Answers "already added" and runs nothing | Someone added it before |
| `listed`, `approved` by the owner, or `review` once they have confirmed it | Answers "already added" and runs nothing | It joins with the next daily list update |
| Ruled out by the owner on the review page ("Leave it off") | Runs the checks and leaves the row as it is | The person gets their report, and the owner is not asked about the site again |
| `dropped` as a `duplicate` | Runs the checks and leaves the row as it is | The list or another row has the site under its own address, so it would be there twice |
| Any other: `found`, `pending` from discovery, `approved` by the rule, `review` still waiting, `held`, `dropped` for any other reason, or an old `screen`, `queued` or `graded` | Runs the checks and makes it an added site | Nobody added it, so it gets what a new address gets; a rule's drop stands "unless someone wants us to manually check it" (owner, 2026-12-14) |

A row that becomes an added site starts again like a new one: the address as typed, that day as "Added on", and no recheck date or trial tag, so discovery's own jobs leave it alone.
Its waiting row on the review page is closed, because the site comes back to the owner in step 4.
The checks take about a minute, so the row is looked at again as it is written: a site listed, confirmed, left off or added in the meantime stays as it is.
A free tool never answers "already added": it checks the site, or reuses a result younger than a day, and then does the same with the row.

A site nobody added has an unlisted profile too, so its owner can claim or remove it.
The profile says that the site has not been added, with a link to /add (left out while a removal its owner asked for waits, because /add refuses the site then), or that it joins with the next daily list update, or that it was left off the lists or taken off them.
It never says what discovery or a rule made of the site.
A page opened just before the add can go on saying "Not added yet" for about an hour, because pages are cached: the hourly job has the app render the profiles of sites added in the last two hours again and drops the edge's copies (`purgeAddedProfiles` in [lib/reviews/added.mjs](../lib/reviews/added.mjs)).

## The old visitor grader (retired)

"Grade my portfolio" graded a visitor's site with Gemini, with an option to use the visitor's own Gemini key.
It is retired (owner, 2026-12-13, [DECISIONS.md](DECISIONS.md) "No own-key grading; one report path through /add"): its pages, API, queue, capture workflow, Worker tick and the discovery hand-off are removed.
`/grade` and `/api/grade/link` redirect to `/add` (308), or home (307) while `TOOLS_ENABLED` is off, so never into a 404 ([lib/retired-grader.mjs](../lib/retired-grader.mjs)); an old report address, `/grade/<id>`, redirects to its site's profile, or by the same rule when the id is unknown.
`/me` stays the visitor's own page, without the old report parts ([app/grade/[id]/route.ts](../app/grade/%5Bid%5D/route.ts)).
What stays from it: the free checks (`lib/grader/quick.ts`), the address helpers (`lib/grader/url.mjs`), the network keys (`lib/grader/caps.mjs`), the report-link scope (`lib/grader/links.mjs`), the report builder (`lib/grader/report.mjs`) and its tables, whose old rows wait for a cleanup the owner approves.

## Claiming a site: proof with code the owner deploys

While `TOOLS_ENABLED` is on, `/claim` proves ownership the way Google's site verification does ([lib/ownership/verify.mjs](../lib/ownership/verify.mjs), `POST /api/owner/verify`, [components/claim/VerifyFlow.tsx](../components/claim/VerifyFlow.tsx)), for a listed portfolio or one added here.
The signed-in GitHub account gets a token and two ways to use it:

- a file at the site root, `/portfoliorank-<token>.txt`, containing the token (the root, not `/.well-known`, because GitHub Pages drops dot-folders);
- or `<meta name="portfoliorank-verification" content="<token>">` on the home page.

The check runs only when the owner presses Verify: one fetch, 5 seconds, at most 3 redirects all on the same site (www or not), at most 5 tries an hour per account.
A GitHub account whose site is `<login>.github.io` (or a project page under it) is verified at once with no fetch: GitHub itself says whose site it is.
Once verified, the account can re-check the site (`/api/recheck`), hide its grade and remove it (`/api/owner/actions`).
These now need that proof (or the admin's review): the older automatic check, a link on the home page to `github.com/<login>`, isn't accepted while `TOOLS_ENABLED` is on, because a page links collaborators', designers' and template authors' profiles too.
With `TOOLS_ENABLED` off, `/claim` is unchanged.

## Discovery seen-set

`discovery_sites` (`lib/discovery/sites.mjs`) is the one memory of sites PortfolioRank has come across but not listed.
The free tools and the discovery pipeline ([DISCOVERY.md](DISCOVERY.md): GitHub topics, Hacker News, community lists) write to the same table, so a site found twice is judged once.

- One row per normalized address (host without `www`, path without the trailing slash, lower case, no query or fragment), keyed by the first 64 bits of its SHA-256 as SQLite's rowid, so a seen-check is one primary-key read.
- `status`: a site the tools add is `pending` (measured by the nightly capture, above); the pipeline's own stages are `found`, `pending`, `review`, `approved`, `listed` and `held` (`screen`, `queued` and `graded` only in old rows), and `dropped` means left out, with a `reason` ([DISCOVERY.md](DISCOVERY.md) "The seen-set").
- `source` (`tools`, `github`, `hn`, ...), `first_seen`, `checked_at`, `recheck_at` and `tries`.
- The address is kept, also when the row is dropped (since 2026-12-14).
  Only the old address of a site that moved keeps none: the row at the address it led to holds the site.
- Never public, never counted from a page.

The discovery pipeline's own pending rows are routed once the owner switches it on (`DISCOVERY_HANDOFF`): a clear portfolio is listed at a capped pace, anything unclear goes to the owner's review page ([DISCOVERY.md](DISCOVERY.md) "Joining the list"); until then they wait.
Rows the tools added are never routed: the nightly capture and the owner's OK handle them.

## Tests

`tests/tools.test.mjs` (caps and the seen-set, on an in-memory database) and `tests/tools-api.test.mjs` (the three APIs end to end, with stand-ins for the sites and PageSpeed; `scripts/test-e2e.sh` lowers the speed cap to 3 a network with `TOOLS_CAPS` so the cap is reached).
