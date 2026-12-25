# Legal pages

**Not legal advice.**
These are PortfolioRank's public policy pages, written in plain words from how the site works.
A lawyer has not reviewed them; have them checked before relying on them.

| Source | Page | Status |
| --- | --- | --- |
| [privacy.md](privacy.md) | `/privacy` (`app/privacy/page.tsx`) | live since 2026-11-12; the newsletter section added 2026-12-01; the profile and audit section and its table rows added 2026-12-22, shown only while the profile is on; the email sign-in section added 2026-12-24, shown only while email sign-in is on; the section on adding a site rewritten 2026-12-24 for how `/add` works today |
| [terms.md](terms.md) | `/terms` (`app/terms/page.tsx`) | live since 2026-11-12; the profile and audit section added 2026-12-22, shown only while the profile is on |
| [removal.md](removal.md) | `/removal` (`app/removal/page.tsx`) | live since 2026-11-12 |
| [newsletter.md](newsletter.md) | no page; the sign-up box, the settings note and `/privacy` carry its promises | draft, rewritten for Kit 2026-12-01 |
| [ai-content.md](ai-content.md) | `/about-posts` | live with the blog pages (2026-11-11) |

Each live page links the other two and the contact email, and every page's footer links all three (`components/shell/SiteFooter.tsx`).
When a page changes, change its Markdown source in the same pull request and update `LEGAL_UPDATED` in `components/legal/Legal.tsx`.
What the pages say about profiles and audits follows `PRESENCE_PROFILE_ENABLED`, read on every request.
With it on, `/privacy` and `/terms` show the date `LEGAL_UPDATED_WITH_PROFILE`: set that to the day the switch is turned on, in the same pull request.
`tests/legal-pages.test.mjs` checks the promises the owner approved (strategy decisions 12 and 13): checking a site adds it, removal at any time including sites the owner has not looked at yet, and backups that expire in 35 days.
It also checks the profile and audit wording the owner approved on 2026-12-22, with the profile on and off.

The owner's answers of 2026-11-10 are in: the contact email (nate@n8builds.dev), governing law (California, United States), the minimum age (16), how long each kind of data is kept, and how fast requests are handled (removals and reported mistakes within 14 days, data requests within 30).
On 2026-11-13 the owner decided the pages name "n8builds" as the operator, with https://x.com/n8watkins as a contact beside the email.
Still open:

- whether big policy changes are also announced in the newsletter.

The pages are written in the first person, in the owner's voice (`~/.claude/skills/writing/VOICE.md`): plain, short, no hype.
