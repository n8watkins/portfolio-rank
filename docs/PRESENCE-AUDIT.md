# Presence audit

The presence audit is an honest read of how a person looks online to someone deciding whether to hire them or work with them.
It reads up to six places: the personal site, GitHub, the photo, LinkedIn, the resume, and all of them together.
It returns a score per place, an overall score, and a short list of fixes that starts with what would change most for someone deciding whether to hire the person.

The engine is `lib/presence/audit/`.
It is a server-side module with no page of its own.
`scripts/presence-audit.mjs` runs it from the command line.

## Who decides what

Code measures everything that has one right answer: broken links, missing fields, page speed, image sizes.
The AI model judges what needs taste, from screenshots, photos and text: whether a first screen says who you are, whether a README shows the product, whether a picture is a good photo of a person.
The model is Claude Sonnet 5.6, `claude-sonnet-5-6` (`AUDIT_MODEL` in `ai.mjs`).
Until 2026-12-29 it was Claude Fable 5.2, which costs four times as much for the same tokens.

The model never names a score.
It answers each criterion with pass, partial, fail or unsure, with evidence, and code does the arithmetic.

## The criteria

`criteria.mjs` holds one table: every criterion, who judges it, and its weight within its place.
The weights are 3 (decides a first impression), 2 (a visitor would notice it) and 1 (hygiene).
They are editorial choices, kept in that one file.

| Place | The model judges | Code measures |
|---|---|---|
| Photo | Real photo of a person, framing, light, background, a face that is easy to see and a look that fits the field | Pixel size, the same image everywhere |
| Site | Five-second test, best work first, voice, visual craft, nothing stale | Full name on the first screen, a primary action on the first screen, how far down the first project is on a phone, speed, phone width, HTTPS, broken links, head tags, alt text and named links, contrast, a clean load, own domain and contact |
| GitHub | Pins are the strongest work, READMEs explain and show, same story as the site | Profile README, bio and a site link that loads; pin descriptions, topics and demo links; recent activity |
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
A check that several fixes say they resolve is shared out equally among them, so five small README fixes are worth one README check together and not five.

The order is a separate question from the score: what would change most for someone deciding whether to hire this person (`hiringGain` and `rankFindings` in `score.mjs`).
Each check a fix resolves counts for its pull on that decision (`HIRING_PULL` in `criteria.mjs`) times what the check still lacks, and the sum is divided by the time the fix takes.
The pull is 3 for what decides whether they read on (who you are and what you do, your best work on the site and in the pins, a headline, results).
It is 2 for what they act on (the next step, dead links, how far down the first project is, an empty profile, a real photo), 1 for what they notice, and 0.5 for polish (a crop, the light, page tags, alt text).
The check a fix is mainly about, the first one it names, counts whole and the others count half.
A check counts for less each time a fix further up was mainly about it, so the first five are not five versions of one thing.
The places' shares of the score play no part here: the photo has few checks, and its polish would otherwise come first.
Time counts little on purpose: five minutes costs 1, an hour 1.25 and a weekend 1.6.
It used to cost 1, 3 and 9, and the list opened with five-minute trifles while "move your projects up" sat below the first five.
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

## What is on the page, and what only its code holds

A page's HTML holds more than a visitor sees: lines a script keeps for another case, text for screen readers, the phone version of a menu.
So the browser scrolls through the page once on a desktop and once on a phone, and sorts its words (`words.mjs`).

- On screen: what a visitor sees while scrolling down. Only this is "the page text" the model judges.
- On a phone only: listed apart, with that said.
- A click or a swipe away: other slides of a slider, folded panels, closed `<details>`. The model may quote these when it says where they are.
- Not on screen: everything else. The model sees up to 2,000 characters of it so that it does not call something missing, and is told never to quote it or ask for a change to it.
  A quote found only here does not count as evidence.

A stage that starts before the browser is done, and an audit without a capture, falls back on the text of the HTML.

Pictures are judged the same way, as the page draws them.
When the page puts a filter on a picture or crops it, the model gets the picture with that filter and crop, and its label says so.
The size check still uses the file the site serves, and a picture the page hides on phones is said to be hidden there.

## The person's own project pages

A portfolio's first page often shows a card where the case study says the rest.
So the site stage also reads up to four of the person's project pages on the same address (`pages.mjs`): pages under `/work`, `/projects`, `/case-studies` and the like.
It finds them among the first page's links, then in `sitemap.xml`, then on the page that lists the projects.
They are fetched without a browser.
A page that a script builds has no text to read that way, so the model is told that the page exists and to say nothing about what is on it.
The model gets 2,500 characters of each and must not ask the person to write what such a page already says.

## Links and buttons without a name

`unnamedControls` in `site.mjs` lists every link and button a screen reader could not name.
A control has a name when it has text, an `aria-label`, `aria-labelledby` or `title`, an image with alt text, or an SVG with a title.
An image with `alt=""` beside visible text is correct and is not counted.
One or more unnamed controls makes `site.alt_text` a partial.

## Numbers that disagree

People repeat numbers about their work, and the copies drift: "1,700+ portfolios" in a README, "2,000+" on the site.
`claims.mjs` reads every "number, then a thing" out of the site's text, the person's project pages, the GitHub profile, and the descriptions and READMEs of the repositories that were read.
"1.2M" and "400K" are read as the numbers they stand for.
It lists the things that two different places count differently, leaving out years, measures, versions, percentages and numbers under 50.
Two places that use the very same words with another number come first and are marked so, because those are the likeliest to be a real contradiction.
Code cannot tell whether two numbers count the same thing, so these are candidates, not findings.
The "together" stage hands them to the model, which confirms each from the words around it, drops the ones that count different things, and writes one fix per real disagreement.
When that fix quotes only one of the numbers, code adds the others it read as evidence (four at most), so the fix always shows both sides.

## Facts code looks up

The model reads long texts in parts, and a finding that calls something missing because it stood further down is the worst kind of wrong: it can ask a person to delete a true fact.
So every stage keeps the whole text it read and every link it tried (`reading.mjs`), and code looks things up there.

**GitHub's fields** (`facts-check.mjs`).
The company, name and location on GitHub are searched for in the whole text of the other places before the model writes, and it is told what was found and where.
A company counts as the current one only when the words around it say so ("present", "now", a period that is not over).
A former employer is a real difference and stays one.

**What a finding claims.**
When a finding says that two places disagree on such a field and code found them to agree, the false part is taken out, sentence by sentence, and what else was true stays.
A finding that was about nothing else is removed as "wrong".
The same happens when a finding says that something it quotes is nowhere and code finds it.
A finding about one part of a page ("the first screen does not say ...") is left alone, because the rest of the page does not settle it.
A finding about one README, page or site is looked up in that one only, and is left alone when it does not say which.

**Links** (`links.mjs`).
A link is tried before anyone writes about it, through the same guarded fetch as every address a person gives us, public addresses only.

| Which links | At most | Time |
|---|---|---|
| On the site and the person's other sites | 150 | 8 seconds each |
| In the profile README, and in the READMEs of pinned and candidate repositories | 40, and 6 of one README | 15 seconds in all |
| Any other link a finding names | 15 | 10 seconds in all |

A link that answers with a bot wall (401, 403, 405, 429, 999) "could not be checked" and is never called dead.
A link that was not reached in time is not called anything.
Of the links a finding names, only addresses that stand in something the audit read are tried, so a text we read cannot make us call an address of its own making.
The model is told the results, and code corrects what it still gets wrong: "if it still works" goes when the link loads, and a dead link is said to be dead.

**Repositories** (`github.mjs`, `settle.mjs`).
Besides the six pins, the READMEs of up to six more repositories are read: the ones the site or the profile README names, the newest one that looks like a portfolio, then the most alive.
Those are the ones the model may recommend to pin.
When a finding recommends one without a README, or with dead links in it, the fix says to repair that first.

## One thing, one finding

Each stage writes about its own place and does not see the others' findings, so one photo could come back as three findings.
`merge.mjs` puts together, before the second pass:

- photo findings that show the same picture, with the quick step first and the new photo after it;
- a finding that only asks for the same photo everywhere, into the photo's own;
- findings that each give a text for the GitHub bio.

The finding that stays takes over the evidence and the checks of the others, and the second pass is shown what they said.
A finding that polishes a repository which another finding says to unpin is dropped, or loses that part.
What code took out is listed with the rest of what was removed.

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

Then a second model call, the critic (`critic.mjs`), reads every remaining finding, each with what code looked up about it: a claim that is not true, whether its links load, what is known of the repositories it names.
It keeps, rewrites or removes each one, and removes for one of five reasons: generic, wrong, unkind, unsupported or duplicate.
It also writes the headline.
It can only take away and reword.
Evidence, effort and scores never pass through it.
Code then checks what it left once more (`settle.mjs`), so a false difference or a dead link does not slip through because the model missed the line about it.
When the critic cannot run, the result says so (`critic.ran` is false) and the findings are the first pass's, with code's checks done.

Peer comparison uses only the peers given as input.
A finding without a measured comparison says nothing about peers.

## The photo

The model is told to judge the picture, never the person.
It does not identify anyone and does not comment on age, looks or anything similar.
It is told not to infer or mention how anyone feels.
"The same image everywhere" compares pictures: identical files by hash, and otherwise whether the model sees the same original.
It is never a judgment that two different pictures show the same person.

When a GitHub login is given and no picture is marked as the GitHub avatar, the avatar is fetched and judged.

## LinkedIn and the resume

LinkedIn is read only from what the person uploads: the files of LinkedIn's own data export, the text of "Save to PDF", pasted text, and optional screenshots.
Nothing is fetched from linkedin.com and no LinkedIn API is used.
From the export only the headline, About, positions, skills and schools are read.
The address, postcode and birth date in `Profile.csv` are not.

The resume is read with the builder's reader (`lib/builder/resume.mjs`).
The model gets the resume's text and never the PDF, so nothing judges the layout, and the result says so.
Our own code opens the PDF for what its text cannot tell: how many pages it has, and the web addresses behind its words (link annotations, from the first 20 pages).
Those links are checked with the ones written out, 25 at most, and count as links from the resume to the other places.
When the PDF is missing or cannot be opened, the text kept from the upload is used, and the length and hidden links are marked as not checked.
A PDF that opens but has no text in it (a scan) makes no model call: the result says a hiring system would see nothing, gives the one fix, and leaves the judged criteria "unsure".
A resume with neither a file that opens nor any text is a failed place that asks for a new upload.

## Contact details

No email address and no phone number in a person's text is sent to the model (`redact.mjs`).
An address becomes `[email address]` and a number `[phone number]`.
This happens in `contentBlocks` in `ai.mjs`, which every text of every call goes through, so a stage cannot forget it.
There is no way to send a document through the client, because a file's text would go past it.

Each stage also replaces them in what it read before it cuts a text to length, for two reasons.
A cut could leave half an address, and quotes are looked up in the text the model was shown, so the two have to be the same.
Code's own checks (is there an email in the resume, does the site link to a contact) read the original.
The brief tells the model what the placeholders are, so it does not report them as faults.

It covers international formats, labelled local numbers, `tel:` and `mailto:` links, and addresses written to hide from robots ("ada [at] example [dot] com").
Years, dates, versions, metrics, web addresses, `git@github.com:` and GitHub's noreply addresses are left alone.
It works on patterns, so an unusual format can slip through, and a few plain ten-digit numbers are taken for a phone.
Pictures are not changed: a contact detail that shows in a screenshot can still be seen.

## The model client

`ai.mjs` is the only file that talks to a model.

- The key is read from the environment by name: `ANTHROPIC_API_KEY`.
- Without the key `auditAiFromEnv` throws `PresenceAiError("missing_key")` and no audit starts.
  There is no fallback to another provider and no code-only audit standing in for a full one.
- Answers use structured outputs (a JSON Schema per call, `schema.mjs`) and are validated again by our own code.
- The effort is always sent (`high`), because the model's own default is `medium`.
  Its thinking cannot be switched off, and nothing is sent about it.
- Only an answer the model finished is read (`stop_reason` is `end_turn`), and of that the last text.
  When the API gives up on fitting an answer to the schema it says `schema_enforcement_failed`, with HTTP 200 and a bill.
  That is a failed call, also when the text in it looks right.
- An answer that is cut off, was given up on or does not fit its schema is asked for once more.
  An answer has room for 32,000 tokens, thinking included.
  One that ran out of it is asked for again with 48,000 and one effort level lower, since the same request would be cut off at the same place.
  The model's own limit is 128,000.
- Before every request, the first one included, the most it can cost is worked out: what it reads, counted high, plus all the room its answer has.
  It is only sent when that much money is free (see "The rules").
- No retry is made with less than three minutes of the question's time left.
- The SDK's own retries are off, because each of them could cost money nobody counts.
  `ai.mjs` retries instead, and every try has its own place in the log and the budget.

  | What the API says | What it counts as | What happens |
  | --- | --- | --- |
  | 409, 429, 529 (busy) | $0 | asked again, up to three times |
  | 400, 413, 422 (this request is no good) | $0 | only this part of the audit is lost |
  | 401, 402, 403, 404, a 429 with `enforced_spend_limit_reached`, a 400 that says "You have reached your specified ... usage limits" (our account is refused) | $0 | the audit stops asking at once |
  | 408, 500, 504, a lost connection, no answer in time (nobody knows) | the most it can have cost | asked once more |
  | stopped in the middle of an answer | what it read, and all the room it had | not asked again |

  The 400 is how Anthropic reports that a spend limit the owner set was reached, and only its message says so ([errors](https://platform.claude.com/docs/en/api/errors), read 2026-12-23).
- Requests are streamed.
  The API has ten minutes to begin an answer, and one question with its retries ends within 13 minutes, inside the 20 a Workflow step has.
- A refusal is reported and never retried as it is.
  Server-side fallbacks let the API re-run a declined request on another Claude model, and the log names the model that answered.
  For this model that is Claude Sonnet 5.5 or Claude Sonnet 5 (`FALLBACK_MODELS`), and each has its own line in `PRICES`.
  Some categories of refusal are never re-run, so a declined request can still come back declined.
  Both answers can be billed and both are counted, so the fallback is only switched on when there is money for two that no other running audit still needs.
- Every attempt is logged with its tokens, time and cost.
  The result carries the log as `usage`.
- A new model needs its line in `PRICES`, and so does every model it can fall back to.
  Without one its calls are counted at the most they can cost, at the dearest price there is, and an audit would stop far too early.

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
An account's audit runs one stage per Workflow step and stores the state in between (see "Running an audit for an account").
Pictures are part of the input, not the state, so keep them where the caller keeps uploads.
A stage that fails marks its place as failed and the audit goes on.
Running that stage again replaces it.
The person reads a plain sentence about what happened and that the place is left out of the score (`TOLD` in `run.mjs`).
The real error goes to `deps.log`, one `presence_audit.stage_failed` line on the console by default, with the error's code, the stop reasons and the provider's request id, and never any of the person's text.

Each stage emits `ProgressStep`s: a narration line, the question being asked, the image being looked at, and short log lines marked code or AI.
They arrive through `deps.onProgress` and are kept in `state.steps`, so a page can narrate a running audit by polling the stored state.
`streamPresenceAudit` yields the same steps and then the result, for a streamed response.

Each stage has a cap on the links it tries, to stay inside a Worker's subrequest budget and the time a stage has (see "Facts code looks up").

## Running an audit for an account

A signed-in person starts their own audit from `/me` (behind `PRESENCE_PROFILE_ENABLED`).
While `PRESENCE_OPEN` is not `true`, only the GitHub accounts the owner invited at `/admin/presence` and the admin can use the profile or start an audit (`lib/presence/profile/invites.mjs`).
Once it is open to all, an account younger than `MIN_GITHUB_ACCOUNT_AGE_DAYS` (30) that nobody invited cannot start one.
The audit is a row in `presence_audits`, and the page only ever reads rows.

### What it reads

Everything comes from the person's presence profile (`inputs.mjs`), and nothing is typed in for the audit.

- The site is the first profile link that is a site of their own, and their other sites are read as "also" (read, not scored).
- The GitHub login is the account that is signed in.
- LinkedIn is the text kept from their upload, never fetched from LinkedIn.
- The resume is the text read out of their PDF, with their target roles.
  The resume stage also loads the PDF from the private store, for our code only.
- The goal is the one they chose (a full-time role, contract work, customers).
- Peers are not supplied, so the peer comparison is not part of an account's audit.

### The runner

A full audit is about thirteen minutes of model time plus a browser capture, so it never runs inside a request.
`job.mjs` `advance(ctx, id)` does exactly one thing and says what comes next: take the audit, ask for the capture, run one stage, wait for the capture, or write the result.
It reads the row first every time and saves the engine's state after every stage, so a step that is run again picks up where the row says.
A finished stage is never run twice, and a stage that died half way runs again from the state before it.

In production the runner is a Cloudflare Workflow (`worker/presence-audit.ts`, binding `PRESENCE_AUDIT`, one `advance` per step).
A Workflow was chosen over the alternatives for these reasons.

- `ctx.waitUntil` ends with the request's isolate, long before an audit does.
- A queue would deliver each step at least once, but the order of the steps, the wait for the capture and the retry of one failed stage would all have to be built on top of it.
- A Durable Object alarm could do it, but it would mean writing by hand what a Workflow already gives: durable steps, a retry per step, a sleep that costs nothing, and a history of each run in the dashboard.
- The repo already runs its end-of-day jobs as a Workflow, so this adds no new kind of moving part.

One step may take 20 minutes (`STEP_MAX_MS` in `jobs.mjs`).
That is more than the 13 minutes one question may take with its retries (`JUDGE_MAX_MS`), because a step that is cut off is run, and billed, again.
It is less than the 25 minutes of silence after which an audit counts as lost (`STALLED_MS`), so a step still at work is never taken for one that is gone.

A Workflow gives one audit 240 steps (`MAX_STEPS` in `job.mjs`), and an ordinary audit takes about 65.
The rest is for a step the platform replaced while its first try was still at work: that try holds the audit until its question is answered, and every look at it (one each 15 seconds) is a step too.

Where there is no Workflow (local development and the test runs) the same job runs as a loop in the server process (`runToEnd`), and the next status read picks it up again if the process restarted.

### How long it takes

`estimate.mjs` holds the time each part takes and adds up the parts of this audit's plan.

- Measured in the recorded full run: GitHub 178 seconds, site 188, photos 78, everything together 100, the critic 222.
  That run was on Claude Fable 5.2, and no run on the present model has been measured yet.
- Assumed: the browser capture at 150 to 300 seconds, because the capture job has not run on GitHub Actions yet.
- Not measured: the resume and LinkedIn at 60 to 200 seconds each, because no real run has had them.

The range the page shows is a quarter under and a quarter over that sum: 7 to 13 minutes for GitHub alone, 9 to 19 with a site, 11 to 25 with everything.
A second try after a cut-off answer can add several minutes.
It is rare, so it is not in the range, and the page says so in words.

While an audit runs the page shows the time so far beside the usual range, never a countdown.
It says when a run is past its range, and when there has been no sign of life for three minutes (`QUIET_MS`).
When there are more real runs, put their times in `PART_SECONDS`.

### The rules

`jobs.mjs` holds the rules, and the database decides each of them, not a read followed by a write.

- One at a time: a partial unique index allows one queued or running audit per account.
- A daily cap: `AUDITS_PER_DAY` (3) per account per UTC day.
- A site limit (`budget.mjs`): all accounts together may start `SITE_AUDITS_PER_DAY` (10) audits and spend `SITE_USD_PER_DAY` ($10) per UTC day.
  The owner is alerted at half and at all of it.
- The $10 is held in two places.
  A new audit only starts when `RESERVE_USD` ($1) is still free, and a running audit counts as at least that until it is done.
  The recorded real audit read 75,932 tokens and wrote 58,723, which is $0.74 on the present model, so ten ordinary audits fit in a day.
  And every single request to the model first sets aside the most it can cost (`spendGate`), in one database statement that lets it through only when everything spent and everything set aside still fits.
  Afterwards the amount set aside becomes what the request did cost.
- One audit's ceiling, `AUDIT_MAX_USD` ($2), is held in the same statement.
- When either is reached, the audit asks nothing more, says so in the part that is missing, and ends with what it has.
- The worst case is $10 for the audits started on one UTC day, however many run at once and wherever a runner dies: money set aside by a request that never reported back stays counted.
  This rests on the estimate of what a request reads being high enough (two bytes of text to a token, 4,784 tokens for a picture).
  If it were ever too low, the day could be passed by that difference on the requests then on their way, and the real bill would still be written down.
  Money belongs to the day its audit started, so an audit that runs past midnight spends from the day before.
- A failed audit gives its place in the site's day back when it cost nothing.
  The person's count comes back then too, and also when the fault was ours alone: the AI service refused our account, or audits were switched off.
  Money that was spent stays in the site's day either way.
  Any other failure after money was spent keeps its count, so that a failure someone can cause is not free to repeat.
- The last line of defence is a monthly spend limit on the Anthropic account, which the owner sets in Anthropic's console.
- One runner: a step holds the audit's lease while it works (`claimAudit`, 90 seconds long, renewed every 20 seconds). A second runner that reaches the same audit is told to wait and runs nothing, so a stage is never paid for twice. A runner that died stops renewing, and the next one takes over when the lease runs out.
- A lost runner: a running audit with no heartbeat for 25 minutes is marked failed the next time anyone looks or by the hourly task, whichever comes first, and its count for the day comes back when it had spent nothing.
- History: every finished audit stays as a row. The newest 2 keep their screenshots, the newest 20 their full result, and all keep their scores. A failed audit keeps no screenshots.

### When an audit ends

An audit can end with a result, fail, lose its runner, or be ended because its account is being deleted (`closeObjectKeys` in `lib/presence/profile/store.mjs`).
Each of these clears its working state, its stage and its steps along with the change of status, because they quote the person's resume and LinkedIn.
A write that arrives after the end, or after the account is gone, changes nothing: no step, no state, no capture and no new audit.

`ending.mjs` `afterEnd` then does the rest, and is safe to run any number of times.

- It deletes a failed audit's screenshots from the bucket at once, and those of older finished ones. The row forgets its files only once they are deleted.
- It sends the email, if an address was left.

The hourly Worker task `audit endings` (`worker/audit-endings.ts`, `sweepAudits`) is the safety net.
It ends audits whose runner is gone when nobody is looking, clears working data that was left behind, and runs `afterEnd` again for every audit that still has an address or a failed capture's files.

### Switching audits off while one runs

An audit looks at `PRESENCE_PROFILE_ENABLED` before every step and before every request to the model.
Once it is off, the audit ends with a sentence that says so, the person's count comes back, no email is sent (its link would lead to a page that is gone), and what was spent stays in the site's day.
A request that is already on its way is still paid for.

A Workflow that was running when the switch was deployed may go on seeing the old setting.
So the five-minute Worker task `audit switch` ends every running audit while the switch is off, and after that the database lets no request through for it.

### The email when it is ready

A person may leave an address when they start an audit or while it runs, and close the page.
It is optional, and it is kept in `presence_audits.notify_email` with that audit alone.

- Only the audit's owner can set or clear it, and only while the audit runs: `PUT` and `DELETE /api/presence/audit/email`.
- Taking it back is never refused, also not to someone whose invitation was taken back.
- It is erased in the same transaction that reads it to send the email, so there is never a second email. The price is that an email the provider refuses is not tried again; the result is on the page either way.
- Deleting the account erases it before anything else is deleted, so a delete that fails sends nothing.
- An audit that could not be started at all sends none, because the person was told on the spot.
- The email says that the audit is ready or that it did not finish, and links to `/me`. It holds no score, no finding and no name, because the address may be someone else's.
- The email gate (`lib/email/gate.mjs`, kind `audit-ready`) allows 20 a day in all and 6 to one address in 30 days, and they count towards the 3 a day any visitor's address may get.
- The address is never logged, and it is blank in the backups (`scripts/lib/snapshot.mjs`).

### The browser capture

The Worker has no browser, and the repo's existing captures all run in GitHub Actions with Playwright, so the audit's capture does too.
The audit's first step starts `.github/workflows/presence-capture.yml` with a `workflow_dispatch` (the same `GITHUB_DISPATCH_TOKEN` the nightly jobs use).
That job runs `scripts/presence-capture.mjs --audit <id>`: it reads the addresses to open from the audit's row, opens them in headless Chromium through the filtering proxy, stores the screenshots, the rendered pages, the words that were on screen (`site-words.json`) and the pictures of a person it found in the private bucket, and writes the manifest into the row.
It names its files in the row before it stores them, and only while the audit still waits (`handover.mjs`), so a capture that comes too late stores nothing.
When the audit or its account goes while the job is storing, the names move to `presence_file_deletes`, and the hourly task deletes the files once the job's time is up, also when the job was killed.
The stages that need no capture (GitHub, resume, LinkedIn) run while the browser works.
The audit then waits for the manifest for nine minutes at most (`CAPTURE_WAIT_MS`) and goes on without it after that, with the browser-only checks "not checked".
The Actions log is public, so the script prints no address, no name and nothing it read.

A missing capture is somebody's fault, and `captureTrouble` in `job.mjs` says whose.

- The person's site would not open: the audit goes on without it, as above.
- Ours, known before any money was spent (no model key, no dispatch token, GitHub refused the start): the audit ends there and is not counted.
  The model key is looked for before the browser is started.
- Ours, known later (the job never arrived, the bucket refused the files): the audit goes on, and the result says at the top that a part is missing and that it is our fault (`AuditResult.notice`).
  If nothing had been spent by then, it ends uncounted instead.

Cloudflare Browser Rendering was the other candidate.
It was not chosen because the capture reuses the Playwright capture code and the filtering proxy as they are, and a second browser stack would have to be kept in step with them.
The cost of this choice is a runner's start-up time and a dependency on GitHub Actions being up, which is why the audit never waits on it for longer than nine minutes.

### Photos are found, not labelled

`pictures.mjs` finds the pictures of a person each time an audit runs: the GitHub avatar, the uploaded photo while it is the one the profile uses, and the pictures the capture found on the site (the likeliest one on the first screen and up to two further down).
An uploaded photo that is not in use is not looked at, so the note beside the button that starts an audit stays true (`sent.mjs`).
Each carries where it is shown.
Two files that are byte for byte the same are one picture shown in several places.
Finding a picture of a person on a page is a guess from layout: no face is detected and nobody is identified.
So a site picture goes to the photo stage marked `found`, the model says what each picture is, and code drops a found picture that is not one person.

### What is stored, and who sees it

Three tables (`tables.mjs`, spread into `lib/schema.mjs`): `presence_audits` (the job, its state and the address to tell while it runs, the result, and the scores copied out), `presence_audit_steps` (the narration of a running audit, one row per step) and `presence_audit_days` (the count for the cap).
Deleting an account deletes its audits and their files.
The write that deletes the rows also notes the files in `presence_file_deletes`, so the hourly Worker task `presence file deletes` deletes any that the request did not get to.
An audit's files stay noted there and are deleted a second time, half an hour or more later, because its capture may still have been storing them.

Uploads and captures live in the private bucket `portfoliorank-private` (binding `PRESENCE_PRIVATE`), which has no public address of any kind.
`lib/presence/keys.mjs` names everything in it, and every reader and writer checks a key against those patterns first.
The owner sees an audit's pictures through `/api/presence/audit/shots/<audit>/<image>`, which answers only to the audit's owner.

`view.mjs` decides what each page is given.
The owner gets the running audit's steps as they happen, the latest result without the model's bill and raw step log, what changed since the audit before, and their history of scores.
A public profile gets the overall score only when the owner ticked "show my presence score", and each surface's score only when they ticked "show a score per surface".
It never gets a finding, a reason, a piece of evidence or a picture.

The page polls `GET /api/presence/audit?after=<seq>` every two seconds while an audit runs.
Ticking a fix is kept in the browser until the next audit.

### What production needs

- The Worker secret `ANTHROPIC_API_KEY`.
- The R2 bucket `portfoliorank-private` (exists; binding in `wrangler.jsonc`).
- The Workflow `portfolio-rank-presence-audit` (created by the deploy).
- `GITHUB_DISPATCH_TOKEN` on the Worker (already there for the nightly jobs), and `GITHUB_API_TOKEN` if GitHub's pinned repositories should come from the API.
- For the capture job (`.github/workflows/presence-capture.yml`), six Actions secrets: `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` for the database, `R2_ACCOUNT_ID`, `R2_PRIVATE_ACCESS_KEY_ID` and `R2_PRIVATE_SECRET_ACCESS_KEY` for a storage key that opens the private bucket alone, and `R2_PRIVATE_BUCKET` set to `portfoliorank-private`.
  When one of them is missing, the job stops before it opens a site.
- `presence-capture.yml` on main and in the deployed release.

### Stand-ins for tests

These are read only where test stand-ins are allowed (`lib/test-mode.mjs`), never in production.

- `PRESENCE_TEST_FILES_DIR`: a folder in place of the bucket.
- `PRESENCE_AUDIT_FIXTURE`: a recorded audit to play back in place of the model and the browser (`fixture.mjs`), with `PRESENCE_AUDIT_FIXTURE_STEP_MS` between steps. A played-back audit asks nothing of the network.
- `PRESENCE_AUDIT_RECORD`: a folder to record a live audit into.
- `PRESENCE_AUDIT_CAPTURE=off`: no browser capture.

## What needs a browser

Speed, sideways scrolling on a phone, text contrast, the first screen's measurements, the first project's depth, load errors and screenshots come from a browser.
The engine takes them as input (`SiteCapture` in `types.ts`).
Without a capture those checks are "not checked" and are left out of the score, and the model judges the site from its text alone.
`scripts/presence-audit.mjs` captures with headless Playwright, and starts the browser as the capture job does (`captureLaunch`): in its sandbox, through the filtering proxy, and without the environment the script runs in.
An account's audit gets its capture from a GitHub Actions job (see "The browser capture").

## The script

```sh
pass-env run -e ANTHROPIC_API_KEY=portfolio-rank/ANTHROPIC_API_KEY -- \
  node scripts/presence-audit.mjs --github <login> --site <url> \
    --photo "<file>=GitHub avatar,site hero" --peer "<name>=<url>" --out <dir>
```

The options are listed at the top of the script.
It writes `audit.json` (the result), `audit.md` (the same, readable), `state.json` after every stage, and `shots/`.
`--continue` picks up a stored state and runs only what is not done.
Give `--out` a folder outside the repository, because the result quotes the person's own texts.

The run stops asking before it can cost more than `AUDIT_MAX_USD` ($2), and what was asked under `--continue` counts too.
The limits per day live in the site's database, so they do not apply to the script.
At the end it prints every call to the model with its tokens, time and cost, the failed ones included, and the total.

`--compare <dir>` reads the folder of an earlier run and writes `compare.md` beside the new result: cost, scores, the checks that came out differently, the fixes in order, and what the second pass removed.
Two runs that are already saved are compared without a key and without cost:

```sh
node scripts/presence-audit.mjs --compare <earlier dir> --out <later dir>
```

## Not checked

- The quality of the code in a repository. GitHub is judged on how the work is presented.
- Whether two different pictures show the same person.
- LinkedIn as a visitor sees it. Only what the person uploads is read.
- Field speed data. Speed is one load in one browser.
- Pages of a site other than the one given and up to four of its project pages. Those are read as text, without a browser, so nothing is said about how they look. A second site is read only when it is given.
- Links beyond the caps, and what is behind a link that answers. A page that loads can still be the wrong page.
- Whether two numbers that differ count the same thing, until the model has confirmed it.
- Which element is the first project. Its depth is measured to the first projects or work section or heading the page has.
- Peers' repositories, LinkedIn profiles and resumes.

## Tests

`tests/presence-audit-score.test.mjs` covers the formula.
`tests/presence-audit-code.test.mjs` covers the code checks against a recording of the public GitHub API and a site (`tests/fixtures/presence-audit/`).
`tests/presence-audit-ai.test.mjs` covers the client against a stand-in for the SDK, the schemas, the fail-closed path, and a whole audit with scripted answers.
`tests/presence-audit-advice.test.mjs` covers what code looks up, tries, merges and corrects around the findings, and which repositories and project pages are read.
`tests/presence-words.test.mjs` opens made-up pages in a headless browser: which words are on screen, a swipe away or seen by nobody, and a picture as the page draws it.
`tests/presence-audit-inputs.test.mjs` runs a whole audit through the real client and checks that no contact detail is in any request, and covers the resume's PDF from the private store.
`tests/presence-audit-redact.test.mjs` covers what is replaced and what is left alone.
`tests/presence-audit-job.test.mjs` covers an account's audit as a job: picking up after a stage that failed, one audit at a time, the daily cap, one runner at a time, a lost runner, what is stored and kept, what the owner and the public are each given, the pictures found for the photo stage, and the bucket's key rules.
`tests/presence-audit-spend.test.mjs` covers the money and our own failures: ten expensive audits at once against the day's budget, a runner that dies with a question out, each way the API refuses the account, a browser we could not start, and the switch going off while an audit runs.
`tests/presence-audit-script.test.mjs` runs the command-line script with the real SDK against a stand-in for the API on the same machine: the cost of each call, the money stop, the saved folder and two runs side by side.
`tests/presence-audit-e2e.test.mjs` plays a recorded audit (`tests/fixtures/presence-audit-run/`) through the routes and the page in a browser at phone and desktop widths, against the production build with the switch on.
That recording is one real audit on Claude Fable 5.2, with every name, address and picture replaced.
None of them calls a model or the network.
