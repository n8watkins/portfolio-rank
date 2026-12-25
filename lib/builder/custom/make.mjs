// The steps from a brief to a checked page. Every step takes `ask` (model.mjs)
// and, where it looks at a page, `look` (openLook below), so the tests can
// run all of it with a stand-in model.
import { checkInBrowser, checkSource, failures } from "./check.mjs";
import { startBox } from "./box.mjs";
import { embedFonts, fillContacts, fillPictures, takeHtml } from "./page.mjs";
import { STYLES } from "./kinds.mjs";
import { IDEAS_SCHEMA, ideasPrompt, LOOKS_RIGHT, pagePrompt, reviewPrompt, screenPrompt, SYSTEM } from "./prompts.mjs";

// Room for an answer, thinking included. The budget sets aside all of it.
const ROOM = { ideas: 16_000, screen: 24_000, page: 48_000 };
// The pages the owner turned down had one look at themselves; the ones they
// said yes to had three. A third is only for something that still fails.
const REVIEWS = 2;
const MAX_REVIEWS = 3;

/** Three directions in the kind of page they picked, or one of each kind: { sentence, directions, favourite }. */
export async function makeIdeas(ask, brief) {
  const ideas = await ask({ stage: "ideas", system: SYSTEM, content: ideasPrompt(brief), schema: IDEAS_SCHEMA, maxTokens: ROOM.ideas });
  const kinds = brief.answers.style ? Array(3).fill(brief.answers.style) : Object.keys(STYLES);
  const got = (ideas.directions ?? []).map((d) => d.style);
  if ([...got].sort().join() !== [...kinds].sort().join()) throw new Error(`asked for directions in ${kinds.join(", ")}, got ${got.join(", ") || "none"}`);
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

/** What a page is once code has finished it: contacts, fonts and pictures in, source checked. */
export async function finish(source, brief, fonts) {
  const filled = fillContacts(source, brief.contacts);
  const { html, problems } = await embedFonts(filled, fonts);
  return { source, html: fillPictures(html, brief.pictures), problems: [...checkSource(filled, brief), ...problems.map((what) => ({ level: "look", what }))] };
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
 * The whole page from a picked direction. The model looks at its own page
 * twice, because an ugly page passes every automatic check, and a third time
 * only while something still fails. It can stop sooner by saying it looks right. The best version is kept, so a
 * repair can never make the result worse. `ok` false means the person should
 * get one of the four fixed designs instead.
 */
export async function makePage({ ask, look, brief, direction, screen, fonts, onStep = () => {} }) {
  const examine = async (source) => {
    const page = await finish(source, brief, fonts);
    const seen = await look(page.html, brief);
    return { ...page, problems: [...page.problems, ...seen.problems], shots: seen.shots };
  };
  onStep("building the page");
  let best = await examine(await askForHtml(ask, "page", pagePrompt(brief, direction, screen), ROOM.page));
  let latest = best;
  const notes = [];
  for (let round = 1; round <= MAX_REVIEWS; round++) {
    if (round > REVIEWS && !failures(best.problems)) break;
    onStep(`review ${round}: ${failures(latest.problems)} to fix`);
    try {
      const answer = await ask({ stage: `review ${round}`, system: SYSTEM, content: reviewPrompt(brief, direction, latest.source, latest.problems, latest.shots), maxTokens: ROOM.page });
      const source = takeHtml(answer);
      if (!source) {
        if (!answer.includes(LOOKS_RIGHT)) notes.push(`review ${round} gave no page`);
        break;
      }
      latest = await examine(source);
      if (failures(latest.problems) <= failures(best.problems)) best = latest;
    } catch (e) {
      // The page already paid for is worth more than the error.
      notes.push(`review ${round} stopped: ${e.message}`);
      break;
    }
  }
  return { ...best, ok: failures(best.problems) === 0, notes };
}
