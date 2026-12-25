// The page maker's trial tool (lib/builder/custom): the brief, the spending
// limits, the fonts and the checks as plain code, then the whole run with a
// stand-in model. The safety box is in tests/builder-custom-box.test.mjs.
// No request leaves this machine and nothing is spent.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { briefFor } from "../lib/builder/custom/brief.mjs";
import { checkSource, checkWords, failures } from "../lib/builder/custom/check.mjs";
import { readPerson } from "../lib/builder/custom/people.mjs";
import { finish, makeIdeas, makePage } from "../lib/builder/custom/make.mjs";
import { Budget, costOf, createAsk, MODELS, mostItCanCost } from "../lib/builder/custom/model.mjs";
import { embedFonts, fillContacts, latinFaces, readFonts, takeHtml } from "../lib/builder/custom/page.mjs";
import { ideasPrompt, pagePrompt, reviewPrompt, screenPrompt } from "../lib/builder/custom/prompts.mjs";

const PEOPLE = new URL("../lib/builder/custom/people/", import.meta.url);
const person = (name) => readPerson(fileURLToPath(new URL(`${name}.json`, PEOPLE)));
const brief = briefFor(person("wren"));
const whats = (problems, level = "fail") => problems.filter((p) => p.level === level).map((p) => p.what).join("\n");

const doc = (body, head = "") => `<!doctype html><html lang="en"><head><title>Wren</title><meta name="viewport" content="width=device-width">${head}</head><body>${body}</body></html>`;
const GOOD = doc(`<h1>Wren Okafor</h1><h2>Handover</h2><h2>Pill Song</h2><a href="mailto:{{email}}">{{email}}</a>`);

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

test("no prompt holds a contact value or a hidden field", () => {
  const p = person("wren");
  p.content.projects.push({ id: "secret", title: "Hidden Project", summary: "x", visible: false });
  p.content.contact.push({ kind: "phone", value: "+353 21 555 0100", visible: false });
  const b = briefFor(p);
  const d = { name: "x" };
  const sent = JSON.stringify([ideasPrompt(b), screenPrompt(b, d), pagePrompt(b, d, GOOD), reviewPrompt(b, d, GOOD, [], [])]);
  assert.ok(sent.includes("{{email}}"));
  for (const secret of ["wren@example.org", "github.com/wren-example\\\"", "Hidden Project", "555 0100"]) assert.ok(!sent.includes(secret), secret);
});

test("the field limits how wild a page may be", () => {
  const wild = (field) => briefFor({ ...person("wren"), answers: { ...person("wren").answers, field, wild: "crazy" } }).answers.wild;
  assert.equal(wild("tech"), "bold");
  assert.equal(wild("art"), "crazy");
});

test("pictures: the model sees each beside its token, and only code puts the file in", async () => {
  const b = briefFor(person("dana"));
  const d = { name: "x", style: "sleek" };
  assert.deepEqual(b.pictures.map((p) => [p.token, p.id]), [["{{picture_1}}", "loadline"], ["{{picture_2}}", "fieldnote"], ["{{picture_3}}", "tidydates"]]);
  for (const content of [ideasPrompt(b), screenPrompt(b, d), pagePrompt(b, d, GOOD)]) {
    assert.equal(content.filter((c) => c.type === "image").length, 3);
    assert.ok(!content.some((c) => c.type === "text" && /base64|There is no picture/.test(c.text)));
  }
  assert.match(JSON.stringify(ideasPrompt(brief)), /There is no picture of Handover, Pill Song\. Never draw a pretend screenshot/);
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

test("ideas: one of each kind, or three of the kind they picked", async () => {
  const answer = (...styles) => async () => ({ directions: styles.map((style) => ({ style })), favourite: 9 });
  assert.equal((await makeIdeas(answer("drawn", "sleek", "immersive", "work"), brief)).favourite, 1);
  await assert.rejects(makeIdeas(answer("sleek", "sleek", "immersive", "work"), brief), /got sleek, sleek/);
  const picked = briefFor({ ...person("wren"), answers: { ...person("wren").answers, style: "sleek" } });
  assert.equal((await makeIdeas(answer("sleek", "sleek", "sleek"), picked)).directions.length, 3);
  assert.match(JSON.stringify(ideasPrompt(picked)), /exactly three directions/);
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
  assert.match(check(doc("", `<style>a{animation:spin 1s infinite}</style>`)), /prefers-reduced-motion/);
  assert.match(check("<!doctype html><html><body></body></html>"), /no lang[\s\S]*no title[\s\S]*no viewport/);
});

test("the word check finds missing projects and invented numbers and names", () => {
  const h1 = "Wren Okafor";
  const ok = "Wren Okafor Handover Pill Song Staff Nurse 2015 to 2024";
  assert.equal(whats(checkWords({ text: ok, h1 }, brief)), "");
  assert.match(whats(checkWords({ text: "Wren Okafor Handover", h1 }, brief)), /not on the page: Pill Song/);
  assert.match(whats(checkWords({ text: ok, h1: "Hello" }, brief)), /not in an h1/);
  assert.match(whats(checkWords({ text: `${ok} used by 12,000 wards`, h1 }, brief)), /not in the facts: 12000/);
  assert.match(whats(checkWords({ text: ok, marked: "88", h1 }, brief), "look"), /marked as decoration: 88/);
  assert.match(whats(checkWords({ text: `${ok}. I worked with Google Health on it`, h1 }, brief), "look"), /Google Health/);
});

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "custom-")), "ledger.jsonl");
const QUESTION = { stage: "ideas", system: "s", content: [{ type: "text", text: "hello" }], maxTokens: 1000 };
/** A client that gives these answers in turn; an Error is thrown. */
const fakeClient = (...answers) => {
  const requests = [];
  return {
    requests,
    messages: {
      stream: (request) => ({
        finalMessage: async () => {
          requests.push(request);
          const a = answers.shift();
          if (a instanceof Error) throw a;
          return { stop_reason: "end_turn", usage: { input_tokens: 1000, output_tokens: 500 }, content: [{ type: "text", text: "hi" }], ...a };
        },
      }),
    },
  };
};
const httpError = (status) => Object.assign(new Error("no"), status ? { status } : {});

test("spending: the real cost is kept, and a later command counts what came before", async () => {
  const ledger = tmp();
  const budget = new Budget({ cap: 1, totalCap: 50, ledger });
  assert.equal(await createAsk({ model: "opus", budget, client: fakeClient({}) })(QUESTION), "hi");
  const cost = costOf(MODELS.opus, { input_tokens: 1000, output_tokens: 500 });
  assert.equal(budget.spent, cost);
  assert.ok(cost <= mostItCanCost(MODELS.opus, QUESTION));
  assert.ok(Math.abs(budget.held) < 1e-9);
  assert.equal(new Budget({ cap: 1, totalCap: 50, ledger }).before, cost);
});

test("spending: a request that could pass a cap is never sent", async () => {
  for (const caps of [{ cap: 0.001, totalCap: 50 }, { cap: 5, totalCap: 0.001 }]) {
    const client = fakeClient({});
    await assert.rejects(createAsk({ model: "fable", budget: new Budget(caps), client })(QUESTION), { name: "OverBudget" });
    assert.equal(client.requests.length, 0);
  }
  assert.throws(() => new Budget({ cap: NaN, totalCap: 50 }));
});

test("spending: parallel requests cannot share the same money", async () => {
  const most = mostItCanCost(MODELS.opus, QUESTION);
  const client = fakeClient({}, {});
  const ask = createAsk({ model: "opus", budget: new Budget({ cap: most * 1.5, totalCap: 50 }), client });
  const results = await Promise.allSettled([ask(QUESTION), ask(QUESTION)]);
  assert.deepEqual(results.map((r) => r.status), ["fulfilled", "rejected"]);
});

test("spending: too busy is free and asked again, a lost answer counts in full", async () => {
  const budget = new Budget({ cap: 5, totalCap: 50 });
  const busy = fakeClient(httpError(529), httpError(429), {});
  assert.equal(await createAsk({ model: "opus", budget, client: busy, waits: [0, 0] })(QUESTION), "hi");
  assert.equal(busy.requests.length, 3);
  const before = budget.spent;
  await assert.rejects(createAsk({ model: "opus", budget, client: fakeClient(httpError()) })(QUESTION), /no answer/);
  assert.equal(budget.spent, before + mostItCanCost(MODELS.opus, QUESTION));
  await assert.rejects(createAsk({ model: "opus", budget, client: fakeClient(httpError(401)) })(QUESTION), /401/);
  assert.equal(budget.spent, before + mostItCanCost(MODELS.opus, QUESTION));
});

test("a cut or refused answer is an error, and no key means no start", async () => {
  const budget = new Budget({ cap: 5, totalCap: 50 });
  for (const stop_reason of ["max_tokens", "refusal"]) await assert.rejects(createAsk({ model: "opus", budget, client: fakeClient({ stop_reason }) })(QUESTION), new RegExp(stop_reason));
  assert.throws(() => createAsk({ model: "opus", budget, env: {} }), /ANTHROPIC_API_KEY is not set/);
});

// The whole run. `look` is a stand-in that fails a page holding the word BROKEN.
const look = async (html) => ({ problems: html.includes("BROKEN") ? [{ level: "fail", what: "broken" }] : [], shots: [{ name: "phone", label: "on a phone", data: "" }] });
const run = async (...answers) => {
  const asked = [];
  const ask = async (q) => {
    asked.push(q);
    const a = answers.shift();
    if (a instanceof Error) throw a;
    return a;
  };
  return { asked, made: await makePage({ ask, look, brief, direction: { name: "Tins" }, screen: GOOD }) };
};
const BROKEN = GOOD.replace("<h1>", "BROKEN<h1>");

test("a good page is still shown to the model, which can say it looks right", async () => {
  const { asked, made } = await run(GOOD, "LOOKS RIGHT");
  assert.deepEqual(asked.map((q) => q.stage), ["page", "review 1"]);
  assert.ok(asked[1].content.some((c) => c.type === "image"));
  assert.ok(made.ok && made.html.includes("wren@example.org"));
});

test("a page gets a second look, a third only while something fails, and the better version is kept", async () => {
  const mended = await run(BROKEN, BROKEN, GOOD);
  assert.ok(mended.made.ok);
  assert.equal((await run(GOOD, GOOD, GOOD, GOOD)).asked.length, 3);
  const stuck = await run(BROKEN, BROKEN, BROKEN, BROKEN, GOOD);
  assert.equal(stuck.asked.length, 4);
  assert.equal(stuck.made.ok, false);
  const worse = await run(GOOD, BROKEN, "LOOKS RIGHT");
  assert.ok(worse.made.ok && !worse.made.html.includes("BROKEN"));
});

test("a review that fails keeps the page already paid for", async () => {
  const { made } = await run(GOOD, new Error("over budget"));
  assert.ok(made.ok);
  assert.match(made.notes[0], /over budget/);
});

test("ideas must be complete; a page answer must be a page", async () => {
  await assert.rejects(makeIdeas(async () => ({ directions: [{}] }), brief), /asked for directions in sleek, immersive, work, drawn, got none/);
  await assert.rejects(run("Sorry, no."), /no HTML document/);
  assert.equal(failures((await finish(GOOD, brief)).problems), 0);
});
