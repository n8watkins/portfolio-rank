# Portfolio builder

The builder turns a résumé or a public GitHub account into a portfolio draft the owner reviews, then draws it as a page in one of three designs.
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
| `lib/builder/schema.mjs` | The versioned content schema: `validateContent`, `publicProjection` (an allowlist), `publishBlockers`, `resolveConflict`, `emptyDraft`. |
| `lib/builder/render.mjs` | `renderPortfolio(content, design, { images })`: one self-contained HTML document with no script, for the designs `resume` (Folio), `gallery` (Studio), `casestudy` (Casebook) and the not yet offered `night` (Night). `images` maps a project id to a data: screenshot. |
| `lib/builder/designs/` | One file per design, `parts.mjs` (escaping, links, contact, the page shell) and the generated `fonts.mjs` (OFL fonts, Latin subsets, embedded as data: URIs so a page fetches nothing). |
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

## Tests

- `tests/builder.test.mjs`: schema, projection, conflicts, rendering and escaping.
- `tests/builder-import.test.mjs`: résumé (text and a generated PDF) and GitHub imports against stubbed Gemini and GitHub answers.
- `tests/builder-ui.test.mjs`: the designs in headless Chromium at 360 to 1280px, keyboard focus, no outside requests.

## Not built yet

Sign-in and saved drafts, the editor, hosted publishing on its own domain (isolated from the site's cookies), and checking a published page with the same measurement as any other site.
