# What comes next

The plan of 2026-12-28.
On 2026-12-30 the owner said to start parts 1 to 5.
Parts 6 and 7 wait for the owner's word.

The longer history is in [ROADMAP.md](ROADMAP.md), and every decision with its reason is in [DECISIONS.md](DECISIONS.md).
A cloud session reads [NEXT-CLOUD.md](NEXT-CLOUD.md) first.
This repository is public, so traffic, prices, launch steps and people's names are kept in the private handoff.

## Decided by the owner on 2026-12-28

- Nobody should be blocked for browsing fast.
- A site that fixes its problems climbs the next day.
- A weekly vote round is worth a preview.
- The owner wants an email when real people vote or add a portfolio.
- Visitors should be able to leave suggestions on a profile that its owner can take away.
- The profile and the audit get a thorough review before they go live.
- Making a page must not cost more than it brings in, and must be hard to abuse.
- is-a.dev sites are wanted, and listed last.

## 1. Nobody is blocked for browsing: done on 2026-12-30

Each press on "Show more" loads 18 small site icons and nothing else, and those counted toward the zone's one rate-limit rule.
Stored pictures no longer count; pages and data still do.
20 quick presses and a tap work, and a script that hammers the data addresses is still stopped.
The rule and the measurements are in [BOTS-AND-SEO.md](BOTS-AND-SEO.md).
Browse itself needed no change: the list is already in the page, and icons load only when they are about to be seen.

## 2. The owner hears about real people

1. One email a day, only when something happened: portfolios added, votes and how many people cast them, claims, newsletter sign-ups and problem reports.
2. An email at once for a claim.
3. Leave out the owner, our own checks and bots.

Use the alert email that exists (`pipeline/alerts.mjs`, behind `lib/email/gate.mjs`).
Today it reports votes only above a level of 300 a day.

Done when a test vote and a test add each arrive once.

## 3. A fixed site climbs the next day

A site is measured again after 90 days or when somebody asks, and its place starts from the code checks once, when it joins.
After that only votes move it, so a fix does not.

What starts a new measurement:

1. The proven owner presses "Check again": that night.
2. A page we host is changed: that night, by itself.
3. The nightly check sees that a page really changed: within a few days, with a nightly cap.
4. 90 days without any of these: as today.

The part of the place that comes from the checks is worked out again, and the votes stay as they are.
It is all code, without AI.
One new measurement a day per site, the same measuring for everybody, and a jump above a set size waits for a look.

This changes ranking, so first show on real data how many sites would move and how far.
Done when the owner has agreed to that preview and a fixed test site has moved the next day.

## 4. The lists

1. Done on 2026-12-30: the two sites the owner had ruled out, and that came back in November, are off the list again.
   The sync of 2026-11-25 still ran the code before #299, which lets the owner's newest ruling win; no other site came back this way.
2. Done on 2026-12-30: the owner approved the first list, and `DELETE_HIDDEN_PICTURES` (`pipeline/hidden-pictures.mjs`) is on from the next release.
3. Open the first 50 approved portfolios that are waiting, and add the good ones once the owner has said yes to the list.

## 5. A proper review of the audit and the profile

Code review and automatic tests are done.
Nobody has yet judged the advice itself on several real people, on a phone, on the live site.

The owner decided on 2026-12-29 that the audit runs on Sonnet, to keep its cost down.
The code still uses Fable, so this change comes before the review:

- `lib/presence/audit/ai.mjs`: set `AUDIT_MODEL` to `claude-sonnet-5-6` and give that model its line in `PRICES`.
  A model without a price there is counted at the most it can cost.
  Check the fallback for declined questions as well, because Sonnet falls back to other models than Fable does.
- `lib/presence/audit/budget.mjs`: lower the limits to match.
- `docs/PRESENCE-AUDIT.md`: the model and the limits.

No audit has been run on Sonnet yet.
Lay the first one beside the recorded Fable audit of the same person, and show the owner both if it is clearly worse.

1. Advice: five real portfolios of different kinds, the owner's and four listed ones picked at random (the owner, 2026-12-30).
   Only what those four people have made public is read, and their reports stay private.
   Two reviewers who did not build it mark every finding right, wrong or useless.
   It passes with at most 1 in 10 wrong and nothing invented about a person.
2. Privacy: who can open an uploaded file, and that deleting an account deletes it.
3. A walk on a phone from sign-in to the finished report.
4. Money: the real cost of each audit, and that every limit in [PRESENCE-AUDIT.md](PRESENCE-AUDIT.md) stops it.

## 6. Making a page: cost and abuse first

**Cost**

1. The free page uses no AI: a look the person picks, filled with their own facts by code.
2. AI is for paying people, or once per proven account.
3. One AI page has a hard stop at $1, and the whole site has a daily stop.
4. Measure ten pages with a cheaper model before promising anything.

**Abuse**

1. One page per account, and the account must be proven.
2. Hosted pages live on a separate domain, without scripts of the person's own.
3. The spam check runs before a page is public and every night after.
4. A new page stays out of search engines until it passes.
5. Report and take-down work from the first day.

Then build the one path from sign-in to a live page, behind a switch.
Looks come from the person: a full app clone, a clean page in their own style, or their own idea.
We invent no themes.

An idea to work out later: an agent makes the audit's changes on a copy of the person's repository and opens a pull request, and nothing changes on their site until they accept it.
It would run on a separate machine without any key of ours, read only the repository they picked, and never write to their main branch.

## 7. Reasons to come back

Both get a preview for the phone before they are built.

1. **Weekly vote round:** the same ten pairs for everybody, open from Monday to Sunday, with a result page people can share.
2. **Suggestions on a profile:** a signed-in visitor leaves a short suggestion on one part of the page.
   It goes to the profile's owner in private, and they choose what is shown.
   It needs report, block and an off switch.
