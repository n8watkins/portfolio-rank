// The steps from a brief to a finished page, and what each is asked:
//
//   concepts-change, concepts-place, concepts-work
//                 three designers, side by side, each with three ideas
//   pick          a fresh judge picks one and makes it better
//   build         the page. Its builder films it, looks, and changes it until it holds up
//   critique-1    somebody who has never seen it looks at the film
//   fix-1         a builder works through what they found
//   critique-2, fix-2   the same again, if the first critic sent it back
//
// makePage() does them with a paid model. Claude Code can do the same steps on
// a Claude plan: promptFor() is what both are told. Everything that costs
// money or opens a browser is handed in, so the tests run all of it with
// stand-ins.
import { createHash } from "node:crypto";
import fs from "node:fs";
import { checkInBrowser, checkSource, fail as problem, failures, pace } from "./check.mjs";
import { startBox } from "./box.mjs";
import { filmPage } from "./film.mjs";
import { embedFonts, fillContacts, fillPictures, takeHtml } from "./page.mjs";
import { seeable, sheet } from "./pictures.mjs";
import * as P from "./prompts.mjs";

/** Critics after the first version. A second one only when the first sent the page back. */
export const ROUNDS = 2;
const START = Object.keys(P.STARTS);
export const STEPS = [...START.map((s) => `concepts-${s}`), "pick", "build", ...Array.from({ length: ROUNDS }, (_, i) => [`critique-${i + 1}`, `fix-${i + 1}`]).flat()];

/** Pages the owner said yes to, on one picture. */
const LEVEL = fs.readFileSync(new URL("level.jpg", import.meta.url)).toString("base64");

/**
 * What a step is asked, as content blocks. `have(step)` gives an earlier
 * step's answer, and `seen` is the last look at the page: { takes, problems }.
 */
export function promptFor(step, { brief, have, seen }) {
  const [kind, which] = step.split("-");
  const need = (s) => have(s) ?? fail(`${step} needs the answer of ${s} first`);
  if (kind === "concepts") return P.conceptsPrompt(brief, which);
  if (kind === "pick") {
    // One designer who came back with nothing does not stop the others.
    const ideas = ideasOf(have);
    return ideas.length ? P.pickPrompt(brief, ideas) : fail("pick needs the ideas first");
  }
  const { concept } = need("pick");
  if (kind === "build") return P.buildPrompt(brief, concept, LEVEL);
  if (kind === "critique") return P.critiquePrompt(brief, concept, { ...seen, level: LEVEL });
  // Whoever fixes the page may not be who built it, so they get that job first.
  return [...P.buildPrompt(brief, concept, LEVEL), ...P.fixPrompt(need(`critique-${which}`), seen)];
}
function fail(message) {
  throw new Error(message);
}
/** All the ideas in one list, in a fixed order: the pick names them by number. */
export const ideasOf = (have) => START.flatMap((s) => have(`concepts-${s}`)?.concepts ?? []);

/** What a page is once code has finished it: contacts, fonts and pictures in, source checked. */
export async function finish(source, brief, fonts) {
  const filled = fillContacts(source, brief.contacts);
  const { html, problems } = await embedFonts(filled, fonts);
  return { source, html: fillPictures(html, brief.pictures), problems: [...checkSource(filled, brief), ...problems.map((what) => ({ level: "look", what }))] };
}

/** Names one version of a page for one version of the person's facts, so that pictures of another are never taken for it. */
export const fingerprint = (source, brief) => createHash("sha256").update(JSON.stringify([source, brief])).digest("hex");

/** A few pictures take a light page a third of a second. */
const SLOW_MS = 900;

/**
 * Eyes for one browser: look(source, brief, part) finishes a page, opens it in
 * the box and returns { html, problems, takes: [{ name, label, data }] }, each
 * take a JPEG in base64. "all" also runs the checks and photographs the page
 * from top to bottom; any other part is one film (film.mjs).
 */
export async function openLook(browser, fonts = { cache: new Map() }) {
  const pages = new Map();
  const box = await startBox({ pages });
  let n = 0;
  return {
    async look(source, brief, part = "all") {
      const page = await finish(source, brief, fonts);
      const id = `look-${++n}`;
      pages.set(id, { html: page.html, title: brief.name, content: brief.content, links: brief.links });
      try {
        const address = `${box.origin}/p/${id}`;
        // Most of the time goes on waiting for a page to move, so everything runs side by side. A page that keeps this computer busy gets it to itself.
        const { ms, faults } = part === "all" ? await pace(browser, address) : { ms: 0 };
        if (faults) return { ...page, problems: [...page.problems, ...faults.map(problem)], takes: [] };
        const oneByOne = ms > SLOW_MS;
        const filming = filmPage(browser, address, brief, part, { oneByOne });
        if (oneByOne) await filming;
        const [film, seen] = await Promise.all([filming, part === "all" && checkInBrowser(browser, address, brief)]);
        const takes = [...film.takes];
        const problems = [...film.problems];
        if (seen) {
          problems.unshift(...page.problems, ...seen.problems);
          for (const [view, label, columns, size] of [["desktop", "The whole page on a desktop, from top to bottom, left to right and then down", 3, 768], ["phone", "The whole page on a small phone, 360 by 740, with reduced motion on", 9, 252]]) {
            const shots = seen.shots.filter((s) => s.view === view).map((s) => s.data);
            if (shots.length) takes.push({ name: `whole-${view}`, label, data: await sheet(shots, { columns, size }) });
          }
        }
        return { ...page, problems, takes: takes.map((t) => ({ ...t, data: t.data.toString("base64") })) };
      } finally {
        pages.delete(id);
      }
    },
    close: box.close,
  };
}

/** What the builder can do besides answering. */
export const TOOLS = [
  {
    name: "change_page",
    description: "Changes the page. Each change replaces the text from the start of `from` to the end of `to` with `put`. `from` must occur exactly once in the page as it is by then, and `to` is the next place it occurs after that; leave `to` empty to replace `from` alone. To replace a long part, name only how it starts and how it ends.",
    input_schema: {
      type: "object",
      additionalProperties: false,
      required: ["changes"],
      properties: { changes: { type: "array", items: { type: "object", additionalProperties: false, required: ["from"], properties: { from: { type: "string" }, to: { type: "string" }, put: { type: "string" } } } } },
    },
  },
  {
    name: "film_page",
    description: 'Uses the page as a visitor would and shows it to you: "first" is the first screen left alone, "world" its control in use, a project\'s exact title that project in use, "phone" the same on a phone, "all" everything with the automatic checks and the whole page from top to bottom.',
    input_schema: { type: "object", additionalProperties: false, required: ["part"], properties: { part: { type: "string" } } },
  },
];

/** The page with some changes made to it. Throws what to tell the model when one cannot be made. */
export function changePage(source, changes) {
  let out = source;
  for (const { from, to = "", put = "" } of changes) {
    const at = from ? out.indexOf(from) : -1;
    const quote = JSON.stringify(from.slice(0, 80));
    if (at < 0) throw new Error(`Nothing was changed: ${quote} is not in the page.`);
    if (out.indexOf(from, at + 1) >= 0) throw new Error(`Nothing was changed: ${quote} is in the page more than once. Give more of it.`);
    const end = to ? out.indexOf(to, at + from.length) : at + from.length;
    if (end < 0) throw new Error(`Nothing was changed: ${JSON.stringify(to.slice(0, 80))} does not come after ${quote}.`);
    out = out.slice(0, at) + put + out.slice(end + to.length);
  }
  return out;
}

// Room for an answer in tokens, thinking included. The budget sets aside all of
// it. A page and the thinking before it took up to 70,000, and one that is cut
// off is lost with everything it cost.
const ROOM = { ideas: 32_000, page: 120_000, change: 48_000 };
// The pages the owner said yes to were built at medium effort. An idea costs little and decides everything.
const EFFORT = { ideas: "high", build: "medium" };
export const SCHEMAS = { concepts: P.CONCEPTS_SCHEMA, pick: P.PICK_SCHEMA, critique: P.CRITIQUE_SCHEMA };

/**
 * The whole page. `model` is { ask, converse } (model.mjs), `look` comes from
 * openLook, and `run` keeps every step's answer by name: get(step) and
 * set(step, value). A run that stopped carries on after its last answer.
 * Returns { ok, html, source, problems, takes, notes }. `ok` false means the
 * person should get one of the four fixed designs instead.
 */
export async function makePage({ model, look, brief, run, onStep = () => {} }) {
  const notes = [];
  const have = (step) => run.get(step);
  const told = { ...brief, pictures: await Promise.all(brief.pictures.map(async (p) => ({ ...p, data: await seeable(p.data) }))) };

  const question = async (step, seen) => {
    if (have(step)) return have(step);
    onStep(step);
    const [kind] = step.split("-");
    const answer = await model.ask({ stage: step, system: P.SYSTEM, content: promptFor(step, { brief: told, have, seen }), schema: SCHEMAS[kind], effort: EFFORT.ideas, maxTokens: ROOM.ideas });
    const wrong = P.answerMisfits(kind, answer, brief, kind === "pick" ? ideasOf(have) : []);
    if (wrong.length) throw new Error(`${step}: ${wrong.join("; ")}`);
    run.set(step, answer);
    return answer;
  };
  // All of them finish before an error stops the run: an answer that was paid for is kept.
  const ideas = await Promise.allSettled(START.map((s) => question(`concepts-${s}`)));
  for (const { reason } of ideas) if (reason) throw reason;
  await question("pick");

  // Looking takes a minute or two, so no version is looked at twice.
  const seen = new Map();
  const seeAll = async (source) => {
    if (!seen.has(source)) seen.set(source, await look(source, brief, "all"));
    return seen.get(source);
  };
  let source = have("page");
  const change = (next) => run.set("page", (source = next));
  // A page from before a stop wins if what comes now breaks it.
  if (source) await seeAll(source);

  // A conversation of its own for the build and for each round of fixes: a long
  // one costs more with every turn, and grows past what the provider accepts.
  const talk = () => model.converse({
    system: P.SYSTEM,
    tools: TOOLS,
    effort: EFFORT.build,
    maxTokens: ROOM.change,
    async run(name, input) {
      if (!source) throw new Error("There is no page yet. Answer with the whole HTML document first.");
      if (name === "change_page") {
        change(changePage(source, input.changes));
        return [{ type: "text", text: "Changed." }];
      }
      const { takes, problems } = input.part === "all" ? await seeAll(source) : await look(source, brief, input.part);
      if (!takes.length) throw new Error(`There is no part called "${input.part}" to film. ${problems.map((p) => p.what).join("; ")}`);
      return [...P.shown(takes), { type: "text", text: P.found(problems) }];
    },
  });

  try {
    const how = "film_page shows it to you, and change_page changes it.";
    if (!have("build")) {
      onStep("build");
      const say = talk();
      const job = promptFor("build", { brief: told, have });
      const work = P.workPrompt(how);
      if (source) await say("build", [...job, { type: "text", text: `The page as far as it got:\n${source}` }, work]);
      else {
        const first = await say("build", [...job, { type: "text", text: "Answer with the whole HTML document and nothing else. You get to see it and change it afterwards." }], { maxTokens: ROOM.page });
        change(takeHtml(first) ?? fail("build: the answer had no HTML document in it"));
        await say("build", [work]);
      }
      run.set("build", { done: true });
    }
    for (let round = 1; round <= ROUNDS; round++) {
      const now = await seeAll(source);
      const critique = await question(`critique-${round}`, now);
      if (!P.mustFix(critique) && !failures(now.problems)) break;
      if (have(`fix-${round}`)) continue;
      onStep(`fix-${round}`);
      const page = { type: "text", text: `The page as it is now:\n${source}\n\n${how} Stop when filming "all" finds nothing that fails on the exact final version.` };
      await talk()(`fix-${round}`, [...promptFor(`fix-${round}`, { brief: told, have, seen: now }), page]);
      run.set(`fix-${round}`, { done: true });
    }
  } catch (e) {
    // The page already paid for is worth more than the error.
    if (!source) throw e;
    notes.push(`stopped early: ${e.message}`);
  }

  // A change that broke something must not win over the version before it.
  let last = await seeAll(source);
  for (const earlier of [...seen.values()].reverse()) if (failures(earlier.problems) < failures(last.problems)) last = earlier;
  if (last.source !== source) notes.push("the last changes broke a check, so an earlier version was kept");
  return { ...last, ok: failures(last.problems) === 0, notes };
}
