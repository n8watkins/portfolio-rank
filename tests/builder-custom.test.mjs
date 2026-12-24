// The page maker's trial tool (lib/builder/custom): the brief, the spending
// limits, the fonts and the checks as plain code, then the whole run with a
// stand-in model. The safety box is in tests/builder-custom-box.test.mjs.
// No request leaves this machine and nothing is spent.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { briefFor } from "../lib/builder/custom/brief.mjs";
import { checkSource, checkWords, failures } from "../lib/builder/custom/check.mjs";
import { finish, makeIdeas, makePage } from "../lib/builder/custom/make.mjs";
import { Budget, costOf, createAsk, MODELS, mostItCanCost } from "../lib/builder/custom/model.mjs";
import { embedFonts, fillContacts, latinFaces, readFonts, takeHtml } from "../lib/builder/custom/page.mjs";
import { ideasPrompt, pagePrompt, reviewPrompt, screenPrompt } from "../lib/builder/custom/prompts.mjs";

const PEOPLE = new URL("../lib/builder/custom/people/", import.meta.url);
const person = (name) => JSON.parse(fs.readFileSync(new URL(`${name}.json`, PEOPLE), "utf8"));
const brief = briefFor(person("wren"));
const whats = (problems, level = "fail") => problems.filter((p) => p.level === level).map((p) => p.what).join("\n");

const doc = (body, head = "") => `<!doctype html><html lang="en"><head><title>Wren</title><meta name="viewport" content="width=device-width">${head}</head><body>${body}</body></html>`;
const GOOD = doc(`<h1>Wren Okafor</h1><h2>Handover</h2><h2>Pill Song</h2><a href="mailto:{{email}}">{{email}}</a>`);

test("every invented person makes a complete brief", () => {
  for (const f of fs.readdirSync(PEOPLE)) {
    const b = briefFor(person(f.replace(".json", "")));
    assert.deepEqual(b.errors, [], f);
    assert.ok(b.titles.length >= 2 && b.links.length, f);
  }
});

test("the three needed answers are needed, and the rest are not", () => {
  const p = person("wren");
  assert.equal(briefFor({ ...p, answers: {} }).errors.length, 3);
  const { knownFor, proudest, outsideWork } = p.answers;
  assert.deepEqual(briefFor({ ...p, answers: { knownFor, proudest, outsideWork } }).errors, []);
});

test("the person says what the page feels like; only a surprise asks for ideas of our own", async () => {
  const p = person("wren");
  const feeling = (feel, feelWords = "") => briefFor({ ...p, answers: { ...p.answers, feel, feelWords } });
  assert.equal(feeling(undefined).answers.feel, "clean");
  assert.match(feeling("app").errors.join(), /which app or what idea/);
  const asked = async (b) => {
    let sent = "";
    const ideas = (n) => ({ directions: Array(n).fill({ name: "x" }), favourite: 3 });
    const made = await makeIdeas(async (q) => ((sent = q.content[0].text), ideas(b.answers.feel === "surprise" ? 3 : 1)), b);
    return { sent, made };
  };
  const store = await asked(feeling("app", "a game store"));
  assert.match(store.sent, /work like something people already use: "a game store"/);
  assert.match(store.sent, /Plan exactly one page/);
  assert.equal(store.made.favourite, 1);
  const surprise = await asked(feeling("surprise"));
  assert.match(surprise.sent, /exactly three directions/);
  assert.equal(surprise.made.favourite, 3);
  assert.match(JSON.stringify(pagePrompt(feeling("app", "a game store"), { name: "x" })), /Do not borrow who it is/);
});

test("a page may feel like an app but not pass for one", () => {
  const h1 = "Wren Okafor";
  const ok = "Wren Okafor Handover Pill Song";
  const p = person("wren");
  const b = briefFor({ ...p, answers: { ...p.answers, feel: "app", feelWords: "a store like Steam" } });
  assert.match(whats(checkWords({ text: `${ok} Steam`, h1 }, b)), /real products that are not in the facts: Steam/);
  assert.match(whats(checkWords({ text: ok, marked: "Steam", h1 }, b)), /Steam/);
  assert.equal(whats(checkWords({ text: `${ok} full steam ahead`, h1 }, b)), "");
  assert.match(whats(checkWords({ text: `${ok} STEAM discord`, h1 }, b)), /not in the facts: Discord, Steam/);
  for (const f of ["Your password", "Email address, you@example.org", "username"]) assert.match(whats(checkWords({ text: ok, h1, fields: [f] }, b)), /asks for personal details/, f);
  assert.equal(whats(checkWords({ text: ok, h1, fields: ["A sentence to translate"] }, b)), "");
  p.content.projects[0].summary = "A Steam plugin.";
  assert.equal(whats(checkWords({ text: `${ok} Steam`, h1 }, briefFor(p))), "");
  for (const c of ["Sign in", "Log in to continue", "Checkout", "Install"]) assert.match(whats(checkWords({ text: ok, h1, controls: [c] }, b)), /looks like signing in/, c);
  assert.equal(whats(checkWords({ text: ok, h1, controls: ["Email Wren", "See the design in full"] }, b)), "");
});

test("no prompt holds a contact value or a hidden field", () => {
  const p = person("wren");
  p.content.projects.push({ id: "secret", title: "Hidden Project", summary: "x", visible: false });
  p.content.contact.push({ kind: "phone", value: "+353 21 555 0100", visible: false });
  // People also type their address into an answer or a summary.
  p.answers.audience = "Ward managers. Write to wren@example.org.";
  p.content.profile.summary = "Reach me at wren@example.org";
  const b = briefFor(p);
  const d = { name: "x" };
  const sent = JSON.stringify([ideasPrompt(b), screenPrompt(b, d), pagePrompt(b, d, GOOD), reviewPrompt(b, d, GOOD, [], [])]);
  assert.ok(sent.includes("Write to {{email}}.") && sent.includes("Reach me at {{email}}"));
  for (const secret of ["wren@example.org", "github.com/wren-example\\\"", "Hidden Project", "555 0100"]) assert.ok(!sent.includes(secret), secret);
});

test("the pictures and findings the model gets of its page show stand-ins; the page kept has the real contacts", async () => {
  const looked = [];
  const asked = [];
  const answers = [GOOD, "LOOKS RIGHT"];
  const made = await makePage({
    ask: async (q) => (asked.push(q), answers.shift()),
    // As the browser check does: a finding quotes the page, and a picture shows it.
    look: async (html) => (looked.push(html), { problems: [{ level: "look", what: `an address cut in two: ${/mailto:([^"]+)/.exec(html)[1]}` }], shots: [{ name: "phone", label: "on a phone", data: Buffer.from(html).toString("base64") }] }),
    brief,
    direction: { name: "Tins" },
    screen: GOOD,
  });
  const sent = asked.flatMap((q) => q.content.map((c) => c.text ?? Buffer.from(c.source.data, "base64").toString())).join("\n");
  assert.match(sent, /cut in two: nnnn@nnnnnnn\.nnn/);
  // The project links hold the GitHub account's name; its profile on its own is a contact.
  assert.doesNotMatch(sent, /wren@example\.org|github\.com\/wren-example(?!\/)/);
  assert.equal(looked.length, 2, "the page kept is checked once more, with the real contacts");
  assert.ok(looked[1].includes("wren@example.org") && made.html.includes("wren@example.org") && made.ok);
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
  assert.match(check(doc(`<button onclick="fetch(&quot;/x&quot;)">x</button>`)), /connects to another address/);
  assert.equal(check(doc("<p>I teach dogs to fetch (sticks). See parent.document in the manual.</p>")), "");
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
  assert.equal(whats(checkWords({ text: `${ok} 01 Start 02 Stop at 08:00`, h1 }, brief)), "", "steps and times of day claim nothing");
  assert.match(whats(checkWords({ text: ok, marked: "88", h1 }, brief), "look"), /marked as decoration: 88/);
  assert.match(whats(checkWords({ text: `${ok}. I worked with Mercy Health on it`, h1 }, brief), "look"), /Mercy Health/);
  assert.match(whats(checkWords({ text: ok, marked: "led a team at Mercy Health", h1 }, brief), "look"), /Mercy Health/);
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

test("a good page is still shown to the model once", async () => {
  const { asked, made } = await run(GOOD, "LOOKS RIGHT");
  assert.deepEqual(asked.map((q) => q.stage), ["page", "review 1"]);
  assert.ok(asked[1].content.some((c) => c.type === "image"));
  assert.ok(made.ok && made.html.includes("wren@example.org"));
});

test("a broken page is repaired, at most twice, and the better version is kept", async () => {
  const mended = await run(BROKEN, BROKEN, GOOD);
  assert.ok(mended.made.ok);
  const stuck = await run(BROKEN, BROKEN, BROKEN, GOOD);
  assert.equal(stuck.asked.length, 3);
  assert.equal(stuck.made.ok, false);
  const worse = await run(GOOD, BROKEN);
  assert.ok(worse.made.ok && !worse.made.html.includes("BROKEN"));
});

test("a review that fails keeps the page already paid for", async () => {
  const { made } = await run(GOOD, new Error("over budget"));
  assert.ok(made.ok);
  assert.match(made.notes[0], /over budget/);
});

test("a plan must come back whole; a page answer must be a page", async () => {
  await assert.rejects(makeIdeas(async () => ({ directions: [] }), brief), /asked for 1 directions, got 0/);
  await assert.rejects(run("Sorry, no."), /no HTML document/);
  assert.equal(failures((await finish(GOOD, brief)).problems), 0);
});
