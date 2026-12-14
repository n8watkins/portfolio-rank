# Portfolio builder

The builder turns a résumé or a public GitHub account into a portfolio draft the owner reviews, then draws it as a page in one of four designs.
It is the foundation of the "no-site journey" in the commercialization PRD (§5).
Everything here is behind `BUILDER_ENABLED` in `wrangler.jsonc`, `"false"` until the owner turns it on.

## Principles

- Code builds the page; AI only writes words, and only words the source supports.
- Never invent a job title, employer, school, credential, date, number, link or skill.
- Hosted pages are drawn from validated content, never from user HTML, CSS or script.
- Private details (phone, street address) are hidden by default, and every contact method is opt-in.
- The raw résumé lives only for the length of one import call; nothing stores or logs it.

## Files

| File | What it does |
| --- | --- |
| `lib/builder/schema.mjs` | The versioned content schema: `validateContent`, `publicProjection` (an allowlist), `publishBlockers`, `resolveConflict`, `emptyDraft`, and the checks for a project's `screenshot` (`cleanScreenshot`) and the page's `accent` (`cleanAccent`). |
| `lib/builder/render.mjs` | `renderPortfolio(content, design, { credit })`: one self-contained HTML document with no script, in the design `gallery` (Studio, the default), `resume` (Folio), `casestudy` (Casebook) or `night` (Night). `credit` (on unless `false`) adds the "Made with PortfolioRank" footer link free pages carry. |
| `lib/builder/designs/` | One file per design, `parts.mjs` (escaping, links, contact, the page shell and its policy `PAGE_CSP`), `color.mjs` (the accent and its contrast checks) and the generated `fonts.mjs` (OFL fonts, Latin subsets, embedded as data: URIs so a page fetches nothing). |
| `lib/builder/resume.mjs` | Résumé import: `extractResumeText` (PDF through unpdf, or text), `parseResumeDeterministic`, `importResume` with the Gemini step and `checkSupport`. |
| `lib/builder/github.mjs` | GitHub import: `listRepos`, `importRepos` for the repositories the owner picks, `readmeSummary`, `mergeGithubProjects`. |
| `lib/builder/flag.mjs` | The switch, and the rule that the fixture preview is local only. |
| `lib/builder/fixtures/` | Synthetic drafts: complete, sparse and conflicting. |
| `app/build/` | The fixture preview: `/build` and `/build/<fixture>/<design>`, only with the switch on in `next dev` or the test build. |

## How an import works

1. Code reads the name, contact details, section boundaries, dates and the skills list.
   Contact details never come from the model, and all of them start hidden.
2. Gemini (`gemini-3.5-flash-lite` through `pipeline/gemini.mjs`, prompt `builder-resume-v1`) structures jobs, schools and projects, and may write a headline and a short summary.
   The résumé goes between markers as data, after the rules.
3. `checkSupport` holds every returned field against the résumé text.
   A field that is not there is removed and listed in `flags` with a reason the owner can read.
4. Without a model, or when it fails, the draft is code's reading alone and the owner fills in the rest.

GitHub import uses the public API without sign-in (60 requests an hour per address).
Listing costs one request; each chosen repository costs two (languages and README).
Nothing is added to a draft until the owner picks repositories, and nothing is published because it is public.
When a résumé project and a repository disagree on a summary or link, both versions become a conflict, and a draft with an open conflict cannot be published.

## Pictures, colour and the credit line

- A project's `screenshot` is a picture the builder stored: a `data:` PNG, JPEG or WebP whose bytes really are that type, at most 300 KB each and 2 MB per draft.
  An outside address is refused, so a published page never fetches anything and cannot be made to show a picture someone swaps later.
  The renderer checks it again, and a project without one gets a poster set from its own name (Studio, Night) or no picture (Folio, Casebook).
- The accent starts from the person's name (a hue that never changes) in Studio and Night, and from the design's own colour in Folio and Casebook.
  The owner may set `accent` (`#rrggbb`); it is used in each light or dark mode only where it reaches 4.5:1 against that mode's background (and the button text on it), otherwise the starting colour is.
- Free hosted pages end with a small "Made with PortfolioRank" link to the site; `renderPortfolio(..., { credit: false })` drops it for a paid plan later.

## Hosting

Proposed (not built yet): each published page at `<slug>.portfoliorank.dev`, its own origin, served from the same Cloudflare zone.
Slugs are lower-case letters, digits and hyphens, and names the site uses or might (`www`, `api`, `admin`, `app`, `mail`, `sites`, `static` and the like) are reserved.
`sites.portfoliorank.dev/<slug>` would also work and needs no wildcard certificate, but gives every page one shared origin.

Why a subdomain of the main site is safe here:

- The site's cookies are host-only.
  Auth.js (`auth.ts`) sets no cookie options, so its session and CSRF cookies carry no `Domain` attribute, and neither does any cookie the site sets itself (`lib/rater.ts`, `lib/grader/server.ts`, `lib/polls/server.ts`, `app/report/print/route.ts`).
  A browser sends a host-only cookie only to `portfoliorank.dev` itself, never to `<slug>.portfoliorank.dev`, so a hosted page never receives a visitor's session.
- A hosted page runs no script.
  Its policy (`PAGE_CSP`, sent as a header too when hosting is built) has `default-src 'none'` and no `script-src`, so no inline, injected or outside script runs, and the markup never contains one: the page is drawn by code from validated fields, every string escaped.
  So a page cannot set a cookie for `.portfoliorank.dev` (cookie tossing) or read anything of the main site's.
- The host that serves pages must never send `Set-Cookie`, for the same reason.

`tests/builder-hosting.test.mjs` keeps the first two true: it fails if `auth.ts` gains cookie options or a domain, if any cookie the site sets gains a `Domain` attribute, or if a rendered page's policy (or the preview route's header) ever allows script.
If either has to change, move hosted pages to a domain of their own first.

A domain of their own stays open for later (a separate registrable domain, such as a `.page` or `.site` name), which also keeps any abuse on a hosted page away from `portfoliorank.dev`'s reputation, and an owner's own domain pointed at their page is a natural paid feature.

## Tests

- `tests/builder.test.mjs`: schema, projection, conflicts, screenshots, accent colour, the credit line, rendering and escaping.
- `tests/builder-hosting.test.mjs`: the cookie and script rules that make subdomain hosting safe (see Hosting).
- `tests/builder-import.test.mjs`: résumé (text and a generated PDF) and GitHub imports against stubbed Gemini and GitHub answers.
- `tests/builder-ui.test.mjs`: the designs in headless Chromium at 360 to 1280px, keyboard focus, no outside requests.

## Not built yet

Sign-in and saved drafts, the editor (including uploading screenshots and picking the accent), hosted publishing (see Hosting), and checking a published page with the same measurement as any other site.
