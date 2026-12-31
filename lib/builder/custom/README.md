# The page maker's trial tool

Phase 1 of the plan in `docs/BUILDER-CUSTOM.md` (pull request 462): find out whether a top AI model can make portfolio pages people would show off, and what one really costs.
It runs on one computer. Nothing here is part of the site: no route, no switch, nothing published.

## What a good page is

The owner has judged every page so far, and `taste.mjs` holds each verdict and what it taught.
The pages that got a yes are two things at once:

- **A world.** A place or an object with real light, depth and colour, alive on the first screen.
- **A mechanism.** The one thing the visitor does there is what the person does for a living. A data scientist's dial pulls a tangle of threads into one clear line.

A world alone was "interesting, just too simple of a concept". A mechanism alone was something nobody wanted to touch.
Every project is then another use of the same idea, with its own thing to do.

Each step that has an opinion reads those verdicts, and the builder sees a picture of the pages that got a yes (`level.jpg`).
**After a new vote, add a line to `taste.mjs`.** That is how the page maker learns.

## Make a page

The people are invented (`people/`). Do not use a real person's details yet: the plan has consent before that (phase 3).

With a paid `ANTHROPIC_API_KEY` that has a spending limit in the provider's console:

```bash
node scripts/builder-custom.mjs make --person ines
```

On a Claude plan and without a key, ask Claude Code to run the workflow `portfolio-page` with `{ "people": [{ "person": "ines", "run": "builder-runs/ines" }] }`.
It does the same steps with the same instructions (`.claude/workflows/portfolio-page.js`).
With several people it thinks for all of them at once, and then makes one page after another.

Then try the page and vote:

```bash
node scripts/builder-custom.mjs open --run builder-runs/ines
```

Both need Google Fonts reachable.
A person's file may name a project picture by its path (`people/dana.json` does), as a PNG, JPEG or WebP of at most 300 KB.
Add `--style sleek`, `immersive`, `work` or `drawn` when somebody asks for a look.
The top of `scripts/builder-custom.mjs` lists every command. `film` and `check` cost nothing.
Pages, pictures and the spending ledger go to `builder-runs/`, which git ignores.

## The steps

| Step | Who does it | What happens |
| --- | --- | --- |
| Ideas | Three designers who never see each other's work | Three ideas each. One starts from the change the person's work makes, one from the place they love, one from their projects |
| Pick | A judge who wrote none of them | Scores all nine, picks one and makes it better |
| Build | A builder | Writes the page, films it, looks, and changes it until it holds up |
| Critic | Somebody who has never seen the page | Says from the film alone what this person does, and what has to change |
| Fix | A builder who gets the whole job, the page and the critic's list | Only when the critic sends the page back or a check fails. Twice at most |

The film matters most.
A row of still pictures shows none of what the owner votes for, so the camera uses the page the way a visitor would: the first screen left alone, the main control dragged or pressed, every project before and after, then a phone.
On the phone it uses a finger, and also makes sure that a swipe beside each control still scrolls the page.

## What a page costs

Four pages for invented people, made with Opus 5.6 from 2026-12-26 to 2026-12-28, at its list price of $4 in and $20 out for a million tokens:

| Page | Ideas and pick | Build | Critics | Fixes | All |
| --- | --- | --- | --- | --- | --- |
| Marivic, folder maker | $2.29 | $8.42 | $0.94 | $7.49 | $19.14 |
| Curtis, full stack developer | $2.39 | $4.66 | $0.93 | $6.45 | $14.42 |
| Jerwin, database administrator | $2.35 | $3.37 | $0.86 | $5.79 | $12.37 |
| Wren, nurse turned developer | $2.31 | $6.22 | $0.93 | $6.30 | $15.76 |
| **Average** | $2.33 | $5.67 | $0.91 | $6.51 | $15.42 |

**Expect about $12 a page.**
$3.22 of the average was the price of waiting.
The four pages were made side by side on one computer with one browser, and when a step waits more than five minutes for somebody else's film, its whole conversation is written to the cache again.
The workflow now makes one page after another.

About a third of the price is what the model writes, and a third is what it sees for the first time, such as pictures and code.
A fifth was the waiting, and the rest is reading its own conversation back.

One round of critic and fixes costs about $3.71, and a page has two at most.
Both are worth it.
Two AI judges for each of three pages, who had never seen them, compared the page as built, after one round and after two, without knowing which was which.
All six put them in the order they were made, and said that a visitor would notice each step.

**The site cannot do this for everybody.**
The plan of 2026-12-28 (`docs/NEXT.md`, part 6) stops one AI page at $1.
A page made this way costs about twelve times that, and the ideas and the pick alone cost $2.33.
That plan also asks for ten pages with a cheaper model.
Nobody has tried one here yet.

These pages were made on a Claude plan, so nobody was billed these amounts.
They come from the token counts in the logs, without what Claude Code itself adds to every step, which made it about $24 a page there.
A run with a key will show the exact price.
Marivic's second fix was cut off by the plan's usage limit and finished two days later by a fresh step.
Both halves are counted.

`make` stops at $20 for one command (`--cap`) and at $50 for everything in the ledger (`--total-cap`).

## Files

| File | What it does |
| --- | --- |
| `brief.mjs` | The interview questions, and a person's answers and approved facts as one brief. Contact details become tokens such as `{{email}}`, so the model never sees them. Project pictures become tokens too, and the model sees each picture beside its token. |
| `kinds.mjs` | The person's field, how far a page in it may go, what the people who hire there trust, and the looks somebody can ask for. |
| `taste.mjs`, `level.jpg` | What the owner said yes and no to, and what the yes looks like. |
| `people.mjs` | Reads a person's file and the pictures it names. |
| `prompts.mjs` | What each step is told and must answer, and the rules a page must meet. |
| `model.mjs` | The only place that talks to a paid model: prices, spending caps, the ledger. |
| `page.mjs` | Takes the page out of an answer, fills in contacts and pictures, embeds up to three Google Fonts families. |
| `box.mjs` | The safety box a page runs in, and the local server for it. |
| `film.mjs`, `pictures.mjs` | The camera. It also reports a first screen where nothing moves, a control that changes nothing, and one that a finger or the arrow keys cannot use. |
| `check.mjs` | What code can tell about a page: facts, phone, keyboard, reduced motion, safety, words that are cut in two or covered. |
| `make.mjs` | The steps in order, with a paid model. |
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

Many browsers take a sideways swipe that a page does not catch for "back".
The shell keeps the visitor on the page.

## Which model

Opus, unless a command names another (`DEFAULT_MODEL` in `model.mjs`).
The owner saw no difference between Opus and Fable on five invented people, and Opus costs half as much for each token.
Every page the owner said yes to was made by Opus.

## What it does not do yet

- Run with a real key. Every page so far was made on a Claude plan, with these instructions and checks. Whether the provider takes each request as written is unknown until the first paid run.
- Test pages on a real graphics card, a real phone, Safari or Firefox, or tell how a page sounds.
- See every overlap. It reports words with something solid drawn over them, but not words drawn on top of a picture they should be beside, or anything under a canvas or a gradient. The model has to notice those in the pictures.
- Ask the interview: the answers are in the files.
- Notice an invented claim made of ordinary words, or a number written as a word. A person must read the page.
- Compare a page with earlier ones by itself. The designers are told what has been made, and no code checks it.
- Try models from other companies.
- Hand a refused request to another model. That is on purpose: a comparison would no longer know who made the page.
