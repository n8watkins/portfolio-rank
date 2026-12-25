# The page maker's trial tool

Phase 1 of the plan in `docs/BUILDER-CUSTOM.md` (pull request 462): find out whether a top AI model can make portfolio pages people would show off, and what one really costs.
It runs on one computer. Nothing here is part of the site: no route, no switch, nothing published.

## Try it

It needs a paid `ANTHROPIC_API_KEY` with a spending limit set in the provider's console, and Google Fonts reachable.
The people are invented (`people/`). Do not use a real person's details yet: the plan has consent before that (phase 3).

```bash
node scripts/builder-custom.mjs directions --person ines
```

```bash
node scripts/builder-custom.mjs compare --cap 50
```

Add `--style sleek`, `immersive`, `work` or `drawn` to get three ideas of one kind instead of one idea of each kind.
A person's file may name a project picture by its path (`people/dana.json` does), as a PNG, JPEG or WebP of at most 300 KB.

The top of `scripts/builder-custom.mjs` lists every command.
Pages, pictures and the spending ledger go to `builder-runs/`, which git ignores.
`check FILE --person NAME` runs the checks alone and costs nothing.

## Files

| File | What it does |
| --- | --- |
| `brief.mjs` | The interview questions, and a person's answers and approved facts as one brief. Contact details become tokens such as `{{email}}`, so the model never sees them. Project pictures become tokens too, and the model sees each picture beside its token. |
| `kinds.mjs` | The person's field and the kind of page. Any kind is open to anybody; the field sets how wild it may be and what the people who hire there trust. |
| `people.mjs` | Reads a person's file and the pictures it names. |
| `prompts.mjs` | What the model is asked at each stage, and the rules a page must meet. |
| `model.mjs` | The only place that talks to a paid model: prices, spending caps, the ledger. |
| `page.mjs` | Takes the page out of an answer, fills in contacts and pictures, embeds up to three Google Fonts families. |
| `box.mjs` | The safety box a page runs in, and the local server for it. |
| `check.mjs` | What code can tell about a page: facts, phone, keyboard, reduced motion, safety, words that are cut in two or covered. It also photographs the page from top to bottom on a desktop and a phone, then what moves by itself and what the first four buttons do, for the model to review. |
| `make.mjs` | The steps in order: ideas, first screens, page, review. |
| `review.mjs` | The page for voting without knowing which model made what. |

## The box

A made page is untrusted code, even though our own model wrote it.
Four things hold it, each tested in Chromium (`tests/builder-custom-box.test.mjs`):

- a frame with `sandbox="allow-scripts"` and nothing more;
- a policy that allows no connection, form or outside file;
- a small script of ours that runs before the page's own, removes WebRTC and allows no nested frame, because no page policy covers WebRTC and a nested frame brings a fresh copy back;
- a shell that opens links only after a tap, and only to addresses in the approved facts.

Safari and Firefox are not tested. The third part leans on Trusted Types, so check that each browser has it before any page is public.

A browser can start a sandboxed frame before it has a size, about 1 load in 25 when measured.
A page that measures itself then draws into nothing, so our script waits for a size and restarts the page.

## Which model

Opus, unless a command names another (`DEFAULT_MODEL` in `model.mjs`).
On 2026-12-24 the owner saw a page by Opus and one by Fable for each of the five invented people, and at first said they would show off all ten.
A day later they took that back: the pages are too arty, too jagged, and poor portfolios, above all for people in tech.
The instructions had asked for one wild idea to carry the whole page.
Now the work comes first, the field sets the limits, and there are four kinds of page.
On 2026-12-25 the owner saw one of each kind for one invented engineer (`people/dana.json`, by Opus) and approved building the tool this way.
Only a person in tech with good screenshots has been judged; the lines for the other fields in `kinds.mjs` are a first guess.
The comparison of models settled nothing about quality, so Opus is the default only because it costs less.
All these pages were made with this tool's prompts and checks on a Claude plan, not with an API key, so the real cost of a page is still to be measured.

## What it does not do yet

- See every overlap. It reports words with something solid drawn over them, but not words drawn on top of a picture they should be beside, or anything under a canvas or a gradient. The model has to notice those in the pictures.
- Photograph more than 12 screens of a page in each size. A longer page gets gaps between pictures.
- Ask the interview: the answers are in the files.
- Notice an invented claim made of ordinary words, or a number written as a word. A person must read the page.
- Compare a page with earlier ones for sameness, or time it on a slow phone.
- Judge whether a project picture is any good, or help somebody who has none beyond type, layout and diagrams.
- Try models from other companies.
- Hand a refused request to another model. That is on purpose: the comparison would no longer know who made the page.
