# One-of-a-kind pages: the plan

The owner looked at the four fixed designs on 2026-12-24 and found them decent, but too close to templates people can already get.
The new direction: we ask people who they are and what they love, and a top AI model designs a page made for them.
The owner approved this direction and this level after seeing three sample pages, each made from the interview answers of an invented person.

**Nothing here is on the site.**
Phase 1 has a local trial tool, in pull request 463.
The direction is approved; the details below are proposals, and each phase waits for the owner's yes.
[BUILDER.md](BUILDER.md) describes what exists today.

## What a person does

1. **Bring the facts.** A résumé, GitHub, pictures. They check what we read, as the builder already does.
2. **Answer a short interview.** About three minutes, mostly tapping.
3. **See the directions.** One of each kind of page (sleek, immersive, work first, drawn), or three of the kind they picked. Each is a one-line idea and a real first screen, not a colour change.
4. **Pick one, or mix them.** The model builds the whole page.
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
| What kind of page do you want? Sleek, immersive, work first or drawn | Tap | No |
| Which of these two do you like more? | Six pairs of pictures | No |
| How wild should it be? | Safe, bold or crazy, up to what their field allows | No |
| What look do you love? A site, game, film or place | Words, link or picture | No |
| What do you never want to see on your page? | Words | No |

- The model may ask one or two follow-ups made for that person.
- It then says the idea back in one sentence, and the person can correct it before any design is made.
- Life outside work is a detail on the page, never its theme. The first ten pages were built around it, and that is much of why they were turned down.
- The person's field sets how wild the page may be, and what the people who hire there trust.
- Real pictures of the work matter as much as the answers, so ask for them early.

## How a page is made

| Stage | What happens | Who decides |
| --- | --- | --- |
| Facts | The existing import and fact check make one approved list of facts | Code and the person |
| Brief | Answers become a short brief: idea, mood, what to avoid | Model, then the person |
| Directions | One first screen for each kind of page, or three of the kind they picked, that must differ in layout and type | Model, then the person |
| Build | One self-contained page: markup, style and script | Model |
| Check | A real browser opens it on a phone and a desktop size, and code runs the checks below | Code |
| Repair | The model gets the failures and the pictures, two looks at its own page, and a third if something still fails | Model |
| Fallback | If it still fails, the person keeps the last good version, or one of the four designs | Code |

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

**Result: the first ten pages were not good enough.**
Opus and Fable each made a page for the same five invented people.
On 2026-12-24 the owner said yes to all ten, and on 2026-12-25 took that back after a closer look: too arty, too jagged, and poor portfolios.
What the owner asked for instead:

- The person's field sets the limits. A page for someone in tech cannot be this wild.
- Offer several kinds of page and let the person choose: sleek, immersive, work first, or drawn.
- The page must work as a portfolio, not only as an idea.

**Second try, 2026-12-25: approved.**
Opus made one page of each kind for one invented engineer, with project screenshots, and the owner said to build the tool this way.
That is one field, and one person with good screenshots. Other fields, and people with poor pictures or none, still have to be judged.

The owner saw no difference between the two models, so Opus is the default because it costs less.
OpenAI and Google models were not tried.

What else the ten pages showed:

- All ten passed the automatic checks, yet four had a small visible fault: a covered title, a word or an email address cut in two, two controls overlapping. The model had only been shown the first screen. The tool now shows it the whole page and checks for cut and covered words.
- For two of the five people, both models had nearly the same idea. The "not a repeat" check matters.

**Privacy:** résumés and answers are private, so Gemini's free tier is out ([DECISIONS.md](DECISIONS.md), "Free tier everywhere").
Claude Fable 5.2 and Opus 5.6 both require 30 days of data retention at Anthropic, so the privacy page must say that before anyone uses this.
Check the same for any other provider.

## What one page may cost us in AI use

An estimate, not a measurement.
The three samples were 14 to 19 KB each; the token counts below are assumptions that allow for thinking and pictures.

| Part | Tokens in | Tokens out | Opus 5.6 ($4 in, $20 out per million) | Fable 5.2 ($8 in, $40 out) |
| --- | --- | --- | --- | --- |
| Interview and brief | 10,000 | 4,000 | $0.12 | $0.24 |
| Three directions | 30,000 | 30,000 | $0.72 | $1.44 |
| Full page | 15,000 | 25,000 | $0.56 | $1.12 |
| Two rounds of repair | 60,000 | 24,000 | $0.72 | $1.44 |
| **First finished page** | | | **$2.12** | **$4.24** |
| Ten changes | 150,000 | 50,000 | $1.60 | $3.20 |
| **With ten changes** | | | **$3.72** | **$7.44** |

**From the ten test pages, on 2026-12-24:** about $1.60 a page with Opus and $4.00 with Fable at these prices.
Those pages used an older process. The new one shows the model the project pictures, draws up to four first screens and always reviews twice, so expect more than this.
They were made on a Claude plan, not with an API key, so this is still an estimate: token counts from the logs, minus what the plan's own app added.
Each run drew one first screen instead of three, had prompt caching, and showed the model fewer pictures than the tool does now.
One run with a key will give the real cost.

Reusing the unchanged part of each request (prompt caching) should lower this.
Every account needs a hard limit on builds and changes, and the whole feature needs a daily spending cap that stops new builds.
Both must exist before the first outside person uses it.

## Order of work

| Phase | What | Done when |
| --- | --- | --- |
| 1. Prove it | A local tool: a brief goes in, three directions and a checked page come out. Run the model comparison with invented people | The owner would show off at least four of five pages, and the real cost per page is known. Not met yet: the first ten pages were turned down, four newer ones for one engineer were approved, and other people and the cost still need a run with a key |
| 2. Prove the box | The shell on a test address, tried on a real iPhone, an Android phone and Firefox | Nothing gets out, and the pages still feel right |
| 3. Real people | Five to ten volunteers do the interview, with us running the tool by hand | Most of them want to publish the result |
| 4. The product | Sign-in, saved drafts, the interview, change by talking, undo, limits | Someone finishes a page alone, on a phone |
| 5. Publish | The separate domain, names, report link, takedown, `noindex` at first | A test account can publish, change, unpublish and be taken down |
| 6. Open slowly | Invited people first | The owner decides whether to open it |

Phases 1 to 3 come before sign-in and an editor on purpose: if the pages are not good enough, we stop there and have lost little.
Everything stays behind a switch that is off.

## What the owner decides

- **Before phase 1:** a paid AI key and a spending cap for the comparison.
- **Before phase 3:** how volunteers agree to their details being sent to the AI provider.
- **Before phase 5:** the domain.
- **Before phase 6:** what is free and what is paid.
