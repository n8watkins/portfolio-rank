# Presence audit

The presence audit is an honest read of how a person looks online to someone deciding whether to hire them or work with them.
It reads up to six places: the personal site, GitHub, the photo, LinkedIn, the resume, and all of them together.
It returns a score per place, an overall score, and a short list of fixes ordered by what they are worth for the time they take.

The engine is `lib/presence/audit/`.
It is a server-side module with no page of its own.
`scripts/presence-audit.mjs` runs it from the command line.

## Who decides what

Code measures everything that has one right answer: broken links, missing fields, page speed, image sizes.
The AI model judges what needs taste, from screenshots, photos and text: whether a first screen says who you are, whether a README shows the product, whether a picture is a good photo of a person.
The model is `claude-fable-5-2`, Anthropic's most capable model.
Quality matters more than cost here.

The model never names a score.
It answers each criterion with pass, partial, fail or unsure, with evidence, and code does the arithmetic.

## The criteria

`criteria.mjs` holds one table: every criterion, who judges it, and its weight within its place.
The weights are 3 (decides a first impression), 2 (a visitor would notice it) and 1 (hygiene).
They are editorial choices, kept in that one file.

| Place | The model judges | Code measures |
|---|---|---|
| Photo | Real photo of a person, framing, light, background, expression and fit | Pixel size, the same image everywhere |
| Site | Five-second test, best work first, voice, visual craft, nothing stale | Full name on the first screen, a primary action on the first screen, how far down the first project is on a phone, speed, phone width, HTTPS, broken links, head tags, alt text and named links, contrast, a clean load, own domain and contact |
| GitHub | Pins are the strongest work, READMEs explain and show, same story as the site | Profile README, photo, bio and site link; pin descriptions, topics and demo links; recent activity |
| LinkedIn | Headline, About, banner, experience and Featured, skills fit | Custom address, dates and titles against the resume |
| Resume | Results not duties, fit and a ten-second skim | Reads as text, page count, links |
| Together | One story everywhere, same identity | Each place links to the others |

## The score

`score.mjs` holds the formula, and `tests/presence-audit-score.test.mjs` works every case by hand.

A check has a value: pass is 1, fail is 0, and partial is 0.5 or its measured share (3 of 6 pins with topics is 0.5).
A check that is unsure or not checked has no value and is left out.

A place's score is `round(100 x sum(weight x value) / sum(weight))` over its checks that have a value.

The overall score is the weighted mean of the places that were read.
The weights are site 30, GitHub 20, LinkedIn 15, photo 15, resume 10, together 10.
A place the person has not given us is left out, and its weight is shared among the rest.
It does not count as zero and it is not guessed.
The result says how many places were read ("4 of 6").
A place that was tried and could not be read is treated the same way and carries its error.

A fix's expected gain is the score with the checks it resolves set to pass, minus the score now.
Fixes are ordered by overall gain divided by effort cost, where five minutes costs 1, an hour 3 and a weekend 9.
The first five are `fixes` and the rest are `alsoWorthDoing`.

The photo's score is for the picture shown in the most places.
`potentialScore` is what the best real photograph given would score if it were used everywhere.

## Verdicts and fixes must agree

A fix is worth what its criterion is short of a pass.
So a criterion the model passes while also writing a fix against it would make that fix worth nothing, and it would sink to the bottom of the list.
Code does not allow the two to disagree (`lowerPassesWithOpenFixes` and `checksAgreeingWith` in `common.mjs`).
A criterion the model passed that has a fix open against it becomes a partial worth 0.75, and its note says so.
Only the model's own verdicts are lowered; a measured pass stays a pass.
The stored checklists are never changed: the result is made to agree with the fixes the second pass kept, so a fix it removed lowers nothing.
A fix that resolves no criterion still has a gain of zero, so the model is told to name the criterion nearly every time.

The photo has the same rule for advice (`applyAdvice` in `photo.mjs`).
Each piece of advice names the picture it is about and the criterion it would improve.
A criterion cannot pass for a picture while the advice asks to change it: it becomes a partial worth 0.75.
So a headshot whose framing "passes" cannot also be told to leave more room above the head and still score 100.

## The first screen

Three things about the first screen have one right answer, so code measures them from the browser capture (`FIRST_SCREEN` in `site.mjs`).

- Your full name: a pass when it is on the first screen at 20px or more, a partial when it is smaller or only the first name is there, a fail when it is absent.
  Body text is 16px by default, so 20px is the smallest size that reads as a heading.
- A primary action: a pass when a link or button to contact you or to see your work is drawn as a button, a partial when it is only a plain text link, a fail when there is none.
- The first project on a phone: a pass within 1.5 screens of the top, a partial up to 3, a fail beyond.

The five-second test stays the model's, but it no longer answers it with one verdict.
It answers who, what and what next, each with yes, partly or no.
The brief sets the bar: a full name in heading-size type, a role with something specific about it, and one action that stands out.
A bare job title or a slogan that could sit on anyone's site is "partly", and the model is shown the peers' first screens to hold it to.
Code turns the three answers into the result (`fiveSecondCheck`): all yes is a pass, a mean of a third or less a fail, anything between a partial worth the mean.
"Who" and "what next" cannot count for more than "partly" when code measured that the name or the action is not there.

## A clean load

While the browser loads the page the script records console errors, uncaught errors, and requests that fail or answer 4xx or 5xx.
None is a pass, one or two a partial, three or more a fail.

## Links and buttons without a name

`unnamedControls` in `site.mjs` lists every link and button a screen reader could not name.
A control has a name when it has text, an `aria-label`, `aria-labelledby` or `title`, an image with alt text, or an SVG with a title.
An image with `alt=""` beside visible text is correct and is not counted.
One or more unnamed controls makes `site.alt_text` a partial.

## Numbers that disagree

People repeat numbers about their work, and the copies drift: "1,700+ portfolios" in a README, "2,000+" on the site.
`claims.mjs` reads every "number, then a thing" out of the site's text, the GitHub profile, and the pinned repositories' descriptions and READMEs.
It lists the things that two different places count differently, leaving out years, measures, versions, percentages and numbers under 50.
Code cannot tell whether two numbers count the same thing, so these are candidates, not findings.
The "together" stage hands them to the model, which confirms each from the words around it, drops the ones that count different things, and writes one fix per real disagreement.
When that fix quotes only one of the numbers, code adds the others it read as evidence, so the fix always shows both sides.

## More than one site

A person can have a second site: a portfolio and a studio page, say.
`input.site.also` takes up to three more addresses (`--also-site <url>` in the script, repeatable).
Each is fetched, its links are checked with the main site's, and its text and first screen are shown to the model as "another site of the same person".
Its numbers join the candidates above, and its title and opening go to the "together" stage.
It is not scored on its own: the site score is the main site's.

## Evidence and the second pass

Every finding carries evidence of one of three kinds: a quote, something in a screenshot, or a measurement.
Code checks each piece after the model answers (`common.mjs`).
A quote must appear in the text the model was shown.
A screenshot must be an image it was shown.
A measurement must name a check of this audit.
A finding with no evidence that survives is removed and listed as "unsupported".

Then a second model call, the critic (`critic.mjs`), reads every remaining finding.
It keeps, rewrites or removes each one, and removes for one of five reasons: generic, wrong, unkind, unsupported or duplicate.
It also writes the headline.
It can only take away and reword.
Evidence, effort and scores never pass through it.
When the critic cannot run, the result says so (`critic.ran` is false) and the findings are the first pass's.

Peer comparison uses only the peers given as input.
Without them every finding says the comparison was not measured.

## The photo

The model is told to judge the picture, never the person.
It does not identify anyone and does not comment on age, looks or anything similar.
"The same image everywhere" compares pictures: identical files by hash, and otherwise whether the model sees the same original.
It is never a judgment that two different pictures show the same person.

When a GitHub login is given and no picture is marked as the GitHub avatar, the avatar is fetched and judged.

## LinkedIn and the resume

LinkedIn is read only from what the person uploads: the files of LinkedIn's own data export, the text of "Save to PDF", pasted text, and optional screenshots.
Nothing is fetched from linkedin.com and no LinkedIn API is used.
From the export only the headline, About, positions, skills and schools are read.
The address, postcode and birth date in `Profile.csv` are not.

The resume is read with the builder's reader (`lib/builder/resume.mjs`).
When it is a PDF the model also sees the document, so it can judge the layout.

## The model client

`ai.mjs` is the only file that talks to a model.

- The key is read from the environment by name: `ANTHROPIC_API_KEY`.
- Without the key `auditAiFromEnv` throws `PresenceAiError("missing_key")` and no audit starts.
  There is no fallback to another provider and no code-only audit standing in for a full one.
- Answers use structured outputs (a JSON Schema per call, `schema.mjs`) and are validated again by our own code.
- An answer that is cut off or does not fit its schema is asked for once more.
- The SDK retries connection errors, 408, 409, 429 and 5xx with exponential backoff, three times.
- Each request has a ten-minute timeout and is streamed.
- A refusal is reported and never retried as it is.
  Server-side fallbacks let the API re-run a declined request on another Claude model, and the log names the model that answered.
- Every attempt is logged with its tokens, time and cost.
  The result carries the log as `usage`.

In the store the key is `portfolio-rank/ANTHROPIC_API_KEY`.
The Worker needs it as the secret `ANTHROPIC_API_KEY` before the audit can run in production.

## Running on the Worker

The engine uses fetch and Web APIs only.
`server.ts` wires it to the Worker: the key from the environment, `publicFetcher` (safeFetch) for every address a person gives us, and `GITHUB_API_TOKEN` when set.

A full audit is five to seven model calls of a minute or more each.
That is longer than one request should hold and longer than `ctx.waitUntil` keeps an isolate alive (`lib/background.ts`).
So the audit is cut into stages (`run.mjs`):

```js
let state = createState();
for (const stage of planAudit(input)) state = await runStage(input, state, stage, deps);
const result = finishAudit(input, state);
```

The state is plain JSON.
Run one stage per Workflow step, queue message or request, and store the state in between.
Pictures are part of the input, not the state, so keep them where the caller keeps uploads.
A stage that fails marks its place as failed and the audit goes on.
Running that stage again replaces it.

Each stage emits `ProgressStep`s: a narration line, the question being asked, the image being looked at, and short log lines marked code or AI.
They arrive through `deps.onProgress` and are kept in `state.steps`, so a page can narrate a running audit by polling the stored state.
`streamPresenceAudit` yields the same steps and then the result, for a streamed response.

The site stage checks at most 150 links, six at a time, to stay inside a Worker's subrequest budget.

## What needs a browser

Speed, sideways scrolling on a phone, text contrast, the first screen's measurements, the first project's depth, load errors and screenshots come from a browser.
The engine takes them as input (`SiteCapture` in `types.ts`).
Without a capture those checks are "not checked" and are left out of the score, and the model judges the site from its text alone.
`scripts/presence-audit.mjs` captures with headless Playwright.
The Worker does not capture yet.

## The script

```sh
pass-env run -e ANTHROPIC_API_KEY=portfolio-rank/ANTHROPIC_API_KEY -- \
  node scripts/presence-audit.mjs --github <login> --site <url> \
    --photo "<file>=GitHub avatar,site hero" --peer "<name>=<url>" --out <dir>
```

The options are listed at the top of the script.
It writes `audit.json` (the result), `audit.md` (the same, readable), `state.json` after every stage, and `shots/`.
`--continue` picks up a stored state and runs only what is not done.

## Not checked

- The quality of the code in a repository. GitHub is judged on how the work is presented.
- Whether two different pictures show the same person.
- LinkedIn as a visitor sees it. Only what the person uploads is read.
- Field speed data. Speed is one load in one browser.
- Pages of a site other than the one given. A second site is read only when it is given.
- Whether two numbers that differ count the same thing, until the model has confirmed it.
- Which element is the first project. Its depth is measured to the first projects or work section or heading the page has.
- Peers' repositories, LinkedIn profiles and resumes.

## Tests

`tests/presence-audit-score.test.mjs` covers the formula.
`tests/presence-audit-code.test.mjs` covers the code checks against a recording of the public GitHub API and a site (`tests/fixtures/presence-audit/`).
`tests/presence-audit-ai.test.mjs` covers the client against a stand-in for the SDK, the schemas, the fail-closed path, and a whole audit with scripted answers.
None of them calls a model or the network.
