#!/usr/bin/env node
// Makes one-of-a-kind portfolio pages on this machine, to find out whether
// they are good enough and what they really cost (lib/builder/custom/README.md).
// Nothing here is part of the site: no switch, no route, nothing published.
//
//   ... people                              who there is to try it with
//   ... directions --person ines            an idea for each kind of page, with working first screens
//   ... directions --person ines --style sleek   three ideas of one kind
//   ... page --run DIR --pick 2             the whole page from one of them
//   ... compare --cap 50                    every person with every model, names hidden
//   ... open --run DIR                      look at a run's pages in the safety box, and vote
//   ... results --run DIR                   who made what, the votes and the cost
//   ... check FILE --person ines            the checks alone, on any page. Free.
//
// directions uses Opus unless --model says otherwise, page the model that made
// the directions, and compare every model.
// directions, page and compare spend money: they need ANTHROPIC_API_KEY and
// stop at --cap dollars (default 5; compare must be given one). Everything is
// written to builder-runs/, which git ignores, with a ledger of every request.
// BUILDER_CHROMIUM names a browser other than Playwright's own.
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { startBox } from "../lib/builder/custom/box.mjs";
import { briefFor } from "../lib/builder/custom/brief.mjs";
import { STYLES } from "../lib/builder/custom/kinds.mjs";
import { finish, makeIdeas, makePage, makeScreen, openLook } from "../lib/builder/custom/make.mjs";
import { Budget, createAsk, DEFAULT_MODEL, MODELS } from "../lib/builder/custom/model.mjs";
import { readPerson } from "../lib/builder/custom/people.mjs";
import { PROMPT_VERSION } from "../lib/builder/custom/prompts.mjs";
import { reviewPage, shuffled } from "../lib/builder/custom/review.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const PEOPLE = path.join(ROOT, "lib/builder/custom/people");
const RUNS = path.join(ROOT, "builder-runs");

const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    person: { type: "string", multiple: true },
    model: { type: "string", multiple: true },
    style: { type: "string" },
    run: { type: "string" },
    pick: { type: "string" },
    cap: { type: "string" },
    "total-cap": { type: "string", default: "50" },
    port: { type: "string", default: "7690" },
  },
});
const [command, file] = positionals;

const stop = (message) => {
  console.error(message);
  process.exit(1);
};
const readJson = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
const write = (f, data) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, typeof data === "string" || Buffer.isBuffer(data) ? data : `${JSON.stringify(data, null, 2)}\n`);
};
const allPeople = () => fs.readdirSync(PEOPLE).filter((f) => f.endsWith(".json")).map((f) => f.replace(/\.json$/, ""));

/** A person by name from people/, or a path to a file of the same shape. */
function readBrief(name) {
  const f = name.endsWith(".json") ? name : path.join(PEOPLE, `${name}.json`);
  if (!fs.existsSync(f)) stop(`No person "${name}". There are: ${allPeople().join(", ")}`);
  if (opt.style && !Object.hasOwn(STYLES, opt.style)) stop(`No kind of page "${opt.style}". There are: ${Object.keys(STYLES).join(", ")}`);
  const person = readPerson(f);
  const brief = briefFor(opt.style ? { ...person, answers: { ...person.answers, style: opt.style } } : person);
  if (brief.errors.length) stop(`${name}: ${brief.errors.join("; ")}`);
  return brief;
}

function budget() {
  const cap = Number(opt.cap ?? (command === "compare" ? NaN : 5));
  const totalCap = Number(opt["total-cap"]);
  if (!(cap > 0) || !(totalCap > 0)) stop("Give a spending limit in dollars, such as --cap 50");
  return new Budget({ cap, totalCap, ledger: path.join(RUNS, "ledger.jsonl") });
}
const models = () => {
  const named = opt.model ?? (command === "compare" ? Object.keys(MODELS) : [DEFAULT_MODEL]);
  const wrong = named.filter((m) => !MODELS[m]);
  if (wrong.length) stop(`No model "${wrong[0]}". There are: ${Object.keys(MODELS).join(", ")}`);
  return named;
};
// The last three draw WebGL without a graphics card, so an immersive page can be seen and photographed.
const launch = () => chromium.launch({ headless: true, args: ["--mute-audio", "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"], ...(process.env.BUILDER_CHROMIUM ? { executablePath: process.env.BUILDER_CHROMIUM } : {}) });
const runDir = () => {
  if (!opt.run || !fs.existsSync(opt.run)) stop("Give the run's folder, such as --run builder-runs/2026-12-24-ines");
  return path.resolve(opt.run);
};
const say = (...a) => console.log(...a);
const sayProblems = (problems) => problems.forEach((p) => say(`  ${p.level}: ${p.what}`));

/** Puts a finished page in a run's folder and on its list (made.json). */
function keep(dir, id, entry, page) {
  write(path.join(dir, `${id}.html`), page.html);
  for (const s of page.shots ?? []) write(path.join(dir, `${id}-${s.name}.jpg`), Buffer.from(s.data, "base64"));
  const list = path.join(dir, "made.json");
  const made = fs.existsSync(list) ? readJson(list) : [];
  write(list, [...made.filter((m) => m.id !== id), { id, ...entry, problems: page.problems, notes: page.notes ?? [] }]);
}

async function directions() {
  const [person] = opt.person ?? stop("Say who, such as --person ines");
  const [model] = models();
  const brief = readBrief(person);
  const money = budget();
  const ask = createAsk({ model, budget: money });
  const dir = path.join(RUNS, `${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}-${path.basename(person, ".json")}`);
  const ideas = await makeIdeas(ask, brief);
  write(path.join(dir, "ideas.json"), { person, model, prompt: PROMPT_VERSION, ...ideas });
  say(`\n${ideas.sentence}\n`);
  ideas.directions.forEach((d, i) => say(`${i + 1}. ${STYLES[d.style].label}. ${d.name}: ${d.idea}`));
  const browser = await launch();
  const { look, close } = await openLook(browser);
  try {
    // One lost screen should not lose the others.
    const results = await Promise.allSettled(
      ideas.directions.map(async (d, i) => {
        const source = await makeScreen(ask, brief, d);
        write(path.join(dir, `screen-${i + 1}.source.html`), source);
        const page = await finish(source, brief);
        const seen = await look(page.html, brief);
        return { ...page, shots: seen.shots };
      }),
    );
    results.forEach((r, i) => {
      if (r.status === "fulfilled") keep(dir, `screen-${i + 1}`, { person, model, title: ideas.directions[i].name }, { ...r.value, problems: [] });
      else say(`  direction ${i + 1} failed: ${r.reason.message}`);
    });
  } finally {
    await close();
    await browser.close();
  }
  say(`\nCost: $${money.spent.toFixed(2)}\nLook:  node scripts/builder-custom.mjs open --run ${path.relative(process.cwd(), dir)}\nBuild: node scripts/builder-custom.mjs page --run ${path.relative(process.cwd(), dir)} --pick N`);
}

async function page() {
  const dir = runDir();
  const ideas = readJson(path.join(dir, "ideas.json"));
  const n = Number(opt.pick);
  const screen = path.join(dir, `screen-${n}.source.html`);
  if (!ideas.directions[n - 1] || !fs.existsSync(screen)) stop("Say which direction, such as --pick 2");
  const model = opt.model?.[0] ?? ideas.model;
  const brief = readBrief(ideas.person);
  const money = budget();
  const ask = createAsk({ model, budget: money });
  const browser = await launch();
  const { look, close } = await openLook(browser);
  try {
    const made = await makePage({ ask, look, brief, direction: ideas.directions[n - 1], screen: fs.readFileSync(screen, "utf8"), onStep: say });
    keep(dir, `page-${n}`, { person: ideas.person, model, title: ideas.directions[n - 1].name, ok: made.ok, usd: money.spent }, made);
    say(made.ok ? "The page passed every check." : "The page still fails a check, so this person would get one of the four designs.");
    sayProblems(made.problems);
    made.notes.forEach((x) => say(`  note: ${x}`));
  } finally {
    await close();
    await browser.close();
  }
  say(`Cost: $${money.spent.toFixed(2)}\nLook: node scripts/builder-custom.mjs open --run ${path.relative(process.cwd(), dir)}`);
}

async function compare() {
  const people = opt.person ?? allPeople();
  const chosen = models();
  const money = budget();
  const dir = opt.run ? path.resolve(opt.run) : path.join(RUNS, `${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}-compare`);
  const asks = Object.fromEntries(chosen.map((m) => [m, createAsk({ model: m, budget: money })]));
  const done = fs.existsSync(path.join(dir, "made.json")) ? readJson(path.join(dir, "made.json")) : [];
  const browser = await launch();
  const { look, close } = await openLook(browser);
  try {
    // One at a time: the cost of each page is what was spent while it was made.
    for (const person of people) {
      const brief = readBrief(person);
      for (const model of chosen) {
        if (done.some((m) => m.person === person && m.model === model)) continue;
        const before = money.spent;
        say(`${person}, ${model}`);
        try {
          const ideas = await makeIdeas(asks[model], brief);
          const screens = [];
          for (const d of ideas.directions) screens.push(await makeScreen(asks[model], brief, d));
          const n = ideas.favourite - 1;
          const made = await makePage({ ask: asks[model], look, brief, direction: ideas.directions[n], screen: screens[n], onStep: (s) => say(`  ${s}`) });
          keep(dir, crypto.randomUUID().slice(0, 8), { person, model, title: ideas.directions[n].name, ok: made.ok, usd: money.spent - before, sentence: ideas.sentence }, made);
          say(`  ${made.ok ? "passed" : "still fails a check"}, $${(money.spent - before).toFixed(2)}`);
        } catch (e) {
          say(`  stopped: ${e.message} ($${(money.spent - before).toFixed(2)} spent)`);
          if (e.name === "OverBudget") return;
        }
      }
    }
  } finally {
    await close();
    await browser.close();
    const at = path.relative(process.cwd(), dir);
    say(`\nCost: $${money.spent.toFixed(2)}\nCarry on where it stopped: node scripts/builder-custom.mjs compare --cap N --run ${at}\nLook and vote: node scripts/builder-custom.mjs open --run ${at}`);
  }
}

async function open() {
  const dir = runDir();
  const made = readJson(path.join(dir, "made.json"));
  const votesFile = path.join(dir, "votes.json");
  const votes = fs.existsSync(votesFile) ? readJson(votesFile) : {};
  const pages = new Map(
    made.map((m) => {
      const b = readBrief(m.person);
      return [m.id, { html: fs.readFileSync(path.join(dir, `${m.id}.html`), "utf8"), title: b.name, content: b.content, links: b.links }];
    }),
  );
  const items = shuffled(made).map((m) => ({ id: m.id, name: pages.get(m.id).title, title: m.title }));
  const box = await startBox({
    pages,
    port: Number(opt.port),
    extra: async (req, url) => {
      if (url.pathname === "/") return reviewPage(items, votes);
      const [, id, view] = /^\/shot\/([\w-]+)-(desktop|phone)\.jpg$/.exec(url.pathname) ?? [];
      const shot = pages.has(id) && path.join(dir, `${id}-${view}.jpg`);
      if (shot && fs.existsSync(shot)) return { type: "image/jpeg", body: fs.readFileSync(shot) };
      const [, voted, answer] = /^\/vote\/([\w-]+)\/(yes|no)$/.exec(url.pathname) ?? [];
      // Only our own page may vote: a made page's origin is "null".
      if (req.method === "POST" && pages.has(voted) && req.headers.origin === url.origin) {
        votes[voted] = answer;
        write(votesFile, votes);
        return { type: "text/plain", body: "saved" };
      }
    },
  });
  say(`Open ${box.origin} in a browser on this computer. Stop with Ctrl+C.`);
}

function results() {
  const dir = runDir();
  const made = readJson(path.join(dir, "made.json"));
  const votes = fs.existsSync(path.join(dir, "votes.json")) ? readJson(path.join(dir, "votes.json")) : {};
  for (const m of made) say(`${m.person.padEnd(10)} ${m.model.padEnd(6)} ${m.ok ? "passed" : "failed"}  $${(m.usd ?? 0).toFixed(2)}  ${votes[m.id] ?? "no vote"}  ${m.title}`);
  say("");
  for (const model of new Set(made.map((m) => m.model))) {
    const own = made.filter((m) => m.model === model);
    say(`${model}: ${own.filter((m) => votes[m.id] === "yes").length} of ${own.length} you would show off, ${own.filter((m) => m.ok).length} passed the checks, $${(own.reduce((s, m) => s + (m.usd ?? 0), 0) / own.length).toFixed(2)} a page`);
  }
}

async function check() {
  if (!file) stop("Say which file, such as check page.html --person ines");
  const brief = readBrief(opt.person?.[0] ?? stop("Say who the page is about, such as --person ines"));
  const browser = await launch();
  const { look, close } = await openLook(browser);
  try {
    const done = await finish(fs.readFileSync(file, "utf8"), brief);
    const problems = [...done.problems, ...(await look(done.html, brief)).problems];
    sayProblems(problems);
    const bad = problems.filter((p) => p.level === "fail").length;
    say(bad ? `${bad} to fix.` : "Passed every check.");
    process.exitCode = bad ? 1 : 0;
  } finally {
    await close();
    await browser.close();
  }
}

const people = () => allPeople().forEach((p) => say(`${p.padEnd(10)} ${readBrief(p).facts.profile.headline}`));

const commands = { people, directions, page, compare, open, results, check };
if (!commands[command]) stop(`Say what to do: ${Object.keys(commands).join(", ")}. The top of scripts/builder-custom.mjs explains each.`);
try {
  await commands[command]();
} catch (e) {
  stop(e.message);
}
