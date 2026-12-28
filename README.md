# PortfolioRank

**The best developer portfolios. Ranked.**

3,000+ community-curated developer portfolios - browsable, searchable, and ranked
by code checks of each page and head-to-head votes instead of alphabetical order.

🌐 **Live: [portfoliorank.dev](https://portfoliorank.dev)** · ☕ [Support on Ko-fi](https://ko-fi.com/n8watkins)

## Origin

It started with this tweet by [Ali Spittel](https://twitter.com/ASpittel), which inspired
[Emma Bostian](https://github.com/emmabostian) to create
[developer-portfolios](https://github.com/emmabostian/developer-portfolios) - the
community list this project is built on:

<a href="https://twitter.com/ASpittel/status/1171604728951779328">
	<img width="597" alt="Ali Spittel's tweet: asking developers to share their portfolios" src="assets/ASpittel_tweet.png">
</a>

## Why

The original list is an incredible community resource - thousands of contributors since
2019 - but it's a README sorted A→Z. Nobody can find the *good* ones. PortfolioRank gives
the dataset a real frontend and a ranking system:

- **Browse** - card grid of every portfolio, searchable by name, role, or domain,
  each linking to a detail page with its screenshot, scores, and what to fix
- **Face-off voting** - two portfolios side by side, pick the better one; from a
  portfolio's fifth vote on, people's votes move its place (the votes-only ELO board is
  at `/top/votes`)
- **Code checks score** - code measures every site out of 100 (speed, accessibility,
  a share card, project links that load, resume, GitHub, contact, own domain) and that
  score sets where it starts; people's votes refine it, and no AI model grades a page
  ([RANKING.md](RANKING.md))
- **Objective scorecards** - real Lighthouse scores (via PageSpeed Insights) and polish
  checks for every site
- **Its own cleanup** - every site on the list is checked every night; one that keeps
  failing is hidden, a day after its first failed check at the earliest, until it works
  again, and one still failing after 90 days leaves the list and is shown with the reason
  at `/removed`

The whole pipeline runs itself - see [AUTOMATION.md](AUTOMATION.md) for the data flow
and the daily GitHub Actions, [docs/ROADMAP.md](docs/ROADMAP.md) for the roadmap, and
[GRADING_CRITERIA.md](GRADING_CRITERIA.md) for exactly how sites are graded.

## Development

```bash
npm install
npm run dev   # → http://localhost:7678
```

Next.js (App Router) + Tailwind. Data lives in `data/feed.json`; pipeline scripts in
`pipeline/`.

## Security

Vote integrity is the thing this project protects hardest - a leaderboard nobody trusts is
worthless. Votes are atomic (a `UNIQUE` constraint + a single write transaction, so
concurrent requests can't race past the dup-check or daily cap), official votes require
signing in, with GitHub or a one-time link sent by email (one person, one vote per
matchup), the URL-inspection endpoint is SSRF-hardened (manual redirect validation +
private-address blocklist), and the usual defense-in-depth basics are in place (security
headers, env-only secrets, parameterized SQL).

I also wrote about building it - using AI to turn a static list into something fun to
browse, and the design (and security) decisions along the way:
[**Making a Giant List Actually Fun to Browse**](https://n8builds.dev/blog/making-a-giant-list-fun-to-browse)
on n8builds.dev.

## Data & credit

Portfolio data originates from
[emmabostian/developer-portfolios](https://github.com/emmabostian/developer-portfolios),
curated by Emma Bostian and 1,700+ contributors - go star it. The raw list is mirrored in
[`data/PORTFOLIOS.md`](data/PORTFOLIOS.md); `data/feed.json` is the structured version.
Want your portfolio included? Add it there via PR and it'll flow into PortfolioRank on
the next sync.

All code here is MIT-licensed. Rankings are opinions (from code checks and people's votes), not
judgments of the developers themselves - every site on this list shipped, which is more
than most.
