# Next: work for cloud sessions

Written 2026-12-23 for a session that has only this repository: no keys, no production database, no private handoff folder.
Lanes 1 and 2 do not touch the same files, so two sessions can run at the same time.
Take the one lane you were given, and stop when it is done.

## Rules a cloud session does not get by itself

- Read `CLAUDE.md`, `RELEASING.md`, `docs/HOW-IT-RUNS.md` and `docs/DECISIONS.md` first.
- Work on a branch from the latest `main`, and open one pull request per task. Do not merge it: a session on the owner's PC reviews and merges.
- Never release, turn a switch on, or change a secret.
- Never delete stored pictures or production data.
- Never add a co-author line to a commit.
- Never use the long dash character; use a plain hyphen.
- In long Markdown files, put each sentence on its own line.
- If something you need is refused or missing, say so in the pull request. Do not look for a way around it.
- This repository is public: no traffic numbers, launch plans, security weaknesses, candidate domain names, or names of people waiting for review.
- In the pull request, say what you tested, what failed, and what you could not check.
- Finish with a short summary for the owner in plain words; they read it on a phone.

## Lane 1: delete a dead site's pictures after 30 days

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

**Task 1a: the cleanup**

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

**Task 1b: report picture sets that belong to no site** (a second pull request, after 1a)

- 469 stored picture sets match no database row, and the nightly cleanup does not mention them.
- Make the nightly summary count the sets whose key no row uses, and list the first few keys.
- It only reports. It must have no way to delete them.

Done when tests show a known set, an unknown set and a set still being uploaded each counted correctly.

## Lane 2: should we offer our own subdomain? (research only)

Do Part C of `docs/NEXT-SUBDOMAINS.md`, with these changes for a cloud session:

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
