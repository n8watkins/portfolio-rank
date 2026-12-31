# Next: is-a.dev as a source, and a subdomain of our own

A prompt for the next agent, written 2026-12-23.
All three parts are done.
Left: one count, which needs the production database (see Part B).
The two faults the sample showed in `pipeline/discovery` have pull requests of their own, #485 and #486.
A cloud session reads `docs/NEXT-CLOUD.md` first.

## What the owner asked for

- Save https://github.com/is-a-dev/register as a source of portfolios. **Approved.**
- See everyone who uses an is-a.dev address.
- Look at offering something similar ourselves: what kind of subdomain, and which ideas are good. **Ideas only, not approved to build.**

## What is-a.dev is (checked 2026-12-23)

- A free service that gives developers a name such as `yourname.is-a.dev` for their personal site.
- It gives out the address, not the website: people host the site elsewhere and point the name at it.
- To register, a person adds a small JSON file under `domains/` with a pull request, and a volunteer reviews it.
- It is for individuals and non-commercial developer projects. Commercial use and reselling names are not allowed by its terms.
- The terms also forbid automated scripts that put excessive load on the service.
- The repository's license is MIT.

### Where to see everyone

| Where | What it gives |
|---|---|
| https://github.com/is-a-dev/register/tree/main/domains | One file per name; GitHub's page shows only part of such a long folder |
| https://raw.is-a.dev/v2.json | Every record in one file, about 3.6 MB |
| https://data.is-a.dev/ | Their own page of statistics and records |

### What our checks found

- 22,088 records: 14,050 plain names, 1,908 nested names (`blog.someone`) and 6,130 service records that start with `_`.
- In an even sample of 500 plain names (2026-12-24), our discovery checks cleared 213, left 100 unclear and dropped 184; 3 were already on our list or taken off it.
  An earlier sample of 150 gave much the same shares.
- That suggests about 6,000 of the 14,050 pass on their own, roughly 5,400 to 6,600.
- Claude then looked at the pictures and text one by one.
  206 of the 213 cleared sites are portfolios, and so are about 70 of the 100 unclear ones.
  About 15 of the 184 dropped were dropped wrongly.
- 35 of the 184 dropped had little more than a title to go by, because scripts draw the page.
  #486 opens such pages in the browser.
- About 1 in 10 of the cleared sites had its owner's name read wrongly: a job title taken as a name, or a name cut short.
  #485 fixes that, and has to be merged before any of them is listed.
- 42 of the 14,050 names are on our list or were taken off it.
  Overlap with our own waiting list was not checked.

## Part A: add the source (done in #457)

Kept for reference; `docs/DISCOVERY.md` says how it works now, including two differences from this plan.
The order in the queue was decided later: is-a.dev names are checked last (owner, 2026-12-24) and listed last (owner, 2026-12-28).

Goal: discovery reads is-a.dev names into its waiting list, and nothing is listed by this change.

- Add a reader beside `readPersonalSites` in `pipeline/discovery/sources/lists.mjs`, and register it in `SOURCES` in `pipeline/discovery/run.mjs`.
- Add its source name to `SOURCES` in `lib/discovery/sites.mjs`, or every write is refused.
- Read the names from the repository's file tree, as `readPersonalSites` does. One request gives them all.
- Keep plain names only: skip names that start with `_` and names with a dot in them.
- Do not open or store the JSON files: they can hold people's contact details, and the name is all we need.
- After the first read, take only files added since the last commit. The compare API stops at 300 files, so fall back to the whole tree.
- Stop with an error if GitHub says the tree is truncated, so the cursor does not move past names we never saw.
- The first read adds up to 14,050 rows at once. Measure the database writes against the plan's limit first.
- The queue is checked at 600 pages a run and already holds about 15,800, so propose an order: this source passes at about 43%.
- Add tests with a stand-in GitHub, and a row in the Sources table of `docs/DISCOVERY.md`.

Done when: tests pass, a local dry run shows the names arriving once and not twice, and the pull request is merged.
Discovery itself stays off; turning it on is the owner's decision.

## Part B: a page to look through them (done 2026-12-24, except one count)

The owner has the private page of 500 names; the counts are under "What our checks found".
Left: how many of the names are already in our waiting list.
A session on the owner's PC can count it without writing anything: look the names up with `seenMany` (`lib/discovery/sites.mjs`) and count the ones that are `found`, `pending`, `approved` or `review`.
The first real run gives only an upper limit, because dropped sites count too: the names it reads, less the new ones and the 42 on our list.

Goal: the owner can browse the sites that pass, on a phone, before any of them is listed.

- Run a larger local sample with `scripts/discovery-dry-run.mjs`, about 500 names. It writes only to a local file.
- Compare the names with our list and with the waiting list, and report the real overlap.
- Make a private hosted page: picture, link, field of work, and why it passed or failed.
- Do not list anything or publish the page.

Done when: the owner has a link and a clear count of new, already known and failed sites.

## Part C: should we offer our own subdomain? (done 2026-12-24, ideas only)

The owner has the recommendation, with the costs and three names to choose from.
The page is private, so it is not kept in this public repository.
The facts behind it, what the owner approved and the rules to build in are in [SUBDOMAINS.md](SUBDOMAINS.md), without any names.

Goal: a short recommendation the owner can say yes or no to.

### Starting ideas

1. **`yourname.<our domain>` that opens your PortfolioRank profile or a page made with our builder.**
   Best fit: people who have no site get a page and an address in one step, designers and data people included.
   We control what is shown, so abuse is much harder.
2. **`yourname.<our domain>` that forwards to the portfolio you already have.**
   Simple, and it works only for sites that pass our checks.
3. **A name people point anywhere, like is-a.dev.**
   Most freedom and most risk: free subdomains are a known target for phishing, and someone must review requests and answer abuse reports.

Recommended start: idea 1, with idea 2 as an option. Leave idea 3 out.

### Naming directions

- A phrase that reads well with a name in front, such as "made by", "work by" or "is building".
- Not tied to developers, because the owner wants anyone to be able to make a portfolio page.
- Short, easy to say aloud, and fine on a resume.
- Do not write candidate domain names in this public repository: someone else could register them. The owner's private handoff folder has the list.

### Questions to answer

- Use a separate domain, not portfoliorank.dev, so that one bad page cannot hurt the main site's reputation. Check what that costs.
- Should the domain join the Public Suffix List, as is-a.dev has, so browsers keep each person's cookies apart? What does the list require?
- What do wildcard addresses and certificates cost on our Cloudflare plan, and what are the limits?
- Which names are reserved (brands, `admin`, `login`, `mail`), and how does someone report a page?
- What happens to a name when its owner deletes their account or their site dies?
- Is it free, or part of the paid product? Is-a.dev is free, so ours needs to be worth more than an address.
- How does it fit the profile and the builder? Both are switched off, and the builder's designs need the owner's approval first.

Done when: the owner has a one-page recommendation with costs, risks and three name choices.
Buying a domain, changing DNS and building any of it each wait for the owner's yes.

## Rules for what is left

- Read `CLAUDE.md`, `docs/DISCOVERY.md` and `docs/DECISIONS.md` first.
- The count writes nothing.
- Load each site gently: robots.txt first, one visit per site, as discovery already does.
