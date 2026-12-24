# Hosted pages on a domain of our own

What we found about giving people `theirname.<our domain>`, what the owner approved, and what to build next.
Facts were read on 2026-12-24 and each has its link; check prices and limits again before relying on them.
No domain is chosen or bought, and nothing here is built.
This repository is public: keep candidate names out of it.

## Approved by the owner (2026-12-24)

- We offer names for pages we draw and host ourselves, made with [the builder](BUILDER.md).
- They live on a separate domain, never under `portfoliorank.dev`.
- Forwarding a name to a portfolio someone already has comes later, if at all: its target can change after we checked it.
- Names that people point anywhere they like are ruled out.
- A name belongs to the account, not to the GitHub username, because usernames change hands.
- Buying a domain, changing DNS and starting the build each still wait for the owner's yes.

## What we found

### Cloudflare

| Question | Answer |
| --- | --- |
| Wildcard address | [Every plan can create and proxy one](https://developers.cloudflare.com/dns/manage-dns-records/reference/wildcard-dns-records/) |
| Certificates | [Free for the domain and one level below it](https://developers.cloudflare.com/ssl/edge-certificates/universal-ssl/limitations/): `name.domain` is covered, `blog.name.domain` is not |
| Routing | [`*.domain/*` matches every name](https://developers.cloudflare.com/workers/configuration/routing/routes/), so one route serves everyone and the [limit of 1,000 routes](https://developers.cloudflare.com/workers/platform/limits/) does not matter |
| Requests | [10 million a month are included in Workers Paid, then $0.30 per million](https://developers.cloudflare.com/workers/platform/pricing/), shared with the main site |
| Registrar | [Sold at cost](https://developers.cloudflare.com/registrar/) and [not refundable](https://developers.cloudflare.com/registrar/faq/) |
| People's own domains, later | [100 hostnames included, then $0.10 each](https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/plans/) |

The live [price table](https://pricing.registrar.cloudflare.com/) refused an automated read, so confirm a domain's first-year and renewal price at checkout.

### Why a separate domain

- On 2025-09-25 Google flagged [all of statichost.eu for about six hours](https://www.statichost.eu/blog/google-safe-browsing/), after phishing sites appeared on its free subdomains.
  It then moved its customers' sites to a separate domain.
- Our pages hold no user HTML, CSS or script, which leaves much less room for that, but text and links can still mislead.
- Google's advice for sites that host other people's pages is [a clear abuse policy, a way to report, `noindex` on new pages and monitoring](https://developers.google.com/search/docs/monitor-debug/prevent-abuse).

### Public Suffix List

- It tells browsers that names under a domain belong to different people, so [cookies are not shared between them](https://publicsuffix.org/learn/).
- **Do not apply at the start.** Our pages set no cookies, and the list [usually declines projects without thousands of users](https://github.com/publicsuffix/list/wiki/Guidelines).
- It also wants more than two years left on the registration, so registering for three years keeps the choice open.

## Rules to build in (proposed)

- **Reserved names:** `admin`, `login`, `mail`, `www`, `api`, `support`, `billing`, `security`, our own name and well-known brands.
- **Reports:** a "Report this page" link on every page, an abuse address, and a switch that takes one page down at once.
- **Search:** a new page starts as `noindex`.
- **Deleted account:** the page goes at once, and its name stays locked for 12 months.
- **No cookies and no script** on the hosted domain, as [BUILDER.md](BUILDER.md) already requires.

## What to build next (recommended, not approved)

**Finish the builder before adding anything else new.**
The import, the fact check and four designs are built and tested, but nobody can save, edit or publish a page, so none of that work reaches a person yet.
The subdomain is the last step of the builder, not a project of its own.

| Step | What | Done when |
| --- | --- | --- |
| 1 | The owner looks at the four designs on a phone and a desktop | Done 2026-12-24: all four stay (Studio, Folio, Casebook, Night) |
| 1b | Studio and Night: a project without a screenshot gets a large, mostly empty card that repeats its name; make it much smaller or drop it (proposed) | A page with no screenshots does not look unfinished |
| 2 | Settle how a résumé is read (see below) | No résumé can reach Gemini's free tier |
| 3 | Sign-in and saved drafts | A draft belongs to one account, and goes when the account is deleted |
| 4 | The editor: fix the text, settle conflicts, add screenshots, pick the colour, see a preview | Someone can go from import to a page they are happy with, on a phone |
| 5 | Publishing on the new domain, with the rules above | A test account can publish, change, unpublish and be taken down |
| 6 | A few invited people | They publish without help, and the owner decides whether to open it |

Each step is its own pull request or two, behind `BUILDER_ENABLED`.
Buy the domain before step 5; earlier only protects the name.

**Step 2 matters most of the hidden ones.**
[DECISIONS.md](DECISIONS.md) accepts Gemini's free tier because only public portfolio content reaches the model, and Google asks people not to send personal information there.
A résumé is private.
Use a paid key with a hard cap for the import, or ship with the reading that uses code alone, which already works without a model.

**Alongside it:** the small jobs in [HANDOFF.md](../HANDOFF.md), and listing the sites already approved once the owner says yes.

**Leave for later:** finding more portfolios (thousands of addresses already wait to be checked), forwarding, people's own domains, and the Public Suffix List.
