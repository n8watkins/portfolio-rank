// The steps from a brief to a checked page. Every step takes `ask` (model.mjs)
// and, where it looks at a page, `look` (openLook below), so the tests can
// run all of it with a stand-in model.
import { checkInBrowser, checkSource, failures } from "./check.mjs";
import { startBox } from "./box.mjs";
import { withStandIns } from "./brief.mjs";
import { embedFonts, fillContacts, takeHtml } from "./page.mjs";
import { IDEAS_SCHEMA, ideasPrompt, LOOKS_RIGHT, pagePrompt, plansFor, reviewPrompt, screenPrompt, SYSTEM } from "./prompts.mjs";

// Room for an answer, thinking included. The budget sets aside all of it.
const ROOM = { ideas: 16_000, screen: 24_000, page: 48_000 };
const MAX_REVIEWS = 2;

/** One plan, or three ideas for somebody who wants to be surprised: { sentence, directions, favourite }. */
export async function makeIdeas(ask, brief) {
  const count = plansFor(brief);
  const ideas = await ask({ stage: "ideas", system: SYSTEM, content: ideasPrompt(brief), schema: IDEAS_SCHEMA, maxTokens: ROOM.ideas });
  if (ideas.directions?.length !== count) throw new Error(`asked for ${count} directions, got ${ideas.directions?.length ?? 0}`);
  if (!ideas.directions[ideas.favourite - 1]) ideas.favourite = 1;
  return ideas;
}

async function askForHtml(ask, stage, content, maxTokens) {
  const html = takeHtml(await ask({ stage, system: SYSTEM, content, maxTokens }));
  if (!html) throw new Error(`${stage}: the answer had no HTML document in it`);
  return html;
}

/** The working first screen of one direction, as the model wrote it. */
export const makeScreen = (ask, brief, direction) => askForHtml(ask, "screen", screenPrompt(brief, direction), ROOM.screen);

/** What a page is once code has finished it: contacts in, fonts in, source checked. */
export async function finish(source, brief, fonts) {
  const filled = fillContacts(source, brief.contacts);
  const { html, problems } = await embedFonts(filled, fonts);
  return { source, html, problems: [...checkSource(filled, brief), ...problems.map((what) => ({ level: "look", what }))] };
}

/** look(html, brief) -> { problems, shots }: opens a page in the box, in a real browser. */
export async function openLook(browser) {
  const pages = new Map();
  const box = await startBox({ pages });
  let n = 0;
  return {
    async look(html, brief) {
      const id = `check-${++n}`;
      pages.set(id, { html, title: brief.name, content: brief.content, links: brief.links });
      try {
        return await checkInBrowser(browser, `${box.origin}/p/${id}`, brief);
      } finally {
        pages.delete(id);
      }
    },
    close: box.close,
  };
}

/**
 * The whole page from a picked direction. The model always sees its own page
 * once, because a broken drawing passes every automatic check; it gets a
 * second try only while something still fails. The best version is kept, so a
 * repair can never make the result worse. What the model is shown holds
 * stand-ins for the contacts; the version kept is checked once more with the
 * real ones, and nobody is sent that look. `ok` false means the person should
 * get one of the four fixed designs instead.
 */
export async function makePage({ ask, look, brief, direction, screen, fonts, onStep = () => {} }) {
  const examine = async (source, as) => {
    const page = await finish(source, as, fonts);
    const seen = await look(page.html, as);
    return { ...page, problems: [...page.problems, ...seen.problems], shots: seen.shots };
  };
  const standIns = withStandIns(brief);
  onStep("building the page");
  let best = await examine(await askForHtml(ask, "page", pagePrompt(brief, direction, screen), ROOM.page), standIns);
  let latest = best;
  const notes = [];
  for (let round = 1; round <= MAX_REVIEWS; round++) {
    if (round > 1 && !failures(best.problems)) break;
    onStep(`review ${round}: ${failures(latest.problems)} to fix`);
    try {
      const answer = await ask({ stage: `review ${round}`, system: SYSTEM, content: reviewPrompt(brief, direction, latest.source, latest.problems, latest.shots), maxTokens: ROOM.page });
      const source = takeHtml(answer);
      if (!source) {
        if (!answer.includes(LOOKS_RIGHT)) notes.push(`review ${round} gave no page`);
        break;
      }
      latest = await examine(source, standIns);
      if (failures(latest.problems) <= failures(best.problems)) best = latest;
    } catch (e) {
      // The page already paid for is worth more than the error.
      notes.push(`review ${round} stopped: ${e.message}`);
      break;
    }
  }
  const kept = await examine(best.source, brief);
  return { ...kept, ok: failures(kept.problems) === 0, notes };
}
