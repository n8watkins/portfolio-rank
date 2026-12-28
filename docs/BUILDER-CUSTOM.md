# One-of-a-kind pages: the plan

The owner looked at the four fixed designs on 2026-12-24 and found them decent, but too close to templates people can already get.
The new direction: we ask people who they are and what they love, and a top AI model designs a page made for them.
The owner approved this direction after seeing three sample pages, each made from the interview answers of an invented person, and has since judged every page the trial tool made ("What the owner said yes to", below).

**Nothing here is on the site.**
Phase 1 has a local trial tool, in pull request 463.
The direction is approved; the details below are proposals, and each phase waits for the owner's yes.
[BUILDER.md](BUILDER.md) describes what exists today.
The overall plan is [NEXT.md](NEXT.md); where the two differ, that one comes first ("How this fits the plan of 28 December", below).

## What a person does

1. **Bring the facts.** A résumé, GitHub, pictures. They check what we read, as the builder already does.
2. **Answer a short interview.** About three minutes, mostly tapping.
3. **Choose an idea.** The best three of nine, each in a few plain sentences: where the page takes place, and what a visitor does there. They pick one, mix two, or ask for others. Words cost little, so nothing is built before the person says yes.
4. **Watch it being made.** The model builds the whole page, looks at it, and has it judged by a second model that has never seen it.
5. **Change it by talking.** "Make it darker", "the intro is too loud". Every change can be undone.
6. **Publish** at their name on our separate domain ([SUBDOMAINS.md](SUBDOMAINS.md)).

## The interview

| Question | How | Needed |
| --- | --- | --- |
| What kind of work do you do? | Tap | Yes |
| What do you do, and what do you want to be known for? | Words | Yes |
| Which work are you proudest of, and why? | Words | Yes |
| What are you into outside work? | Words | Yes |
| Who should see this, and what should they do next? | Tap | No |
| Is there a look you want? Sleek, immersive, work first or drawn | Tap | No |
| Which of these two do you like more? | Six pairs of pictures | No |
| How wild should it be? | Safe, bold or crazy, up to what their field allows | No |
| What look do you love? A site, game, film or place | Words, link or picture | No |
| What do you never want to see on your page? | Words | No |

- The model may ask one or two follow-ups made for that person.
- It then says the idea back in one sentence, and the person can correct it before any design is made.
- Life outside work may give the page its place, never its idea. The first ten pages were built around a hobby, and that is much of why they were turned down. The page of a maker of sewing-machine parts who loves an old glasshouse can bend its steel in that glasshouse, because bending steel is still the job.
- The person's field sets how wild the page may be, and what the people who hire there trust.
- Real pictures of the work matter as much as the answers, so ask for them early.

## What the owner said yes to

Every page the trial tool made has been judged, most of them for invented people.

| Round | What was made | The owner's verdict |
| --- | --- | --- |
| 2026-12-24 | Ten pages, each carried by one wild theme | Turned down a day later: too arty, too jagged, and poor portfolios |
| 2026-12-25 | One page of each kind for one engineer, with large screenshots | Kept as a base, then turned down: nothing in them was alive |
| 2026-12-25 | The same engineer again, with a bridge that lives and turns to night at one press | Yes |
| 2026-12-26 | Five more people | Yes to a picture book maker, a map engineer and a data scientist. No to a payments engineer and to a nurse who became a developer |
| 2026-12-26 | Four people, made by the tool with no hint from anybody: a maker of sewing-machine folders, a web developer, a database administrator, and the nurse again | Waiting for the owner |

What the yes pages share, and the others lack, is two things at once:

- **A world:** a place or an object with real light, depth and colour, alive before anybody touches it.
- **A mechanism:** the one thing the visitor does there is what the person does for a living.

The nurse's page had a world and no mechanism: "interesting, just too simple of a concept".
The payments engineer's page had a mechanism and no world.
The favourite is the data scientist's: a heavy metal dial that pulls a tangle of threads into one clear line.

The tool keeps every verdict in a list that each new page is designed against, so a vote on one page changes the next.

## How a page is made

| Step | What happens | Who decides |
| --- | --- | --- |
| Facts | The existing import and fact check make one approved list of facts | Code and the person |
| Ideas | Three designers who never see each other's work propose three ideas each: from the change the person's work makes, from the place they love, and from their projects | Model |
| Pick | A judge who wrote none of them scores all nine, takes the best and makes it better. In the product the person chooses from the best three | Model, then the person |
| Build | One self-contained page: markup, style and script. The builder films it, looks, and changes it until it holds up | Model |
| Check | A real browser uses the page on a desktop and a phone the way a visitor would, films it, and runs the checks below | Code |
| Critic | Somebody who has never seen the page says from the film alone what this person does, and what has to change | A second model |
| Fix | Only when the critic sends the page back or a check fails. Twice at most | Model |
| Fallback | If a check still fails, the person keeps the last good version, or one of the four designs | Code |

The film matters because a still picture shows none of what the owner votes for.
Code can also tell two of the owner's complaints by itself: a first screen where nothing moves, and a control that changes nothing.
On the phone it uses a finger, because a control that works with a mouse can fail under a thumb.

A build takes longer than a web request should, so run it as a [Cloudflare Workflow](https://developers.cloudflare.com/workflows/reference/limits/), which has no time limit on waiting for a step.
[Browser Run](https://developers.cloudflare.com/browser-run/pricing/) can do the checks: 10 browser hours a month are included in Workers Paid, then $0.09 an hour.

## Checks before a page can be published

- **True:** every name, employer, date, number and link on the page is in the approved facts. New wording is shown to the person as a suggestion.
- **Works on a phone:** no sideways scroll at 360px, no script errors, text large enough to read, buttons large enough to tap.
- **Open to everyone:** works with a keyboard, enough contrast, respects reduced motion, and has a plain text version.
- **Fast:** a size limit and a time limit on a slow phone.
- **Safe:** no login or payment fields, no attempt to reach another site, nothing that imitates a brand.
- **Not a repeat:** compare its picture with recent pages, because AI designs drift towards the same look.

The four designs keep a job: they are the plain text version, the free or instant version, and the fallback.

## The box a page runs in

Today's pages carry no script.
These pages need it, so every page is treated as untrusted, even though our own model wrote it: text in a résumé, a README or a linked page can try to steer the model.
People never paste their own code.

- The visitor opens a small **shell** that we wrote. It holds the title, the report link and the text version.
- The generated page sits inside it in a frame with `sandbox="allow-scripts"` and nothing more.
- The page's own policy allows no connections, no forms and no outside files.
- A small script of ours runs before the page's own. It removes WebRTC, which no page policy covers, and allows no nested frame, because a frame brings WebRTC back.
- The server refuses to serve the page outside the shell.
- Links leave only through the shell, only after a tap, and only to addresses in the approved facts.
- The shell keeps a stray sideways swipe on the page. Many browsers take one for "back", and the visitor would be gone.

**Tested on 2026-12-24** with a hostile page in Chromium:

| The page tried to | Result |
| --- | --- |
| Read cookies, storage or the shell | Blocked |
| Send data by fetch, image, beacon or form | Nothing left the browser |
| Move the whole tab to another site | Blocked |
| Move its own frame to another site | Blocked |
| Open a window without a tap | Blocked, but only without `allow-popups`; an earlier version with it let the window open |
| Be opened outside the shell | Refused; before that rule, it could send the visitor elsewhere |
| Send data by WebRTC, or through a nested frame | Got out at first; blocked once our script removed both |
| Open an approved link after a tap | Works |

Not tested: Safari, Firefox and a real iPhone.
The nested frame rule leans on Trusted Types, so check that each browser has it.
Test those before any page is public.
The no-script rules and tests for the four designs stay as they are.

## Which model

Choose by looking, not by name.
Give the same five briefs to each candidate, hide which made what, and have the owner and a few others pick the pages they would show off.
Candidates: Claude Fable 5.2, Claude Opus 5.6, and the best current OpenAI and Google models.
Keep the model behind one setting, so it can change when a better one appears.

**So far: Opus.**
Opus and Fable each made a page for the same five invented people, and the owner saw no difference between the two.
Opus costs half as much for each token, so it is the default, and every page the owner said yes to was made by it.
OpenAI and Google models were not tried.

Two things those ten pages showed still hold:

- All ten passed the automatic checks, yet four had a small visible fault: a covered title, a word or an email address cut in two, two controls overlapping. The model had only been shown the first screen. The tool now shows it the whole page in use, and checks for cut and covered words.
- For two of the five people, both models had nearly the same idea. The "not a repeat" check matters.

**Privacy:** résumés and answers are private, so Gemini's free tier is out ([DECISIONS.md](DECISIONS.md), "Free tier everywhere").
Claude Fable 5.2 and Opus 5.6 both require 30 days of data retention at Anthropic, so the privacy page must say that before anyone uses this.
Check the same for any other provider.

## What one page costs us in AI use

Measured on four pages for invented people, which the tool made without a hint from anybody between 2026-12-26 and 2026-12-28.
The model was Opus 5.6, at its list price of $4 in and $20 out for a million tokens.

| Page | Ideas and pick | Build | Critics | Fixes | All |
| --- | --- | --- | --- | --- | --- |
| Marivic, folder maker | $2.29 | $8.42 | $0.94 | $7.49 | $19.14 |
| Curtis, full stack developer | $2.39 | $4.66 | $0.93 | $6.45 | $14.42 |
| Jerwin, database administrator | $2.35 | $3.37 | $0.86 | $5.79 | $12.37 |
| Wren, nurse turned developer | $2.31 | $6.22 | $0.93 | $6.30 | $15.76 |
| **Average** | $2.33 | $5.67 | $0.91 | $6.51 | $15.42 |

- **Expect about $12 a page.** The average here is $15.42, but $3.22 of it is the price of making four pages side by side on one computer: steps waited for each other, and a long wait makes the model read everything again at full price. The tool now makes one page after another.
- That is several times the first estimate of $2.12. The first ten pages were that cheap, about $1.60 each, and they were turned down.
- Most of it is the build and the fixes. One round of critic and fixes costs about $3.71, and there are two at most.
- **Both rounds are worth it.** Two AI judges for each of three pages compared the page as built, after one round and after two, without knowing which was which. All six put them in the order they were made, and said that a visitor would notice each step.
- The nine ideas and the pick cost about $2.33. When the person chooses the idea, that is all we have spent if they walk away.
- Changes by talking come on top and are not measured yet.
- These numbers already include reusing the unchanged part of each request (prompt caching).

**With a cheaper model:** at the same number of tokens, Sonnet 5.6 would cost half, about $6, and Haiku 5.5 between $0.35 and $1.75, because its price rises five times once a conversation passes 100,000 tokens ([prices](https://platform.claude.com/docs/en/about-claude/pricing) read on 2026-12-28).
Nobody has tried either, so what their pages look like is unknown.

The pages were made on a Claude plan, so nobody was billed these amounts.
They come from the token counts in the logs, without what the plan's own app adds to every step.
With that, one page used about $24 of the plan.
A run with a key will show the exact price.

Every account needs a hard limit on builds and changes, and the whole feature needs a daily spending cap that stops new builds.
Both must exist before the first outside person uses it.

## How this fits the plan of 28 December

Part 6 of [NEXT.md](NEXT.md) was written after these pages were made, and it asks for cost and abuse to be settled first.

| That plan | This one | What it means |
| --- | --- | --- |
| The free page uses no AI | The four fixed designs are the free version | The same |
| AI is for paying people, or once per proven account | Open until now | Settled |
| One AI page stops at $1, and the whole site has a daily stop | About $12 a page, measured | **They do not fit.** The ideas and the pick alone cost more than $2 |
| Ten pages with a cheaper model before anything is promised | Only Opus and Fable were tried | The next thing to measure |
| Looks come from the person, and we invent no themes | Three designers propose ideas from the person's own work | The owner says whether that counts. When the person brings the idea, that step falls away |
| A separate domain, reports and take-down from the first day, out of search engines at first | The same | The same |
| A spam check before a page is public, and every night after | Checks before it is public | Add the nightly check |

## Order of work

| Phase | What | Done when |
| --- | --- | --- |
| 1. Prove it | A local tool: a brief goes in, three directions and a checked page come out. Run the model comparison with invented people | The owner would show off at least four of five pages, and the real cost per page is known. Not met yet: four of the pages made since the first ten got a yes, and the newest four wait for a verdict. The cost is known, and it is about twelve times the stop in [NEXT.md](NEXT.md) |
| 2. Prove the box | The shell on a test address, tried on a real iPhone, an Android phone and Firefox | Nothing gets out, and the pages still feel right |
| 3. Real people | Five to ten volunteers do the interview, with us running the tool by hand | Most of them want to publish the result |
| 4. The product | Sign-in, saved drafts, the interview, change by talking, undo, limits | Someone finishes a page alone, on a phone |
| 5. Publish | The separate domain, names, report link, takedown, `noindex` at first | A test account can publish, change, unpublish and be taken down |
| 6. Open slowly | Invited people first | The owner decides whether to open it |

Phases 1 to 3 come before sign-in and an editor on purpose: if the pages are not good enough, we stop there and have lost little.
Everything stays behind a switch that is off.

## What the owner decides

- **Now:** whether a page like these is something people pay for, or whether it has to fit under $1.
- **To finish phase 1:** a paid AI key and a spending cap, to compare other models.
- **Before phase 3:** how volunteers agree to their details being sent to the AI provider.
- **Before phase 5:** the domain.
- **Before phase 6:** what a made page costs the person. The free page uses no AI.
