// The page maker's trial tool (lib/builder/custom): what each step is told and
// must answer, the spending limits, the fonts and the checks as plain code,
// then the whole run with a stand-in model. The safety box is in
// builder-custom-box.test.mjs, the camera in builder-custom-look.test.mjs.
// No request leaves this machine and nothing is spent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { briefFor } from "../lib/builder/custom/brief.mjs";
import { checkSource, checkWords } from "../lib/builder/custom/check.mjs";
import { dragWays } from "../lib/builder/custom/film.mjs";
import { changePage, fingerprint, finish, ideasOf, makePage, promptFor, STEPS, TOOLS } from "../lib/builder/custom/make.mjs";
import { Budget, costOf, createModel, MODELS, mostItCanCost } from "../lib/builder/custom/model.mjs";
import { embedFonts, fillContacts, latinFaces, readFonts, takeHtml } from "../lib/builder/custom/page.mjs";
import { readPerson } from "../lib/builder/custom/people.mjs";
import { seeable } from "../lib/builder/custom/pictures.mjs";
import { answerMisfits, PER_DESIGNER } from "../lib/builder/custom/prompts.mjs";
import { JUDGED } from "../lib/builder/custom/taste.mjs";

const PEOPLE = new URL("../lib/builder/custom/people/", import.meta.url);
const person = (name) => readPerson(fileURLToPath(new URL(`${name}.json`, PEOPLE)));
const brief = briefFor(person("wren"));
const whats = (problems, level = "fail") => problems.filter((p) => p.level === level).map((p) => p.what).join("\n");

const doc = (body, head = "") => `<!doctype html><html lang="en"><head><title>Wren</title><meta name="viewport" content="width=device-width">${head}</head><body>${body}</body></html>`;
const GOOD = doc(`<h1>Wren Okafor</h1><h2>Handover</h2><h2>Pill Song</h2><a href="mailto:{{email}}">{{email}}</a>`);

/** An answer to every step, complete enough to be used. */
const conceptFor = (b, name = "The bell") => ({
  ...Object.fromEntries(["name", "change", "control", "world", "first", "play", "rest", "type", "phone", "risk"].map((k) => [k, `${k} of ${name}`])),
  name,
  projects: b.titles.map((title) => ({ title, does: "rings it", sees: "it answers", look: "brass" })),
  palette: ["#112233", "#445566", "#778899"],
});
const ANSWERS = (b) => {
  const concepts = { concepts: Array.from({ length: PER_DESIGNER }, (_, i) => conceptFor(b, `Idea ${i + 1}`)) };
  const scores = Array.from({ length: 3 * PER_DESIGNER }, (_, i) => ({ idea: i + 1, job: 4, touch: 4, depth: 4, wishes: 4, hire: 4, draw: 4, fresh: 4, against: "It is loud." }));
  const critique = (...weights) => ({ understood: "A nurse who builds.", scores: { alive: 4, hand: 4, projects: 4, finish: 4, clear: 4, hire: 4 }, fixes: weights.map((weight) => ({ weight, where: "the first screen", wrong: "It is flat.", instead: "Light it." })) });
  return { "concepts-change": concepts, "concepts-place": concepts, "concepts-work": concepts, pick: { scores, pick: 2, because: "It rings.", concept: conceptFor(b) }, "critique-1": critique(), "critique-2": critique(), sentBack: critique("must", "worth") };
};
const SEEN = { takes: [{ name: "first", label: "The first screen", data: "" }], problems: [{ level: "fail", what: "something is wrong" }] };
/** What each step is told, as text. */
const told = (step, b) => promptFor(step, { brief: b, have: (s) => ANSWERS(b)[s], seen: SEEN });
const textOf = (content) => content.filter((c) => c.type === "text").map((c) => c.text).join("\n");

test("every invented person makes a complete brief", () => {
  for (const f of fs.readdirSync(PEOPLE).filter((x) => x.endsWith(".json"))) {
    const b = briefFor(person(f.replace(".json", "")));
    assert.deepEqual(b.errors, [], f);
    assert.ok(b.titles.length >= 2 && b.links.length, f);
  }
});

test("the four needed answers are needed, and the rest are not", () => {
  const p = person("wren");
  assert.equal(briefFor({ ...p, answers: {} }).errors.length, 4);
  const { field, knownFor, proudest, outsideWork } = p.answers;
  assert.deepEqual(briefFor({ ...p, answers: { field, knownFor, proudest, outsideWork } }).errors, []);
});

test("no step is told a contact value or a hidden field", () => {
  const p = person("wren");
  p.content.projects.push({ id: "secret", title: "Hidden Project", summary: "x", visible: false });
  p.content.contact.push({ kind: "phone", value: "+353 21 555 0100", visible: false });
  const b = briefFor(p);
  const sent = JSON.stringify(STEPS.map((step) => told(step, b)));
  assert.ok(sent.includes("{{email}}"));
  for (const secret of ["wren@example.org", 'github.com/wren-example\\"', "Hidden Project", "555 0100"]) assert.ok(!sent.includes(secret), secret);
});

test("everybody with an opinion hears what the owner said yes and no to, and the builder sees it", () => {
  for (const step of ["concepts-change", "concepts-place", "concepts-work", "pick", "critique-1", "critique-2"]) {
    const said = textOf(told(step, brief));
    for (const j of JUDGED) assert.ok(said.includes(j.because), `${step}: ${j.because}`);
  }
  assert.ok(JUDGED.some((j) => j.yes) && JUDGED.some((j) => !j.yes));
  const level = told("build", brief).filter((c) => c.type === "image").at(-1).source.data;
  assert.equal(Buffer.from(level, "base64").subarray(0, 2).toString("hex"), "ffd8");
});

test("three designers start in different places, and no step starts before the one it needs", () => {
  const starts = ["change", "place", "work"].map((s) => textOf(told(`concepts-${s}`, brief)));
  assert.equal(new Set(starts).size, 3);
  assert.throws(() => promptFor("pick", { brief, have: () => undefined }), /pick needs the ideas first/);
  // Two designers are enough to choose from.
  const two = textOf(promptFor("pick", { brief, have: (s) => (s === "concepts-place" ? undefined : ANSWERS(brief)[s]) }));
  assert.equal(two.match(/<idea number=/g).length, 2 * PER_DESIGNER);
  assert.throws(() => promptFor("build", { brief, have: () => undefined }), /build needs the answer of pick first/);
});

test("somebody who likes stillness gets a page that waits for them", () => {
  const p = person("wren");
  const still = briefFor({ ...p, answers: { ...p.answers, taste: ["quiet", "still"] } });
  const lively = briefFor({ ...p, answers: { ...p.answers, taste: ["quiet"] } });
  assert.match(textOf(told("build", still)), /Nothing moves until the visitor does/);
  assert.doesNotMatch(textOf(told("build", lively)), /Nothing moves until the visitor does/);
});

test("the field limits how wild a page may be", () => {
  const wild = (field) => briefFor({ ...person("wren"), answers: { ...person("wren").answers, field, wild: "crazy" } }).answers.wild;
  assert.equal(wild("tech"), "bold");
  assert.equal(wild("art"), "crazy");
});

test("pictures: the model sees each beside its token, and only code puts the file in", async () => {
  const b = briefFor(person("dana"));
  assert.deepEqual(b.pictures.map((p) => [p.token, p.id]), [["{{picture_1}}", "loadline"], ["{{picture_2}}", "fieldnote"], ["{{picture_3}}", "tidydates"]]);
  // The builder also sees the pages the owner said yes to.
  for (const [step, more] of [["concepts-work", 0], ["pick", 0], ["build", 1]]) {
    const content = told(step, b);
    assert.equal(content.filter((c) => c.type === "image").length, 3 + more, step);
    assert.ok(!content.some((c) => c.type === "text" && /base64|There is no picture/.test(c.text)), step);
  }
  assert.match(textOf(told("concepts-work", brief)), /There is no picture of Handover, Pill Song\. Never draw a pretend screenshot/);
  const page = doc(`<h1>Dana Whitlock</h1><img src="{{picture_1}}"><img src="{{picture_2}}"><img src="{{picture_2}}">`);
  const { html, source, problems } = await finish(page, b);
  assert.equal(source, page);
  assert.ok(html.includes(`<img src="data:image/jpeg;base64,`));
  assert.match(whats(problems), /picture_2\}\} is written 2 times[\s\S]*picture of Tidy Dates is not on the page/);
  assert.doesNotMatch(whats(problems), /Loadline|KB/);
});

test("a picture the builder cannot use is an error, not a silent gap", () => {
  const p = person("dana");
  p.content.projects[0].screenshot = "data:image/png;base64,aGVsbG8=";
  assert.match(briefFor(p).errors.join(), /project picture is not a PNG/);
});

test("an answer is used only when nothing is missing from it", () => {
  const good = ANSWERS(brief);
  const ideas = ideasOf((s) => good[s]);
  assert.equal(ideas.length, 3 * PER_DESIGNER);
  const wrong = (step, change) => {
    const answer = structuredClone(good[step]);
    change(answer);
    return answerMisfits(step.split("-")[0], answer, brief, ideas).join("; ");
  };
  for (const step of ["concepts-work", "pick", "critique-1"]) assert.equal(wrong(step, () => {}), "", step);
  assert.match(wrong("concepts-work", (a) => a.concepts.pop()), /exactly 3 ideas/);
  assert.match(wrong("concepts-work", (a) => delete a.concepts[1].control), /concepts\[2\] has no "control"/);
  assert.match(wrong("concepts-work", (a) => a.concepts[0].projects.pop()), /idea 1 leaves out the project Pill Song/);
  assert.match(wrong("concepts-work", (a) => (a.concepts[0].palette = ["red", "#112233", "#445566"])), /palette of hex colours/);
  assert.match(wrong("pick", (a) => (a.pick = 10)), /no idea number 10/);
  assert.match(wrong("pick", (a) => a.scores.pop()), /9 ideas need 9 scores/);
  assert.match(wrong("critique-1", (a) => (a.fixes = [{ weight: "maybe", where: "x", wrong: "x", instead: "x" }])), /one of must, worth/);
  assert.match(answerMisfits("critique", null, brief).join(), /should be an object/);
});

test("the page is changed exactly where the model says, or not at all", () => {
  const page = "<h1>One</h1><p>two</p><p>three</p>";
  assert.equal(changePage(page, [{ from: "One", put: "1" }, { from: "<p>two", to: "three", put: "<p>2 and 3" }]), "<h1>1</h1><p>2 and 3</p>");
  assert.equal(changePage(page, [{ from: "<p>two</p>" }]), "<h1>One</h1><p>three</p>");
  assert.throws(() => changePage(page, [{ from: "four" }]), /Nothing was changed: "four" is not in the page/);
  assert.throws(() => changePage(page, [{ from: "<p>", put: "x" }]), /more than once/);
  assert.throws(() => changePage(page, [{ from: "three", to: "One" }]), /does not come after/);
  assert.throws(() => changePage(page, [{ from: "" }]), /not in the page/);
});

test("the camera knows the ways a hand could drag a control, likeliest first", () => {
  const screen = { width: 1000, height: 800 };
  const ways = (box, how) => dragWays(box, { screen, ...how }).map((way) => [0, 0.5, 1].map((t) => way(t).map(Math.round)));
  const dial = { x: 400, y: 300, width: 200, height: 200 };
  assert.deepEqual(ways(dial, { up: true })[0], [[428, 400], [500, 328], [572, 400]]);
  assert.deepEqual(ways(dial, { up: false })[0], [[572, 400], [500, 328], [428, 400]]);
  assert.deepEqual(ways({ x: 100, y: 500, width: 400, height: 40 }, { up: true })[0], [[148, 520], [300, 520], [452, 520]]);
  assert.deepEqual(ways({ x: 100, y: 100, width: 40, height: 400 }, { up: true, upright: true })[0], [[120, 452], [120, 300], [120, 148]]);
  // A small handle does not show where it goes: every direction, to the edge of the screen.
  const handle = { x: 480, y: 380, width: 40, height: 40 };
  assert.deepEqual(ways(handle, { up: true }).map((w) => w[2]), [[996, 400], [4, 400], [500, 4], [500, 796]]);
  assert.deepEqual(ways(handle, { up: false }).map((w) => w[2])[0], [4, 400]);
  assert.deepEqual(ways(handle, { up: true, upright: true }).map((w) => w[2])[0], [500, 4]);
});

test("a page is taken out of an answer, and contacts are filled in escaped", () => {
  assert.equal(takeHtml("Here it is:\n```html\n<!DOCTYPE html><html></html>\n```"), "<!DOCTYPE html><html></html>");
  assert.equal(takeHtml("LOOKS RIGHT"), null);
  assert.equal(fillContacts("<a>{{other}}</a>", [{ token: "{{other}}", value: `"><script>` }]), "<a>&quot;&gt;&lt;script&gt;</a>");
});

test("fonts: names are read strictly, and one variable file becomes one face", async () => {
  const head = `<meta name="fonts" content="Fraunces:400,800; Bad&family=x:400; Figtree">`;
  assert.deepEqual(readFonts(head), [{ family: "Fraunces", styles: ["400", "800"] }, { family: "Figtree", styles: ["400"] }]);
  const face = (w) => `/* latin */ @font-face { font-style: normal; font-weight: ${w}; src: url(https://fonts.gstatic.com/s/a.woff2) format('woff2'); }`;
  const css = `/* greek */ @font-face { src: url(https://fonts.gstatic.com/s/g.woff2) } ${face(400)} ${face(800)}`;
  assert.deepEqual(latinFaces(css), [{ url: "https://fonts.gstatic.com/s/a.woff2", style: "normal", from: 400, to: 800 }]);
  const get = async (url) => new Response(url.includes("Figtree") ? "" : url.includes("googleapis") ? css : "font", { status: url.includes("Figtree") ? 400 : 200 });
  const { html, problems } = await embedFonts(doc("", head), { fetch: get });
  assert.equal(html.match(/@font-face/g).length, 1);
  assert.match(html, /font-weight:400 800;.*data:font\/woff2;base64,Zm9udA==/);
  assert.match(problems.join(), /"Figtree" is not on Google Fonts/);
});

test("the source check passes a clean page and names what is wrong with others", () => {
  const check = (html) => whats(checkSource(fillContacts(html, brief.contacts), brief));
  assert.equal(check(GOOD), "");
  assert.match(check(doc(`<a href="https://evil.example/x">x</a>`)), /not in the facts: https:\/\/evil\.example\/x/);
  assert.match(check(doc("{{phone}}")), /nobody can fill: \{\{phone\}\}/);
  assert.match(check(doc(`<form><input type="password"></form>`)), /form[\s\S]*personal details/);
  assert.match(check(doc(`<script>fetch("/x")</script>`)), /connects to another address/);
  assert.match(check(doc(`<script>document.createElement("iframe")</script>`)), /frame made by script/);
  assert.match(check(doc(`<script>a.innerHTML = '<iframe src=x>'</script>`)), /an iframe/);
  assert.equal(check(doc(`<script>const sea = (y, base) => { for (let i = 0; i<form.length; i++) if (y<base) return 1 }</script>`)), "", "less than is no tag");
  assert.match(check(doc("", `<style>a{animation:spin 1s infinite}</style>`)), /prefers-reduced-motion/);
  assert.match(check("<!doctype html><html><body></body></html>"), /no lang[\s\S]*no title[\s\S]*no viewport/);
});

test("the word check finds missing projects and invented numbers and names", () => {
  const h1 = "Wren Okafor";
  const ok = "Wren Okafor Handover Pill Song Staff Nurse 2015 to 2024";
  assert.equal(whats(checkWords({ text: ok, h1 }, brief)), "");
  assert.match(whats(checkWords({ text: "Wren Okafor Handover", h1 }, brief)), /not on the page: Pill Song/);
  assert.match(whats(checkWords({ text: ok, h1: "Hello" }, brief)), /not in an h1/);
  assert.equal(whats(checkWords({ text: ok, h1: "WrenOkafor" }, brief)), "", "a name on two lines has no space between them");
  assert.match(whats(checkWords({ text: `${ok} used by 12,000 wards`, h1 }, brief)), /not in the facts: 12000/);
  assert.match(whats(checkWords({ text: ok, marked: "88", h1 }, brief), "look"), /marked as decoration: 88/);
  assert.match(whats(checkWords({ text: `${ok}. I worked with Google Health on it`, h1 }, brief), "look"), /Google Health/);
});

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "custom-")), "ledger.jsonl");
const QUESTION = { stage: "pick", system: "s", content: [{ type: "text", text: "hello" }], effort: "high", maxTokens: 1000 };
/** A client that gives these answers in turn; an Error is thrown. It keeps a copy of each request as it was sent. */
const fakeClient = (...answers) => {
  const requests = [];
  return {
    requests,
    messages: {
      stream: (request) => ({
        finalMessage: async () => {
          requests.push(structuredClone(request));
          const a = answers.shift();
          if (a instanceof Error) throw a;
          return { stop_reason: "end_turn", usage: { input_tokens: 1000, output_tokens: 500 }, content: [{ type: "text", text: "hi" }], ...a };
        },
      }),
    },
  };
};
const httpError = (status) => Object.assign(new Error("no"), status ? { status } : {});
const roomy = () => new Budget({ cap: 5, totalCap: 50 });
const asking = (client, budget = roomy(), waits = [0, 0]) => createModel({ model: "opus", budget, client, waits }).ask;

test("spending: the real cost is kept, and a later command counts what came before", async () => {
  const ledger = tmp();
  const budget = new Budget({ cap: 1, totalCap: 50, ledger });
  assert.equal(await asking(fakeClient({}), budget)(QUESTION), "hi");
  const cost = costOf(MODELS.opus, { input_tokens: 1000, output_tokens: 500 });
  assert.equal(budget.spent, cost);
  assert.ok(cost <= mostItCanCost(MODELS.opus, QUESTION));
  assert.ok(Math.abs(budget.held) < 1e-9);
  assert.equal(new Budget({ cap: 1, totalCap: 50, ledger }).paid(), cost);
  // A million of each: read again from the cache, kept in it, new, written.
  assert.equal(costOf(MODELS.opus, { cache_read_input_tokens: 1e6 }), 0.2);
  assert.equal(costOf(MODELS.opus, { cache_creation_input_tokens: 1e6 }), 5);
  assert.equal(costOf(MODELS.opus, { input_tokens: 1e6, output_tokens: 1e6 }), 24);
});

test("spending: a request that could pass a cap is never sent", async () => {
  for (const caps of [{ cap: 0.001, totalCap: 50 }, { cap: 5, totalCap: 0.001 }]) {
    const client = fakeClient({});
    await assert.rejects(asking(client, new Budget(caps))(QUESTION), { name: "OverBudget" });
    assert.equal(client.requests.length, 0);
  }
  assert.throws(() => new Budget({ cap: NaN, totalCap: 50 }));
});

test("spending: parallel requests cannot share the same money", async () => {
  const most = mostItCanCost(MODELS.opus, QUESTION);
  const ask = asking(fakeClient({}, {}), new Budget({ cap: most * 1.5, totalCap: 50 }));
  const results = await Promise.allSettled([ask(QUESTION), ask(QUESTION)]);
  assert.deepEqual(results.map((r) => r.status), ["fulfilled", "rejected"]);
});

test("spending: two commands at once cannot pass the total together", () => {
  const ledger = tmp();
  const [one, other] = [1, 2].map(() => new Budget({ cap: 10, totalCap: 3, ledger }));
  one.hold(2, "one");
  one.settle(2, { usd: 2 });
  assert.throws(() => other.hold(2, "other"), /past its \$3 cap \(\$2\.00 spent so far\)/);
  other.hold(1, "other");
  other.settle(1, { usd: 1 });
  assert.throws(() => one.hold(0.5, "one"), { name: "OverBudget" });
});

test("spending: what was on its way when somebody stopped the run counts at its most", () => {
  const ledger = tmp();
  const budget = new Budget({ cap: 10, totalCap: 50, ledger });
  budget.abandon({ model: "opus", stage: "stopped" });
  assert.ok(!fs.existsSync(ledger));
  budget.hold(1, "pick");
  budget.hold(2, "build");
  budget.abandon({ model: "opus", stage: "stopped" });
  assert.deepEqual([budget.spent, budget.held, budget.paid()], [3, 0, 3]);
});

test("spending: too busy is free and asked again, a lost answer counts in full", async () => {
  const budget = roomy();
  const busy = fakeClient(httpError(529), httpError(429), {});
  assert.equal(await asking(busy, budget)(QUESTION), "hi");
  assert.equal(busy.requests.length, 3);
  const before = budget.spent;
  await assert.rejects(asking(fakeClient(httpError()), budget)(QUESTION), /no answer/);
  assert.equal(budget.spent, before + mostItCanCost(MODELS.opus, QUESTION));
  await assert.rejects(asking(fakeClient(httpError(401)), budget)(QUESTION), /401/);
  assert.equal(budget.spent, before + mostItCanCost(MODELS.opus, QUESTION));
});

test("a cut or refused answer is an error, and no key means no start", async () => {
  for (const stop_reason of ["max_tokens", "refusal"]) await assert.rejects(asking(fakeClient({ stop_reason }))(QUESTION), new RegExp(stop_reason));
  const schema = { type: "object" };
  await assert.rejects(asking(fakeClient({}))({ ...QUESTION, schema }), /not the JSON asked for/);
  // The one stop where asking again can help, and only once.
  const again = fakeClient({ stop_reason: "schema_enforcement_failed", content: [] }, { content: [{ type: "text", text: "{}" }] });
  assert.deepEqual(await asking(again)({ ...QUESTION, schema }), {});
  assert.equal(again.requests.length, 2);
  assert.throws(() => createModel({ model: "opus", budget: roomy(), env: {} }), /ANTHROPIC_API_KEY is not set/);
  assert.throws(() => createModel({ model: "gpt", budget: roomy(), client: {} }), /no model called/);
});

const use = (name, input, id = "t1") => ({ stop_reason: "tool_use", content: [{ type: "thinking", thinking: "", signature: "s" }, { type: "tool_use", id, name, input }] });
const talking = (client, run) => createModel({ model: "opus", budget: roomy(), client, waits: [0] }).converse({ system: "s", tools: TOOLS, run, effort: "medium", maxTokens: 1000 });
const say = (t) => [{ type: "text", text: t }];

test("a conversation only grows: what was said before goes back unchanged", async () => {
  const client = fakeClient(use("film_page", { part: "first" }), { content: [{ type: "text", text: "done" }] }, {});
  const talk = talking(client, async (name, input) => say(`${name} ${input.part}`));
  assert.equal(await talk("build", say("build it")), "done");
  await talk("fix-1", say("fix it"), { maxTokens: 9000 });
  assert.deepEqual(client.requests.map((r) => r.max_tokens), [1000, 1000, 9000]);
  const [a, b, c] = client.requests.map((r) => r.messages);
  assert.deepEqual([a.length, b.length, c.length], [1, 3, 5]);
  assert.deepEqual(b.slice(0, 1), a);
  assert.deepEqual(c.slice(0, 3), b);
  assert.equal(b[1].content[0].type, "thinking");
  assert.deepEqual(b[2].content, [{ type: "tool_result", tool_use_id: "t1", content: say("film_page first"), is_error: false }]);
  // The provider checks each tool call before it sends it, so a stray quote in some HTML ends nothing.
  for (const r of client.requests) assert.deepEqual([r.cache_control, r.tools], [{ type: "ephemeral" }, TOOLS]);
});

test("a tool that is misused or fails is never run blindly, and the model hears why", async () => {
  const ran = [];
  const client = fakeClient(use("change_page", { changes: [{ put: "x" }] }), use("open_door", {}), use("film_page", { part: "attic" }), {});
  await talking(client, async (name, input) => {
    ran.push(name);
    throw new Error(`no part called ${input.part}`);
  })("build", say("go"));
  assert.deepEqual(ran, ["film_page"]);
  const heard = client.requests.slice(1).map((r) => r.messages.at(-1).content[0]);
  assert.ok(heard.every((h) => h.is_error));
  assert.deepEqual(heard.map((h) => h.content[0].text), ['the input.changes[1] has no "from"', "there is no tool called open_door", "no part called attic"]);
});

test("a builder who never stops is stopped", async () => {
  const client = fakeClient(...Array.from({ length: 9 }, () => use("film_page", { part: "first" })));
  await assert.rejects(talking(client, async () => say("ok"))("build", say("go"), { turns: 3 }), /still working after 4 turns/);
  assert.match(client.requests[3].messages.at(-1).content.at(-1).text, /last look there is time for/);
});

// The whole run. `look` is a stand-in that fails a page holding the word BROKEN,
// and the builder follows a script: { html } answers with a page, { change }
// uses change_page, { film } uses film_page, an Error is thrown.
const run = async ({ script = [{ html: GOOD }], critics = {}, kept = {} } = {}) => {
  const looked = [];
  const look = async (source, _, part) => {
    looked.push(part);
    return { source, html: source.replace("{{email}}", "filled"), problems: source.includes("BROKEN") ? [{ level: "fail", what: "broken" }] : [], takes: [{ name: "first", label: "The first screen", data: "" }] };
  };
  const saved = { ...kept };
  const steps = [];
  const heard = [];
  const answers = { ...ANSWERS(brief), ...critics };
  const model = {
    ask: async ({ stage }) => {
      steps.push(stage);
      if (answers[stage] instanceof Error) throw answers[stage];
      return answers[stage];
    },
    converse: ({ run: use }) => async (stage, content) => {
      steps.push(stage);
      heard.push(textOf(content));
      for (;;) {
        const next = script.shift();
        if (next instanceof Error) throw next;
        if (next?.html) return next.html;
        if (next?.change) await use("change_page", { changes: next.change });
        else if (next?.film) heard.push(textOf(await use("film_page", { part: next.film })));
        else return "ready";
      }
    },
  };
  const made = await makePage({ model, look, brief, run: { get: (k) => saved[k], set: (k, v) => (saved[k] = v) } });
  return { made, steps, looked, saved, heard };
};
const BREAK = { change: [{ from: "<h1>", put: "BROKEN<h1>" }] };
const MEND = { change: [{ from: "BROKEN", put: "" }] };
const back = () => ANSWERS(brief).sentBack;
const IDEAS = ["concepts-change", "concepts-place", "concepts-work", "pick"];

test("a page at the level goes out after one critic", async () => {
  const { made, steps, looked } = await run();
  assert.deepEqual(steps, [...IDEAS, "build", "build", "critique-1"]);
  assert.ok(made.ok && made.html.includes("filled"));
  // No version is looked at twice.
  assert.deepEqual(looked, ["all"]);
});

test("the builder looks at the page and changes it, and hears what the checks found", async () => {
  const { made, heard } = await run({ script: [{ html: GOOD }, BREAK, { film: "all" }, MEND, {}] });
  assert.match(heard.join("\n"), /- fail: broken/);
  assert.ok(made.ok && !made.source.includes("BROKEN"));
});

test("a critic can send the page back twice, and no more", async () => {
  const twice = await run({ critics: { "critique-1": back(), "critique-2": back() } });
  assert.deepEqual(twice.steps.slice(6), ["critique-1", "fix-1", "critique-2", "fix-2"]);
  assert.match(twice.heard.join("\n"), /1\. \(must\) the first screen: It is flat\. Instead: Light it\./);
  // A check that fails sends it back too, whatever the critic thinks.
  const broken = await run({ script: [{ html: GOOD }, BREAK, {}, MEND, {}] });
  assert.deepEqual(broken.steps.slice(6), ["critique-1", "fix-1", "critique-2"]);
  assert.ok(broken.made.ok);
});

test("changes that break the page lose to the version before them", async () => {
  const { made } = await run({ script: [{ html: GOOD }, {}, BREAK, {}, {}], critics: { "critique-1": back(), "critique-2": back() } });
  assert.ok(made.ok && !made.source.includes("BROKEN"));
  assert.match(made.notes.join(), /an earlier version was kept/);
  const stuck = await run({ script: [{ html: GOOD }, BREAK, {}] });
  assert.equal(stuck.made.ok, false);
});

test("a run that stops keeps the page already paid for, and carries on from there", async () => {
  const { made, saved } = await run({ critics: { "critique-1": new Error("over budget") } });
  assert.ok(made.ok);
  assert.match(made.notes[0], /over budget/);
  const rest = await run({ kept: saved, script: [] });
  assert.deepEqual([rest.steps, rest.heard, rest.looked], [["critique-1"], [], ["all"]]);
  assert.ok(rest.made.ok);
});

test("each round of fixes hears the whole job, the page as it is now and what is wrong", async () => {
  const { heard } = await run({ script: [{ html: GOOD }, {}, { change: [{ from: "<h1>", put: "<h1 class=later>" }] }, {}, {}], critics: { "critique-1": back(), "critique-2": back() } });
  const [first, second] = heard.slice(-2);
  for (const told of [first, second]) assert.match(told, /The concept to build:[\s\S]*That was the job when this page was built[\s\S]*Light it\.[\s\S]*The page as it is now:/);
  assert.ok(!first.includes("class=later") && second.includes("class=later"));
});

test("a run that carries on and breaks the page keeps the one from before it stopped", async () => {
  const { made } = await run({ kept: { ...ANSWERS(brief), page: GOOD }, script: [BREAK, new Error("over budget")] });
  assert.ok(made.ok && !made.source.includes("BROKEN"));
  assert.deepEqual(made.notes, ["stopped early: over budget", "the last changes broke a check, so an earlier version was kept"]);
});

test("one designer who fails stops the run, and the answers of the others are kept", async () => {
  const saved = {};
  const model = {
    ask: async ({ stage }) => {
      if (stage === "concepts-change") throw new Error("refused");
      await new Promise((done) => setTimeout(done, 20));
      return ANSWERS(brief)[stage];
    },
    converse: () => assert.fail("nothing to build yet"),
  };
  await assert.rejects(makePage({ model, brief, run: { get: (k) => saved[k], set: (k, v) => (saved[k] = v) } }), /refused/);
  assert.deepEqual(Object.keys(saved), ["concepts-place", "concepts-work"]);
});

test("without an idea or a page there is nothing to show", async () => {
  await assert.rejects(run({ critics: { pick: { pick: 1 } } }), /pick: the answer has no "scores"/);
  await assert.rejects(run({ script: [{ html: "Sorry, no." }] }), /no HTML document/);
});

// The commands Claude Code's workflow uses (.claude/workflows/portfolio-page.js).
const SCRIPT = fileURLToPath(new URL("../scripts/builder-custom.mjs", import.meta.url));
const command = (...args) => commandWith("", ...args);
const commandWith = (ANTHROPIC_API_KEY, ...args) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", env: { ...process.env, ANTHROPIC_API_KEY, BUILDER_RUNS: tmp() } });
  return { status, said: stdout + stderr };
};

test("a step can be handed to somebody as a file, and their answer is checked before it counts", () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "custom-")), "dana");
  const dana = briefFor(person("dana"));
  const at = (name) => path.join(dir, name);
  assert.match(command("ask", "build", "--run", dir, "--person", "dana").said, /build needs the answer of pick first/);

  const { status, said } = command("ask", "concepts-place", "--run", dir);
  assert.equal(status, 0, said);
  assert.ok(said.includes(at("asks/concepts-place.md")));
  const job = fs.readFileSync(at("asks/concepts-place.md"), "utf8");
  assert.ok(job.includes(at("concepts-place.json")) && job.includes("{{email}}") && !job.includes("dana@example"));
  assert.equal(job.match(/Open this picture with your Read tool/g).length, 3);
  assert.ok(fs.existsSync(at("asks/concepts-place-3.jpg")));

  const answer = ANSWERS(dana)["concepts-place"];
  fs.writeFileSync(at("concepts-place.json"), JSON.stringify({ concepts: answer.concepts.slice(1) }));
  const short = command("answer", "concepts-place", "--run", dir);
  assert.equal(short.status, 1);
  assert.match(short.said, /Not yet:\n- there should be exactly 3 ideas/);
  fs.writeFileSync(at("concepts-place.json"), JSON.stringify(answer));
  assert.match(command("answer", "concepts-place", "--run", dir).said, /can be used/);
});

// Two people who both need the browser wait for each other, and a long wait costs money.
test("the workflow makes one page after another, and goes on when one of them fails", async () => {
  const source = fs.readFileSync(new URL("../.claude/workflows/portfolio-page.js", import.meta.url), "utf8").replace("export const meta", "const meta");
  const steps = [];
  const agent = async (prompt, { label }) => {
    steps.push(label);
    await new Promise((r) => setTimeout(r, 1));
    return label === "build: ana" ? null : { line: "done", back: label.startsWith("critique-1") };
  };
  const parallel = (thunks) => Promise.all(thunks.map((f) => f().catch(() => null)));
  const people = ["ana", "ben", "cy"].map((name) => ({ person: name, run: `runs/${name}` }));
  const AsyncFunction = (async () => {}).constructor;
  const pages = await new AsyncFunction("agent", "parallel", "log", "args", source)(agent, parallel, () => {}, { people });
  const made = (name) => ["build", "critique-1", "fix-1", "critique-2"].map((step) => `${step}: ${name}`);
  assert.deepEqual(steps.filter((s) => !/^(concepts|pick)/.test(s)), ["build: ana", ...made("ben"), ...made("cy")]);
  assert.deepEqual(pages.map((p) => p.person), ["ben", "cy"]);
});

test("without a key nothing starts, and a wrong name says what there is", () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "custom-")), "x");
  assert.match(command("make", "--run", dir, "--person", "ines").said, /ANTHROPIC_API_KEY is not set/);
  assert.ok(!fs.existsSync(dir));
  assert.match(command("make", "--run", dir, "--person", "nobody", "--model", "gpt").said, /No model "gpt". There are: opus, fable/);
  assert.match(command("ask", "sing", "--run", dir, "--person", "ines").said, /Say which step: concepts-change/);
  assert.match(command("dance").said, /Say what to do: people, make/);
});

test("a run stays with the model that started it", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "custom-"));
  fs.writeFileSync(path.join(dir, "run.json"), JSON.stringify({ person: "ines", model: "fable", usd: 1.5 }));
  const { status, said } = commandWith("not-a-key", "make", "--run", dir, "--model", "opus");
  assert.equal(status, 1);
  assert.match(said, /fable started this run\. Carry on without --model/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "run.json"), "utf8")).usd, 1.5);
});

test("a critic's answer sends the page back when a check fails, whatever they think", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "custom-"));
  fs.writeFileSync(path.join(dir, "run.json"), JSON.stringify({ person: "ines" }));
  fs.writeFileSync(path.join(dir, "critique-1.json"), JSON.stringify(ANSWERS(brief)["critique-1"]));
  assert.match(command("answer", "critique-1", "--run", dir).said, /It lets the page go out/);
  fs.mkdirSync(path.join(dir, "film"));
  fs.writeFileSync(path.join(dir, "film/seen.json"), JSON.stringify({ problems: [{ level: "fail", what: "broken" }] }));
  assert.match(command("answer", "critique-1", "--run", dir).said, /It sends the page back/);
});

test("pictures belong to one version of the page and of the facts", () => {
  const changedFacts = { ...brief, content: { ...brief.content, skills: ["Knitting"] } };
  assert.equal(fingerprint(GOOD, brief), fingerprint(GOOD, briefFor(person("wren"))));
  assert.notEqual(fingerprint(GOOD, brief), fingerprint(`${GOOD} `, brief));
  assert.notEqual(fingerprint(GOOD, brief), fingerprint(GOOD, changedFacts));
});

test("a picture too tall for a long conversation is shown smaller, and goes into the page as it is", async () => {
  const { default: sharp } = await import("sharp");
  const picture = async (width, height) => `data:image/jpeg;base64,${(await sharp({ create: { width, height, channels: 3, background: "#456" } }).jpeg().toBuffer()).toString("base64")}`;
  const [small, tall] = await Promise.all([picture(1200, 800), picture(1200, 6000)]);
  assert.equal(await seeable(small), small);
  const { width, height } = await sharp(Buffer.from((await seeable(tall)).split(",")[1], "base64")).metadata();
  assert.deepEqual([width, height], [600, 3000]);
  const who = person("ines");
  who.content.projects[0].screenshot = tall;
  const b = briefFor(who);
  const shown = [];
  const seen = [];
  const model = {
    ask: async ({ stage, content }) => {
      shown.push(...content.filter((b) => b.type === "image").map((b) => b.source.data));
      return ANSWERS(b)[stage];
    },
    converse: () => async () => GOOD,
  };
  const saved = {};
  await makePage({
    model,
    look: async (source, { pictures }) => {
      seen.push(pictures[0].data === tall);
      return { source, html: source, problems: [], takes: [] };
    },
    brief: b,
    run: { get: (k) => saved[k], set: (k, v) => (saved[k] = v) },
  });
  assert.ok(shown.length > 3 && shown.every((data) => data !== tall.split(",")[1]));
  assert.deepEqual(seen, [true]);
});
