#!/usr/bin/env node
// Makes one-of-a-kind portfolio pages on this machine, to find out whether
// they are good enough and what they really cost (lib/builder/custom/README.md).
// Nothing here is part of the site: no switch, no route, nothing published.
//
//   ... people                              who there is to try it with
//   ... make --person ines [--model opus]   a whole page, from the ideas to the last check
//   ... make --run DIR                      carry on where that run stopped
//   ... open --run DIR [--run DIR]          look at the pages in the safety box, and vote
//   ... results --run DIR [--run DIR]       who made what, the votes and the cost
//   ... film PART --run DIR                 film a page: first, world, a project's title, phone or all. Free.
//   ... check --run DIR                     film everything and run every check. Free.
//
// make spends money: it needs ANTHROPIC_API_KEY and stops at --cap dollars
// (default 20 for each command, and --total-cap 50 for all of them). Each
// step's answer is kept in the run's folder under builder-runs/, which git
// ignores, with a ledger of every request.
//
// On a Claude plan, without a key, Claude Code can do the same steps
// (.claude/workflows/portfolio-page.js). It uses these two, which cost nothing:
//
//   ... ask STEP --run DIR --person ines    what somebody doing that step is told
//   ... answer STEP --run DIR               whether the answer they left can be used
//
// BUILDER_CHROMIUM names a browser other than Playwright's own, BUILDER_RUNS a
// folder other than builder-runs, and BUILDER_COMMAND how to call this file,
// when it needs more than that.
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { startBox } from "../lib/builder/custom/box.mjs";
import { briefFor } from "../lib/builder/custom/brief.mjs";
import { failures } from "../lib/builder/custom/check.mjs";
import { STYLES } from "../lib/builder/custom/kinds.mjs";
import { fingerprint, ideasOf, makePage, openLook, promptFor, SCHEMAS, STEPS } from "../lib/builder/custom/make.mjs";
import { Budget, createModel, DEFAULT_MODEL, MODELS } from "../lib/builder/custom/model.mjs";
import { readPerson } from "../lib/builder/custom/people.mjs";
import { answerMisfits, mustFix, PROMPT_VERSION, SYSTEM, workPrompt } from "../lib/builder/custom/prompts.mjs";
import { reviewPage, shuffled } from "../lib/builder/custom/review.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const PEOPLE = path.join(ROOT, "lib/builder/custom/people");
const RUNS = path.resolve(process.env.BUILDER_RUNS ?? path.join(ROOT, "builder-runs"));
const COMMAND = process.env.BUILDER_COMMAND ?? "node scripts/builder-custom.mjs";

const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    person: { type: "string" },
    style: { type: "string" },
    model: { type: "string" },
    run: { type: "string", multiple: true },
    cap: { type: "string", default: "20" },
    "total-cap": { type: "string", default: "50" },
    port: { type: "string", default: "7690" },
  },
});
const [command, what] = positionals;

const stop = (message) => {
  throw new Error(message);
};
const say = (...a) => console.log(...a);
const readJson = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
const write = (f, data) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, typeof data === "string" || Buffer.isBuffer(data) ? data : `${JSON.stringify(data, null, 2)}\n`);
};
const allPeople = () => fs.readdirSync(PEOPLE).filter((f) => f.endsWith(".json")).map((f) => f.replace(/\.json$/, ""));

/** A person by name from people/, or a path to a file of the same shape. */
function readBrief(name, style) {
  const f = name.endsWith(".json") ? name : path.join(PEOPLE, `${name}.json`);
  if (!fs.existsSync(f)) stop(`No person "${name}". There are: ${allPeople().join(", ")}`);
  if (style && !Object.hasOwn(STYLES, style)) stop(`No look "${style}". There are: ${Object.keys(STYLES).join(", ")}`);
  const person = readPerson(f);
  const brief = briefFor(style ? { ...person, answers: { ...person.answers, style } } : person);
  if (brief.errors.length) stop(`${name}: ${brief.errors.join("; ")}`);
  return brief;
}

/**
 * A run's folder: run.json says who it is for and how it went, page.html is
 * the page as the model wrote it, built.html the finished file, and every
 * other step's answer is a file with its name. A new folder needs --person.
 */
function openRun(named = opt.run?.[0]) {
  const dir = path.resolve(named ?? path.join(RUNS, `${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}-${path.basename(opt.person ?? "", ".json")}`));
  const at = (step) => path.join(dir, step === "page" ? "page.html" : `${step}.json`);
  if (!fs.existsSync(at("run"))) {
    if (!opt.person) stop("Say who the page is for, such as --person ines");
    readBrief(opt.person, opt.style);
    write(at("run"), { person: opt.person.endsWith(".json") ? path.resolve(opt.person) : opt.person, ...(opt.style ? { style: opt.style } : {}), prompts: PROMPT_VERSION });
  }
  const about = readJson(at("run"));
  return {
    dir,
    about,
    brief: readBrief(about.person, about.style),
    note: (more) => write(at("run"), Object.assign(about, more)),
    get: (step) => (!fs.existsSync(at(step)) ? undefined : step === "page" ? fs.readFileSync(at(step), "utf8") : readJson(at(step))),
    set: (step, value) => write(at(step), value),
  };
}
const theRun = () => openRun(opt.run?.[0] ?? stop("Give the run's folder, such as --run builder-runs/2026-12-26-05-10-ines"));
const thePage = (run) => run.get("page") ?? stop(`There is no page.html in ${run.dir} yet`);

/** Opens a browser for `job(look)`. The switches draw WebGL without a graphics card. */
async function withLook(job) {
  const browser = await chromium.launch({ headless: true, args: ["--mute-audio", "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"], ...(process.env.BUILDER_CHROMIUM ? { executablePath: process.env.BUILDER_CHROMIUM } : {}) });
  const { look, close } = await openLook(browser);
  try {
    return await job(look);
  } finally {
    await close();
    await browser.close();
  }
}

/** Keeps what a look at the page showed, so the same version is never filmed twice. Returns the pictures' files. */
function keepLook(run, seen, part) {
  const files = seen.takes.map((t) => {
    const n = run.brief.titles.indexOf(t.name);
    const file = path.join(run.dir, "film", `${n < 0 ? t.name : `project-${n + 1}`}.jpg`);
    write(file, Buffer.from(t.data, "base64"));
    return { name: t.name, label: t.label, file };
  });
  const kept = path.join(run.dir, "film", "seen.json");
  const page = fingerprint(seen.source, run.brief);
  if (part === "all") {
    write(path.join(run.dir, "built.html"), seen.html);
    write(kept, { page, problems: seen.problems, takes: files.map((f) => ({ ...f, file: path.basename(f.file) })) });
    run.note({ ok: failures(seen.problems) === 0 });
  } else if (fs.existsSync(kept) && readJson(kept).page !== page) {
    // The folder now holds pictures of two versions, so neither is kept as a whole.
    fs.rmSync(kept);
  }
  return files;
}
/** Everything there is to see of the page as it is now, filmed only if it changed. */
async function seeAll(run) {
  const source = thePage(run);
  const file = path.join(run.dir, "film", "seen.json");
  const kept = fs.existsSync(file) ? readJson(file) : {};
  if (kept.page === fingerprint(source, run.brief)) return { source, problems: kept.problems, takes: kept.takes.map((t) => ({ ...t, data: fs.readFileSync(path.join(run.dir, "film", t.file)).toString("base64") })) };
  const seen = await withLook((look) => look(source, run.brief, "all"));
  keepLook(run, seen, "all");
  return seen;
}
const sayProblems = (problems) => {
  problems.forEach((p) => say(`  ${p.level}: ${p.what}`));
  const n = failures(problems);
  say(n ? `${n} to fix.` : "Nothing fails.");
};

async function make() {
  if (opt.model && !MODELS[opt.model]) stop(`No model "${opt.model}". There are: ${Object.keys(MODELS).join(", ")}`);
  const [cap, totalCap] = [Number(opt.cap), Number(opt["total-cap"])];
  if (!(cap > 0) || !(totalCap > 0)) stop("Give a spending limit in dollars, such as --cap 20");
  if (!process.env.ANTHROPIC_API_KEY) stop("ANTHROPIC_API_KEY is not set, so no page can be made");
  const run = openRun();
  const model = opt.model ?? run.about.model ?? DEFAULT_MODEL;
  // A page made by two models would tell nothing about either.
  if ((run.about.model ?? model) !== model) stop(`${run.about.model} started this run. Carry on without --model, or start a new one.`);
  run.note({ model });
  const money = new Budget({ cap, totalCap, ledger: path.join(RUNS, "ledger.jsonl") });
  const talk = createModel({ model, budget: money });
  const at = path.relative(process.cwd(), run.dir);
  const already = run.about.usd ?? 0;
  const count = () => run.note({ usd: already + money.spent });
  // Ctrl+C and a closed terminal skip `finally`, and the bill comes all the same.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
    process.once(signal, () => {
      money.abandon({ model, stage: "stopped" });
      count();
      process.exit(130);
    });
  try {
    const made = await withLook((look) => makePage({ model: talk, look, brief: run.brief, run, onStep: say }));
    // The version that won, which may not be the last one.
    run.set("page", made.source);
    keepLook(run, made, "all");
    sayProblems(made.problems);
    made.notes.forEach((n) => say(`  note: ${n}`));
    if (!made.ok) say("This person would get one of the four fixed designs.");
    say(`Look: ${COMMAND} open --run ${at}`);
  } finally {
    count();
    say(`Cost: $${money.spent.toFixed(2)}. If it stopped early, carry on with: ${COMMAND} make --run ${at}`);
  }
}

async function film() {
  const run = theRun();
  const parts = ["first", "world", ...run.brief.titles, "phone", "all"];
  if (!parts.includes(what)) stop(`Say what to film: ${parts.map((p) => JSON.stringify(p)).join(", ")}`);
  const seen = await withLook((look) => look(thePage(run), run.brief, what));
  for (const f of keepLook(run, seen, what)) say(`${f.label}:\n  ${f.file}`);
  sayProblems(seen.problems);
}

async function check() {
  const { problems } = await seeAll(theRun());
  sayProblems(problems);
  process.exitCode = failures(problems) ? 1 : 0;
}

/** Writes down what somebody who does one step is told, pictures beside it, and says how to hand the answer in. */
async function ask() {
  if (!STEPS.includes(what)) stop(`Say which step: ${STEPS.join(", ")}`);
  const run = openRun(opt.run?.[0] ?? stop("Give a folder for the run, such as --run builder-runs/ines"));
  const kind = what.split("-")[0];
  const asks = path.join(run.dir, "asks");
  const seen = ["critique", "fix"].includes(kind) ? await seeAll(run) : undefined;
  let n = 0;
  const told = (step) => promptFor(step, { brief: run.brief, have: run.get, seen });
  const job = kind === "build" ? [...told("build"), workPrompt(looking(run))] : told(what);
  const lines = [{ type: "text", text: SYSTEM }, ...job].map((b) => {
    if (b.type === "text") return b.text;
    const file = path.join(asks, `${what}-${++n}.${b.source.media_type === "image/png" ? "png" : b.source.media_type === "image/webp" ? "webp" : "jpg"}`);
    write(file, Buffer.from(b.source.data, "base64"));
    return `[Open this picture with your Read tool: ${file}]`;
  });
  const page = path.join(run.dir, "page.html");
  if (kind === "build") lines.push(`Write the page to ${page}. Leave every other file as it is.`);
  else if (kind === "fix") lines.push(`The page is ${page}. Leave every other file as it is. ${looking(run)}\nStop when \`${COMMAND} check --run ${run.dir}\` says nothing fails on the exact final version.`);
  else lines.push(`Write your answer to ${path.join(run.dir, `${what}.json`)}, as JSON in exactly this shape:\n${JSON.stringify(SCHEMAS[kind])}\nThen run \`${COMMAND} answer ${what} --run ${run.dir}\` and correct the file until it says the answer can be used. Open no other file of this run.`);
  const file = path.join(asks, `${what}.md`);
  write(file, `${lines.join("\n\n")}\n`);
  say(`Your whole job is in ${file}. Read all of it with your Read tool, and open every picture it names.`);
}
const looking = (run) => `\`${COMMAND} film PART --run ${run.dir}\` uses the page as a visitor would and says where it saved the pictures: open each with your Read tool. PART is first, world, a project's exact title in quotes, phone, or all, which also runs every automatic check and shows the whole page from top to bottom. One part takes about ten seconds and all about a minute, and somebody else may be filming, so give the command ten minutes. \`${COMMAND} check --run ${run.dir}\` does the same as all and prints only the problems.`;

function answer() {
  const run = theRun();
  const kind = what?.split("-")[0];
  if (!SCHEMAS[kind]) stop("Only the ideas, the pick and the critiques have an answer to check");
  let given;
  try {
    given = run.get(what);
  } catch (e) {
    stop(`${what}.json is not JSON: ${e.message}`);
  }
  if (!given) stop(`There is no ${what}.json in ${run.dir}`);
  const wrong = answerMisfits(kind, given, run.brief, kind === "pick" ? ideasOf(run.get) : []);
  if (wrong.length) stop(`Not yet:\n${wrong.map((w) => `- ${w}`).join("\n")}`);
  // A check that fails sends the page back too, whatever the critic thinks.
  const film = path.join(run.dir, "film", "seen.json");
  const back = kind === "critique" && (mustFix(given) || (fs.existsSync(film) && failures(readJson(film).problems) > 0));
  say(`The answer can be used.${kind === "critique" ? (back ? " It sends the page back." : " It lets the page go out.") : ""}`);
}

async function open() {
  const runs = (opt.run ?? stop("Give one or more folders, such as --run builder-runs/ines")).map((dir) => openRun(dir)).filter((r) => fs.existsSync(path.join(r.dir, "built.html")));
  const pages = new Map(runs.map((r, i) => [`p${i + 1}`, { run: r, html: fs.readFileSync(path.join(r.dir, "built.html"), "utf8"), title: r.brief.name, content: r.brief.content, links: r.brief.links }]));
  const items = shuffled([...pages]).map(([id, p]) => ({ id, name: p.title, title: p.run.get("pick")?.concept.name ?? "" }));
  const box = await startBox({
    pages,
    port: Number(opt.port),
    extra: async (req, url) => {
      if (url.pathname === "/") return reviewPage(items, Object.fromEntries([...pages].map(([id, p]) => [id, p.run.about.vote])));
      const [, id, name] = /^\/film\/(\w+)-(world|phone)\.jpg$/.exec(url.pathname) ?? [];
      const shot = pages.has(id) && path.join(pages.get(id).run.dir, "film", `${name}.jpg`);
      if (shot && fs.existsSync(shot)) return { type: "image/jpeg", body: fs.readFileSync(shot) };
      const [, voted, vote] = /^\/vote\/(\w+)\/(yes|no)$/.exec(url.pathname) ?? [];
      // Only our own page may vote: a made page's origin is "null".
      if (req.method === "POST" && pages.has(voted) && req.headers.origin === url.origin) {
        pages.get(voted).run.note({ vote });
        return { type: "text/plain", body: "saved" };
      }
    },
  });
  say(`Open ${box.origin} in a browser on this computer. Stop with Ctrl+C.`);
}

function results() {
  for (const { dir, brief, about, get } of (opt.run ?? stop("Give one or more folders, such as --run builder-runs/ines")).map((d) => openRun(d))) {
    say([brief.name.padEnd(18), (about.model ?? "plan").padEnd(6), about.ok ? "passed" : "failed", about.usd ? `$${about.usd.toFixed(2)}` : "     ", (about.vote ?? "no vote").padEnd(8), get("pick")?.concept.name ?? "", path.basename(dir)].join("  "));
  }
}

const people = () => allPeople().forEach((p) => say(`${p.padEnd(10)} ${readBrief(p).facts.profile.headline}`));

const commands = { people, make, open, results, film, check, ask, answer };
try {
  if (!commands[command]) stop(`Say what to do: ${Object.keys(commands).join(", ")}. The top of scripts/builder-custom.mjs explains each.`);
  await commands[command]();
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
