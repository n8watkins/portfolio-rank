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
- People never add their own HTML, CSS or script, which leaves much less room for that, but text and links can still mislead.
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
- **No cookies** on the hosted domain, and no script in the four fixed designs, as [BUILDER.md](BUILDER.md) already requires.

## What to build next

The build order is in [BUILDER-CUSTOM.md](BUILDER-CUSTOM.md): one-of-a-kind pages made with a top AI model, proved before sign-in and publishing are built.
The domain is needed in its phase 5; buying it earlier only protects the name.
Those pages carry script, so the "no script" rule above holds for the four fixed designs, and the custom pages run in the box that document describes.

**Leave for later:** finding more portfolios (thousands of addresses already wait to be checked), forwarding, people's own domains, and the Public Suffix List.
