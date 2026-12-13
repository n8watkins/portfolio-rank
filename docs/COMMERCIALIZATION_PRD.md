# PortfolioRank PRD: from a ranked directory to a portfolio owners' product

**Version 1.0 · 2026-12-13 · Proposed for review · Eight-week pilot**

**Decision requested:** prioritize a developer getting a useful report, making a change and verifying it over adding another few thousand listings. Build the shortest viable publishing path for people who have no site. Test payment for sustained value, never for rank.

This is a delivery proposal, not a launch announcement, pricing promise or change to production. It supplements the [roadmap](ROADMAP.md). For current ranking behavior follow [RANKING.md](../RANKING.md), not the November roadmap's historical AI plans. The pilot clock starts at kickoff, not when this file merges.

## 1. The bet

A developer applying for work has one of two problems: "I have nothing I can send" or "I don't know whether my site makes a good case for me." Give the first person a publishable draft and the second a concrete fix. Both should leave with a better site and a way to check it. Browsing is useful before that moment; a vote is useful after it. Neither should be the admission price.

**Primary outcome:** unique owners each week who either publish their first live portfolio or verify a previously failing check now passes on their claimed site. Count a person once per week and show both paths separately. A generated draft, an unverified claim, a score fluctuation and a checkout click are not outcomes.

**Business test:** will people outside the team pay for a custom domain connection, ongoing checks and a record of progress when the first useful result is free? A one-time optimization package tests episodic demand separately. If people only want one fix, do not disguise it as a subscription.

**Why this product:** generation alone is easy to substitute. The useful combination is a measured baseline, relevant examples, independent human feedback and a repeatable before/after check. A developer can keep an external site and still get all the evaluation benefits. Do not make migration a prerequisite.

## 2. Starting point and constraints

Snapshot at [v0.22.3](../CHANGELOG.md), December 13. Refresh the public counts and establish private funnel baselines at kickoff.

| Evidence | Implication |
| --- | --- |
| [Home](https://portfoliorank.dev/) showed 2,125 indexed sites; a profile showed 2,091 in the tier pool. [Leaderboard](https://portfoliorank.dev/top) showed 33 counted votes. Three past polls displayed zero votes each. | Listings, eligible sites, votes and active people have different denominators. Do not infer traffic or conversion. Concentrate participation before expanding inventory. |
| Profiles already provide mobile and desktop captures, a code score, specific fixes and copyable prompts. [Check points](../lib/check-points.mjs) uses saved measurements. | Reuse the report and rubric. Do not start by writing a second audit engine. |
| [Home](../app/page.tsx), [grade page](../app/grade/page.tsx), [form](../components/grade/GradeForm.tsx), [API](../app/api/grade/route.ts) and [quick checks](../lib/grader/quick.ts) exist. The old path still mentions Gemini keys and grading jobs. | Trace the whole request, capture, completion and email path. Do not just turn the switch on. |
| [Worker configuration](../wrangler.jsonc) has GRADER_ENABLED, RANKING_V2 and GAMES_V2 off. Profiles can show tier data while the public board uses legacy ELO. Claims and other game capabilities have gated work. | Verify deployed settings independently. Release one capability at a time. Do not activate the whole games suite to enable ownership. |
| The AI judge was retired in v0.22.2. Code sets the tier baseline; eligible human comparisons refine standing. | AI may draft copy or explain a measured problem. It cannot award points, seed votes, alter tiers or confer visibility. |
| Existing discovery, browsing, polls, newsletter, posts, sign-in and scheduled measurement provide distribution and infrastructure. | Keep routine maintenance running. Do not equate a listed site with an opted-in subscriber or spend the sprint chasing 5,000 listings. |

Unknown at kickoff: actual traffic, successful captures per submitted URL, share of visitors who own a site, recurring cost per active site, available review capacity and willingness to pay. No revenue forecast depends on assumed answers.

## 3. Start here: first five working days

Two proposed workstreams: **Platform** owns grading, data, auth, billing and releases; **Experience** owns mobile flows, templates, feedback and recruitment. Both observe users and review each other's changes. Confirm availability and approvers at kickoff. Use synthetic or scrubbed fixtures for development; production access is not required for interface work.

| Order / lead | First ticket | Definition of done |
| --- | --- | --- |
| 01 Platform, day 1 | Trace URL submission through [start](../lib/grader/start.ts), capture, persistence, report and notifications. | A staging test demonstrates an existing site, a new site and an unreachable one. Document all legacy dependencies, retry behavior and cost limits. No AI key or model call required for measurement. |
| 02 Platform, days 1–2 | Establish the event contract in §8 before changing the homepage. | A test session can be followed from entry to success or failure without a raw URL or résumé. Record available prior seven-day baselines; mark unavailable metrics unknown. |
| 03 Experience, days 1–2 | Prototype phone-first entry, report and next action. | At 360px width a visitor can paste a URL, see the highest-value fix and find recheck. Show working secondary navigation. No dead Create button. |
| 04 Platform, days 2–4 | Compare tiers against legacy ELO in staging. | Run the [tier end-to-end suite](../tests/tiers-on-e2e.test.mjs) and flag-off coverage. Check ties, no-vote sites, hidden sites and consistent labels. Record rollout/rollback decision separately from grading. |
| 05 Both, day 2 | Agree on the builder schema, consent states and sample responses in §5. | One complete, one sparse and one conflicting fixture render without backend access. One schema owner approves changes. |
| 06 Experience, days 3–5 | Render three original templates from those fixtures. | Switching layouts preserves edits; all show a primary project and contact choice, omit empty sections and work on mobile. |
| 07 Both, start day 1 | Recruit ten developers: five with a site, five without. | Book observed sessions, split across mobile and desktop. Capture the first point of confusion and whether each person completes the task without coaching. |

**First merge:** a narrow test and measurement PR for the existing grader. **First user-facing release:** a limited URL-to-report pilot, not a new leaderboard, payment screen or full redesign. If the full capture path is blocked, start with indexed sites and explicitly label the limitation. Offer a notification request for unsupported sites only with consent.

## 4. Existing-site journey: check → fix → verify (P0)

### 4.1 Entry and measurement

- Lead with **Check my portfolio** and a URL field. Offer **Create a portfolio** once a draft can actually be made; earlier, use a clearly labeled pilot invitation. Preserve Browse, Face-off and Rankings. Explain that the score assesses the page, not the person.
- No sign-in to see a first public-site report. Before submission explain what is fetched, retained or listed. Do not silently enroll a newly submitted URL in public rankings. If the existing flow auto-lists, restrict the pilot to existing listings until separated. Never accept a private document link as a public site.
- Normalize the URL and reuse a fresh report with its timestamp. Concurrent requests for the same normalized site share in-flight work. Preserve existing URL safety checks, bot protections, quotas, cooldowns and budgets. Never expose an API-key field for a code check.
- Show quick facts first; label unmeasured checks pending. A client-rendered page with sparse initial HTML is not automatically missing all content. After browser measurement recalculate via the shared rubric. Never turn a timeout into zero points.
- States: invalid input, queued, measuring, partial, complete, temporarily unavailable and failed. On delay, give a resumable report link and optional completion email, separate from newsletter consent. On failure return a reason and safe retry action; preserve the last good report. Do not send legacy AI completion emails.

### 4.2 Report and ownership

Show the first three actionable fixes in impact order when available. Each has evidence, a concrete change, an explanation of what it affects, a copyable instruction and a way to recheck. If no fix is known, say so. Show measured points separately from community placement. Never promise a rank increase.

**Example:** "Your project's demo returned 404. Update the demo address or remove the broken link. Check again after deploying." After a successful recheck: "Demo now loads. Checked today." If the speed score changed too, report it separately rather than attributing both changes to the link.

- Use existing sign-in and audit existing claim logic before extending it. Require proof of control for owner-only actions, e.g. a site token or verified domain challenge. Signing in, submitting a URL or claiming practice votes is not proof. Route conflicts to manual review; support revocation and transfer.
- Separate the public report from private history, alerts and owner preferences. Keep removal and correction available without payment. A saved report link must not grant publishing rights.
- Dashboard MVP: latest measurement, outstanding fixes, previous comparable check, recheck eligibility, share link and alert preferences. Show before/after only for comparable rubric versions and measured checks. Record the fix state, not just a score delta. Extended history and scheduled monitoring can follow.
- Prefer a specific next step after success: copy a fix, save progress, share the result or give a peer feedback. Do not interrupt the first report with an upgrade modal.

**Acceptance:** an anonymous visitor receives a useful report, an owner proves control, fixes a known failing fixture and verifies it after the allowed interval. The same site cannot be taken over by a second account. Retrying or refreshing never duplicates a job or notification. A failed recheck never erases a prior success.

### 4.3 Ranking integrity

Validate the tier switch independently against [the ranking specification](../RANKING.md). Reconcile home, leaderboard, profile, grading explanation and share copy. Make the pool size, check date and counted human votes visible. Mark fewer than five counted matchups as provisional for the pilot; that label is not a statistical confidence claim. If the legacy board remains, label it as a separate vote-only view.

Hosted and external sites use the same checks and eligibility rules. No paid boost, purchased vote, subscriber multiplier, guaranteed win or forced competition entry. Do not sell Superstars or convert credits to them. Feedback experiments must not silently change the vote formula. Keep the last working board available if rollout checks disagree.

## 5. No-site journey: import → review → publish (P1)

**Promise:** turn a résumé or public GitHub profile into an editable first draft, not an automatically published biography. One free draft and one hosted site. Manual editing stays free. Target a usable preview within 60 seconds for at least 90% of supported pilot imports; measure before making a public speed claim.

1. Choose PDF résumé, public GitHub username, or manual entry. Support optional biography and project links. Show data use, provider involvement and retention before import. Start with one input path if capacity is limited.
2. Extract structured fields. Provide a manual alternative for unreadable PDFs, missing repositories, provider limits or model failures. Never manufacture job titles, employers, dates, credentials, metrics or contributions. Show conflicts side by side for the owner to resolve.
3. Let the owner edit, reorder, hide and delete content. Default phone, street address, personal references and raw résumé to hidden. Make every contact method opt-in. Do not publish repositories solely because they are public.
4. Switch among three responsive designs: text-first résumé, project gallery and case-study layout. Preview phone and desktop. A theme switch cannot change facts. Save a private draft across sessions after sign-in.
5. Require sign-in and explicit confirmation of the public fields and address. Publish to a reserved, unique hosted address; linking a custom domain is a later entitlement. The first publish does not automatically enter the directory or battles.
6. Show the public link, offer the same technical check as any external site and separately invite ranking participation. Edits create a new draft; publish atomically. Retain a last-good version for recovery. Unpublishing removes public access and invalidates cached pages. Explain separately how to remove an existing directory entry.

### Proposed implementation contract

Reuse the Next.js/Cloudflare application and existing measurement pipeline. Store validated content, not user-generated application code. Resolve hosted content by site ID and immutable published revision. Keep import provenance private; derive a public allowlist projection. Example of the editable core, not the public payload:

```json
{
  "schemaVersion": 1,
  "theme": "projects",
  "profile": {"name": "Example Developer", "headline": "Frontend developer"},
  "projects": [{"id": "p1", "title": "Transit map", "url": "https://example.org", "visible": true}],
  "experience": [],
  "skills": [],
  "contact": [],
  "directoryOptIn": false
}
```

- Logical records: owner/site, verified claim, private draft, published revision, measurement snapshot, comparison, credit entry and billing entitlement. Reuse existing tables where semantics match. Version schema and rubric independently.
- Proposed operations: import → draft ID/status; save with expected revision → new revision or conflict; publish with revision and request ID → stable URL; unpublish → confirmation. Server checks ownership on every write. A stale tab must not overwrite newer work.
- Limit upload size and type; strip active content, restrict links to supported schemes and render text safely. Do not accept arbitrary scripts, CSS or HTML. Isolate hosted pages from authenticated application cookies. Raw résumé files should be discarded after parsing, including failed jobs; verify cleanup and provider retention before accepting real documents. No raw files, prompts or extracted résumés in analytics or logs.
- Compare a low-cost structured extraction model with a deterministic fallback using consented or synthetic fixtures. Evaluate unsupported claims, missing fields, latency and cost per accepted draft. Require zero invented claims in the release fixture set; never silently substitute a more expensive provider. Model choice is open.

**Acceptance:** a sparse profile can be published without fabricated filler; a conflicting import requires review; private fields are absent from HTML, metadata and share cards. Refreshing publish creates no duplicate site. An owner can correct, republish, unpublish and delete. Screen-reader labels, keyboard flow, focus and no horizontal overflow at 360px are release checks.

## 6. Community feedback and credits (P2, experiment)

**Hypothesis:** an owner who just received help will make useful comparisons in exchange for another improvement. Test this before building a store. Keep browsing and voting available to people who do not need a portfolio.

After a valid decision, ask "What made the difference?" Offer project evidence, clarity, design, navigation or messaging. Allow skip and a separate broken-preview report. Vary left/right placement. Do not reveal the crowd preference before voting. Give owners aggregated reasons with sample sizes; suppress summaries below ten distinct reviewers. These are peer preferences, not hiring predictions.

| Pilot action | Credits | Rule |
| --- | ---: | --- |
| Eligible account activation | +20 | Once, after verification; first free report and draft do not depend on it |
| Accepted signed-in comparison | +1 | Maximum 20 base vote credits per day |
| Assigned structured review | +5 | Includes a specific observation and suggested action; two per day, after acceptance. A reason tap alone does not qualify. |
| Rewrite one section | −5 | Preview and accept or discard; never overwrite silently |
| Improvement plan | −10 | Explain measured issues and suggest concrete edits |
| Additional generated draft | −20 | Existing draft preserved until replacement confirmed |

Begin with **ten accepted votes unlock one plan** behind a pilot flag. If the initial grant is enabled, measure earned redemptions separately. No credit packs in the first experiment. No reward for practice votes, self-comparisons, duplicates, invalidated votes or matching the majority. Honor existing account eligibility and vote caps. New users blocked from official voting must still be able to use the free product.

Use an append-only ledger with a unique source event per grant, atomic spend, reservation for async work and reversal on provider failure. Never allow a negative spendable balance, transfers, cash-out, conversion to voting power or duplicate grants after retries. A successful preview consumes the disclosed amount; owner rejection does not trigger another charge. Show balance, history, caps and costs before confirmation.

**Experiment:** compare eligible sessions with and without the reward prompt. Track distinct reviewers, valid comparisons per reviewer, return rate, skips, unusually rapid decisions, side bias, reports and cost per redeemed plan. Manually review a sample before expansion. Pause rewards if low-effort behavior increases materially, costs exceed the approved cap or duplicate grants occur. Keep legitimate voting working. If the audience is too small for a comparison, report raw counts and interviews, not a claimed lift.

## 7. Commercial offer (P3)

Prices are hypotheses in USD, not current offers. Test the value proposition in interviews and a clearly labeled interest flow before implementing checkout. Never imply a purchase has occurred. Real payment is stronger evidence than joining a list.

| Offering | Proposed terms | Value |
| --- | --- | --- |
| Free | $0 | First report and draft, one branded hosted site, three layouts, manual edits, basic comparison, community participation and earned usage |
| Pro | $7.99 monthly or $59 annually | Connect an owned domain, remove branding, scheduled checks, longer history, usage allowance and actionable analytics. Add premium layouts and peer benchmarks when ready. |
| Improvement package | $9.99 once, separate test | A prioritized plan, tailored copy suggestions and one verified follow-up report. No auto-renewal. |

**First paid test:** offer one product at a time. If domain support and monitoring are not reliable, start with a manually fulfilled one-time package, disclose the delivery window and cap orders at support capacity. If owners repeatedly recheck and request alerts, prioritize monthly Pro. Test annual billing only after cancellation and renewal behavior are understood. Do not sell roadmap features. Do not charge to correct a factual error.

**Billing acceptance:** publish exact benefits, credit allowance, monitoring frequency, usage limits, renewal and refund terms before taking money. Update the existing free-only terms, privacy notice, support process and deletion workflow first. Verify successful, failed, duplicate, delayed and refunded payments in test mode. Derive entitlements from verified provider events, not the browser return page. Reconcile periodically. Provide receipts, cancellation and an explicit downgrade date. On downgrade keep the free site and edits; notify before detaching a custom domain and provide the fallback address. Roll back new sales independently of existing paid access.

**Unit economics:** record model usage, captures, storage, bandwidth, emails, payment fees, support time and failed retries. Track cost per completed report, published site, active free user and paying customer. Monthly contribution = recognized revenue less variable costs across free and paid usage. Separately report fixed costs and founder time. Approve daily spend caps and circuit breakers before testing real traffic. Do not assume extraction cost equals total cost.

### Alternatives worth retaining, not simultaneous offers

- Test a $19.99 non-renewing 30-day career sprint if users want résumé/GitHub consistency checks, project rewrites and intensive short-term help. Differentiate from the single $9.99 review. Small usage packs from $2.99 only after measured demand and fee analysis.
- For an India pilot, interview local developers and test ₹299–399 monthly, ₹2,499 annually, ₹99 for a pack or ₹999 for a sprint separately. The earlier roughly ₹1,848 idea needs a defined duration and scope. None of these figures establish willingness to pay.
- Validate positioning against developer builders such as [Getfolio](https://getfolio.dev/), [Devfol.io](https://devfol.io/), [Livefolio](https://livefolio.me/) and general builders such as [Framer](https://www.framer.com/pricing). Recheck current offers before pricing. Test whether users choose comparative feedback over templates alone.

## 8. Instrumentation and decision rules

Instrument before changing entry points. Use pseudonymous actor/session IDs, event IDs, timestamps, cohort, device class, entry source, experiment arm, stage, duration, success/failure reason and rubric version where applicable. Omit raw URLs, contact details, tokens and résumé content. Separate internal QA and bots. Deduplicate authoritative completion events on the server.

| Journey | Events | Decision |
| --- | --- | --- |
| Acquisition | homepage_view, entry_selected, signup_completed | Which source and intent produce an outcome, not just a click? |
| Existing site | grade_started, grade_completed, grade_failed, portfolio_claimed, fix_prompt_copied, portfolio_rechecked, fix_verified, report_shared | Is the barrier measurement, ownership or acting on feedback? |
| Builder | builder_started, import_failed, builder_completed, portfolio_published, portfolio_unpublished | Do users trust and publish the draft? |
| Feedback | battle_completed, reason_submitted, review_accepted, credit_granted, credit_redeemed, credit_reversed | Are more distinct people giving useful feedback? |
| Revenue | upgrade_clicked, checkout_started, subscription_started, package_paid, subscription_cancelled, refund_issued | Which offer converts and retains after costs? |

Report weekly by acquisition cohort. Completion = distinct successful report requests / valid requests started, with cached and fresh split. Publish rate = first publishers / distinct owners with a usable draft within seven days. Fix rate = owners verifying a fix / owners receiving at least one actionable failure within 14 days. D7 and D30 retention = activated owners returning for a meaningful action in days 7–13 and 30–36 respectively; use only mature cohorts. Paid conversion = unique first-time buyers / eligible activated owners shown that offer in the same 30-day window. Report denominator and sample size alongside each percentage.

### Eight-week validation targets, not forecasts

| Cumulative pilot metric unless noted | Initial | Stretch |
| --- | ---: | ---: |
| New registered users | 250 | 1,000 |
| Distinct sites with visitor-initiated completed reports | 500 | 2,000 |
| Verified external claims | 100 | 300 |
| Owners generating a first draft | 100 | 500 |
| First-time publishers | 50 | 250 |
| Additional counted comparisons | 2,500 | 10,000 |
| Distinct non-team buyers, net of full refunds | 10 | 50 |
| Illustrative MRR if all buyers remain on monthly Pro | $79.90 | $399.50 |

Actual MRR includes active monthly plans plus annual subscriptions divided by 12, never one-time purchases. At $7 realized monthly recurring revenue per subscriber, 100 subscribers means $700 MRR before costs. This is arithmetic, not a growth forecast.

**Decision gates:** use these as proposed stop rules, not statistically validated thresholds.

1. Before wider grading release, at least 18 of 20 supported test submissions must deliver a usable report, with no privacy or ranking-integrity failures. Separate unreachable-site tests must deliver honest errors.
2. Before adding more builder features, at least four of five observed no-site developers should reach preview unaided and three should choose to publish or identify a specific blocker. For existing-site sessions, four of five should find and explain one fix unaided. Address repeat blockers before buying traffic.
3. After 20 usable drafts, fewer than five publishes triggers interviews and a pause on new themes. If users copy fixes but never recheck, test reminders and simpler verification before adding analytics.
4. At week eight, ten independent paid buyers justify further testing, not a claim of product-market fit. If fewer than ten buy, separate low exposure from weak conversion. With fewer than 50 qualified offer views, focus on distribution; otherwise interview non-buyers and revise the offer. If one-time sales dominate, do not count them as evidence for Pro retention.

## 9. Delivery plan and launch checklist

This is a sequence for two parallel workstreams, not eight unconditional release dates. If capacity slips, cut theme variety, reason modes, credit packs and subscription breadth before measurement quality, privacy, accessibility or user testing.

| Week | Platform | Experience and distribution | Exit evidence |
| --- | --- | --- | --- |
| 1 | Grader trace, events, tier comparison | Phone prototype, fixtures, ten recruits | Tickets 01–07 have owners, staging evidence and interview dates |
| 2 | Limited grader and claim release | Observe report use, simplify fixes | One external owner verifies a real improvement; grading gate passes |
| 3 | Import, schema, draft persistence | Original layouts and review flow | Sparse and conflicting inputs handled safely |
| 4 | Hosted publishing and unpublishing | Observe five first-time builders | A stranger publishes a real site and can take it down |
| 5 | Limited reward experiment and ledger | Mobile comparisons and optional reasons | One genuine earned redemption; replay tests pass |
| 6 | Entitlements or capped one-off fulfillment | One explicit paid offer with support terms | Test transactions and first real purchase attempt measured |
| 7 | Alerts, costs and reliability | Run one free themed challenge, publish opt-in examples | Acquisition and support cost by channel available |
| 8 | Reconcile revenue and outcomes | Interview buyers, non-buyers and drop-offs | Written continue, revise or stop decision per feature |

**Distribution:** recruit through developer communities, instructors and permission-based newsletter readers. Ask participants to bring a real job application or project. Observe before explaining. Ask "What would you send an employer today?", "What did you change?" and "What would make this worth keeping next month?" Invite opt-in before/after stories and shareable badges linking to dated reports with the correct comparison pool. Never bulk-email indexed owners or publish private feedback.

**Release controls**

- [ ] One independently reversible PR per capability. Follow [AGENTS.md](../AGENTS.md); do not hand-edit releases. Test both flag states. Confirm production settings, monitoring, budget and rollback owner.
- [ ] Run fixture, integration and mobile end-to-end checks for success, slow jobs, failure, replay, ownership boundaries, stale edits and deletion. Test an external site and a hosted site with equivalent evidence for equal scoring.
- [ ] Compare pre/post launch completion, latency, error categories, spend and complaint counts. Pause the affected capability on private-data exposure, incorrect entitlements, duplicate charges or ranking contamination. Preserve reports, live sites and valid paid access.
- [ ] Disable new imports, rewards or checkout independently; drain or cancel pending jobs, reconcile reservations and communicate affected outcomes. Never roll back by deleting user content or vote history.
- [ ] Meet weekly for decisions; otherwise use PRs and short written updates: evidence, blocker, next experiment. At the end of each week record actual counts, costs, decisions and what was cut.

## 10. What comes after the pilot

| Opportunity | Smallest useful test | Do not build until |
| --- | --- | --- |
| Better battles | Alternate five-second clarity, project detail, mobile and before/after comparisons. Keep different questions out of overall ELO unless separately validated. | Classic comparisons have enough reviewers for useful samples |
| Weekly competitions | Start free: React, junior, minimal, AI engineering, most improved, mobile, open source or best project story. Publish only credible results. | Enough eligible participants; sponsorship clearly labeled and separate from judging |
| Advanced intelligence | Compare similar roles and rubric versions, track broken links, uptime, project clicks, résumé downloads and contact clicks. Offer GitHub updates as approval-required drafts. | Owners return and ask for ongoing help; comparable sample and consent exist |
| Portable portfolios | Source export, richer themes, testimonials, multiple variants and creator-licensed templates. Test $9–39 templates with a disclosed commission. | Publishers request portability or variety; creator permission is explicit |
| Education | Pilot a cohort dashboard, peer assignments and progress reports with one instructor. Test $49–199/month by cohort size. | An instructor commits a real cohort and privacy requirements are resolved |
| Talent discovery | Opt-in directory with roles, skills, availability, location/time zone, saved lists and contact preferences. | Both candidates and employers request introductions. Never equate site rank with engineering ability |
| Other disciplines | Designers first, then data/AI, motion, video and other digital roles. Preserve multilingual and template-based sites; use role-specific checks and discovery sources. | Each cohort has relevant examples and its own defensible rubric |

Keep display ads, paid entry, paid placement, generic AI blogging, a full drag-and-drop editor, automatic LinkedIn scraping, native apps and major discovery rewrites outside this sprint. If promotion is ever tested, it belongs in a separately labeled discovery surface, never organic rank. Prefer mobile web before an installable experience. No code generation per customer or unrestricted custom scripts in the MVP.

## 11. Decisions for kickoff

1. Confirm the two workstream leads, review responsibility, available hours and daily spend cap. Resolve ownership, decision rights and access privately before expanding production privileges.
2. Approve the indexed-only fallback and whether new measurement can run without public enrollment. Default to no new listing without consent.
3. Choose the initial import source, hosted address strategy and proof-of-control method. Default to public GitHub plus manual entry if document handling is not ready.
4. Pick one offer to test based on interview evidence. Set the exact fulfillment promise, included usage and support owner before accepting payment.
5. Replace the stale roadmap sections with links to accepted decisions after review. Keep current ranking rules authoritative.

**Next action after approval:** open tickets 01–07, assign the two leads and schedule the first observed grading session. Bring a real URL, record where the owner stalls and ship the smallest change that lets them verify a fix.
