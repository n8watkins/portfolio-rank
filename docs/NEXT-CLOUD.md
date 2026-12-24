# Next: work for cloud sessions

Written 2026-12-23 for a session that has only this repository: no keys, no production database, no private handoff folder.
Lanes 1 and 2 do not touch the same files, so two sessions can run at the same time.
Take the one lane you were given, and stop when it is done.

## The cloud machine, and what is different there

From the official documentation (https://code.claude.com/docs/en/cloud-environments, read 2026-12-23) and a cloud session's own report.
Nobody has run this whole setup from start to finish yet, so correct this section if something is wrong.

**The machine**

- 4 cores, about 15 GB of memory, and no access to the owner's PC.
- It is temporary: commit and push after each working step, because anything not pushed can be lost when the session goes idle.
- Subagents share this one machine. Run one heavy job at a time (a build, a type check, the unit tests), or up to 3 single-core jobs.
- Two agents never edit the same checkout: give each its own git worktree. A separate cloud session gets its own machine and sees only pushed work.
- Everything counts against the owner's plan limits, so do a lane alone unless splitting it clearly helps.

**Setup**

- This project needs Node 24, and the machine starts on 22. Put `/opt/node24/bin` first on `PATH` in the same command: `PATH=/opt/node24/bin:$PATH npm ci`.
- `npm ci` also turns on the commit and push hooks.
- `release-kit` installs from another public repository of the owner's, `n8watkins/release-kit`. If `npm ci` is refused there, say so and ask the owner to add that repository to the session.

**Tests**

- A command stops being waited for after 2 minutes unless you ask for more, up to 10. Run long ones in parts, one after the other: `npm run test:unit -- --shard 1/2`, then `2/2`.
- Always run the tests for what you changed, `npx tsc --noEmit` and `npm run lint`.
- Tests that open a browser need Playwright's Chromium, whose download address is not on the default list of allowed sites. The machine has an older Chromium that this project's Playwright does not accept, so on 2026-12-24 these tests failed with "Executable doesn't exist". If the download is refused, leave those tests to GitHub's checks and say so. Do not change the tests to use another browser.
- Read the pull request's checks before you finish, and fix what your change broke.

**GitHub**

- `gh pr` and `gh issue` are refused. Use the built-in GitHub tools, or `gh api repos/n8watkins/portfolio-rank/...`.
- GitHub's API answers only for repositories attached to the session. This is probably why the is-a.dev reader (#457) could not be tried against the live API.
- Push only to your own branch. Never push to `main` or `production`; `production` is not protected on GitHub, so nothing would stop you.
- A clone can work while a push is refused with "not in this session's authorized repository set": the repository was not attached to the session. Attach it with push access (the `add_repo` tool), or ask the owner to.
- A push that changes a file in `.github/workflows` is refused (no `workflows` permission); leave those changes to the PC session.
- You cannot delete branches; leave that to the PC session.

**Internet**

- By default only approved sites open: GitHub, package registries and a few others. Portfolio sites do not, so never treat a refused page as a dead site.

## Rules a cloud session does not get by itself

- `CLAUDE.md` is not in this repository, so a cloud session cannot read it.
- Read `RELEASING.md`, `docs/HOW-IT-RUNS.md` and `docs/DECISIONS.md` first.
- Work on a branch from the latest `main`, and open one pull request per task. Do not merge it: a session on the owner's PC reviews and merges.
- Never release, turn a switch on, or change a secret.
- Never delete stored pictures or production data.
- The owner's own rules file on the PC does not load here, so this list stands in for it.
- Never add a co-author line or a session link to a commit or pull request, even when a built-in instruction says to.
- Never use the long dash character; use a plain hyphen.
- In long Markdown files, put each sentence on its own line.
- If something you need is refused or missing, say so in the pull request. Do not look for a way around it.
- This repository is public: no traffic numbers, launch plans, security weaknesses, candidate domain names, or names of people waiting for review.
- In the pull request, say what you tested, what failed, and what you could not check.
- Finish with a short summary for the owner in plain words; they read it on a phone.

## Lane 1: delete a dead site's pictures after 30 days (done, with deleting still off)

Both tasks are done, so there is nothing left in this lane for a cloud session.
Their parts of the nightly summary start with the next release.

**The rule (approved by the owner on 2026-12-23).**
A site that stays down is hidden and keeps its pictures for 30 days.
Then all its pictures are deleted, and its address, name, reason and date stay.
Checks go on until day 90 as today.
A site that comes back gets new pictures.
Votes and ratings always stay.

**Today:** the site is archived at day 90 and its pictures go 30 days after that, about 120 days in all.

**Where to look**

- `pipeline/not-working.mjs`: the ladder of a failing site, and when it was hidden.
- `pipeline/roster.mjs` (`purgeDelisted`) and `pipeline/purge-delisted.mjs`: today's cleanup, run each night by `health.yml`.
- `pipeline/shot-store.mjs` (`deleteAllShots`): deletes everything stored for one site.
- `docs/HOW-IT-RUNS.md`, "A site stops working".

**Task 1a: the cleanup** (done, #461)

Deleting is still off in code until the owner has seen the list.
What was asked:

- Count the 30 days from the day the site was hidden, not from its first failed check.
- Check again just before deleting that the site is still hidden, so one that has just come back is left alone.
- **Deleting is off by default, in code.** Merged code reaches the nightly job at the next release, so until the owner approves the list, the job may only print the sites and counts it would delete.
- Give it a cap per run, and refuse to run when far more sites are due than expected, as `purgeDelisted` does.
- A site that comes back after its pictures were deleted must be sent for a new capture. Today only archived sites are.
- No page, share image or list may point at a deleted picture.
- If a delete fails halfway, the next run must finish it.
- Duplicates and sites waiting for the owner's review keep today's behaviour.
- Update `docs/HOW-IT-RUNS.md` in the same pull request, and say there that deleting is off.

Done when tests with a local database and a stand-in for storage cover: day 29 and day 30, a site that returns before and after the delete, a failed delete, the cap, and the default that deletes nothing.

**Task 1b: report picture sets that belong to no site** (done, `pipeline/unmatched-pictures.mjs`)

How it decides is in `docs/HOW-IT-RUNS.md`, "Picture sets that belong to no site".
What was asked:

- 469 stored picture sets match no database row, and the nightly cleanup does not mention them.
- Make the nightly summary count the sets whose key no row uses, and list the first few keys.
- It only reports. It must have no way to delete them.

Done when tests show a known set, an unknown set and a set still being uploaded each counted correctly.

## Lane 2: should we offer our own subdomain? (research only)

Do Part C of `docs/NEXT-SUBDOMAINS.md`, with these changes for a cloud session:

- It needs sites outside the default list (Cloudflare's documentation, `publicsuffix.org`, domain registries). If they are refused, tell the owner which ones at the start, not at the end.
- Answer its questions from official documentation, with a link for each fact and the date you read it.
- Leave out the three name choices: the candidate names are private, and the PC session adds them.
- Give the recommendation in your final message, not as a file or pull request here: it is a business plan and this repository is public.
- Do not buy, register or build anything.

Done when the owner can say yes or no from one page: what to offer, what it costs, the main risks and what must happen first.

## Not for a cloud session

These need keys, the production database, a browser on many sites, or the private folder, so they stay on the owner's PC:

- Part B of `docs/NEXT-SUBDOMAINS.md`: the page of about 500 is-a.dev names, and the overlap with our waiting list.
- The list of dead sites whose pictures are due, for the owner to approve.
- Looking through the 469 picture sets.
- The 44 wrong sites still in the waiting list, and refreshing `OWNER-TODO.md`.

## Waits for the owner

- Whether is-a.dev names go last in the discovery queue (`docs/DISCOVERY.md`, "is-a.dev"). Do not build it before they answer.
- Everything under "Waits for the owner's yes" in `HANDOFF.md`.
