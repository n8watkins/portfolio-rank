// What a browser tells about a made page: the checks (lib/builder/custom/check.mjs)
// and the camera (film.mjs), in headless Chromium inside the safety box. The
// pages here are bad on purpose, except one. Everything stays on this machine.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { startBox } from "../lib/builder/custom/box.mjs";
import { briefFor } from "../lib/builder/custom/brief.mjs";
import { checkInBrowser, pace } from "../lib/builder/custom/check.mjs";
import { filmPage } from "../lib/builder/custom/film.mjs";
import { openLook } from "../lib/builder/custom/make.mjs";
import { fillContacts } from "../lib/builder/custom/page.mjs";
import { readPerson } from "../lib/builder/custom/people.mjs";

const person = readPerson(fileURLToPath(new URL("../lib/builder/custom/people/wren.json", import.meta.url)));
/** Wren likes stillness, and most people do not mind some life. */
const still = briefFor(person);
const brief = briefFor({ ...person, answers: { ...person.answers, taste: ["loud"] } });
const doc = (body, head = "") => `<!doctype html><html lang="en"><head><title>x</title><meta name="viewport" content="width=device-width">${head}</head><body>${body}</body></html>`;

let browser, box;
const pages = new Map();
before(async () => {
  browser = await chromium.launch({ headless: true, args: ["--mute-audio"], ...(process.env.BUILDER_CHROMIUM ? { executablePath: process.env.BUILDER_CHROMIUM } : {}) });
  box = await startBox({ pages });
});
after(async () => {
  await box?.close();
  await browser?.close();
});

const isJpeg = (data) => data.subarray(0, 2).toString("hex") === "ffd8";
let n = 0;
/** Puts a page in the box under a name of its own. Returns its shell's address. */
const put = (html) => {
  const id = `page${++n}`;
  pages.set(id, { html: fillContacts(html, brief.contacts), title: "Wren", content: brief.content, links: brief.links });
  return `${box.origin}/p/${id}`;
};
const check = (html) => checkInBrowser(browser, put(html), brief);
const lines = (problems, level) => problems.filter((p) => !level || p.level === level).map((p) => `${p.level} ${p.what}`).join("\n");
const WORDS = "<h1>Wren Okafor</h1><h2>Handover</h2><h2>Pill Song</h2>";

// A page the camera can use: a dial that turns the whole screen dark, and two
// projects, each with a thing of its own to do.
const project = (title, control) => `<section data-project="${title}" style="height:90svh;padding:20px"><h2>${title}</h2><div class="stage"></div>${control}</section>`;
const LIVE = doc(
  `<main style="height:100svh;padding:20px"><h1>Wren Okafor</h1><i class="sun"></i>
<input data-world aria-label="Night" type="range" min="0" max="100" value="0" oninput="document.body.style.background='hsl(220 40% '+(95-this.value*.8)+'%)'">
<button data-pause onclick="document.body.classList.toggle('rest')">Pause</button></main>
${project("Handover", `<button data-play onclick="this.previousElementSibling.style.background='#063'">Hand over</button>`)}
${project("Pill Song", `<input data-play aria-label="Pitch" type="range" value="0" oninput="this.previousElementSibling.style.background='hsl('+this.value*2+' 80% 40%)'">`)}`,
  `<style>*{box-sizing:border-box}body{margin:0;background:hsl(220 40% 95%)}button{min-width:80px;min-height:44px}input{width:300px;height:44px}.stage{width:700px;max-width:100%;height:400px;background:#ccd}
.sun{position:absolute;left:10vw;top:200px;width:20vw;height:300px;background:#c40;animation:go 6s linear infinite alternate}@keyframes go{to{translate:50vw}}
.rest .sun{animation-play-state:paused}@media(prefers-reduced-motion:reduce){.sun{animation:none}}</style>`,
);

// Most of the time goes on waiting for a page to move, so they can overlap.
describe("a made page in a browser", { concurrency: 3 }, () => {
  test("a clean page passes the browser checks and is photographed on both sizes", async () => {
    const { problems, shots } = await check(doc(`${WORDS}<button style="width:80px;height:44px" onclick="this.textContent='Open'">More</button>`));
    assert.equal(lines(problems, "fail"), "");
    assert.deepEqual(shots.map((s) => s.view), ["desktop", "phone"]);
    assert.ok(shots.every((s) => isJpeg(s.data)));
  });

  test("the browser checks find what a person would trip over", async () => {
    const { problems } = await check(
      doc(`${WORDS}<div style="width:900px">wide</div><p style="font-size:9px">tiny words</p><button style="width:12px;height:12px;padding:0">x</button>
  <div style="cursor:pointer;height:40px" onclick="1">mouse only</div><i style="animation:spin 1s infinite">round</i>`, "<style>@keyframes spin{to{rotate:1turn}}</style>"),
    );
    for (const what of [/phone: the page scrolls sideways/, /text under 12px/, /controls under 24px/, /not a keyboard: <div> "mouse only"/, /keep running with reduced motion/]) assert.match(lines(problems, "fail"), what);
  });

  test("reduced motion: a drawing that never rests is found, one that settles is not", async () => {
    // Drawn on a canvas, so no list of animations shows it.
    const drawing = (until) => doc(`${WORDS}<canvas width="300" height="300"></canvas><script>const c=document.querySelector("canvas").getContext("2d");let t=0;(function go(){c.fillStyle="hsl("+(t+=20)+",90%,50%)";c.fillRect(0,0,300,300);if(performance.now()<${until})setTimeout(go,60)})()</script>`);
    const [restless, settled] = await Promise.all([check(drawing("1e9")), check(drawing("2500"))]);
    assert.match(lines(restless.problems, "fail"), /phone: something keeps moving with reduced motion on/);
    assert.equal(lines(settled.problems, "fail"), "");
  });

  test("a long page is photographed to its end, also when one element does the scrolling", async () => {
    const views = (shots) => ["desktop", "phone"].map((v) => shots.filter((s) => s.view === v).length);
    const [plainPage, inner, endless] = await Promise.all([
      check(doc(`${WORDS}<div style="height:220svh"></div>`)),
      check(doc(`<main style="height:100svh;overflow:auto">${WORDS}<div style="height:210svh"></div></main>`, "<style>body{margin:0}</style>")),
      check(doc(`${WORDS}<div style="height:9000svh"></div>`)),
    ]);
    assert.deepEqual(views(plainPage.shots), [3, 3]);
    assert.deepEqual(views(inner.shots), [3, 3]);
    assert.ok(new Set(inner.shots.map((s) => s.data.toString("base64"))).size > 2, "the pictures are all the same");
    assert.deepEqual(views(endless.shots), [12, 12]);
  });

  test("the browser checks leave alone what only looks like a fault", async () => {
    const fails = async (body, css = "") => lines((await check(doc(body, `<style>body{margin:0}${css}</style>`))).problems, "fail");
    const past = `<i style="position:absolute;left:60vw;top:200px;width:70vw;height:200px;background:#c40"></i>`;
    const [twoLines, cutOff, bodyScrolls, radios, sideways] = await Promise.all([
      fails(`<h1>Wren<br>Okafor</h1><h2>Handover</h2><h2>Pill Song</h2>`),
      fails(WORDS + past, "body{overflow-x:hidden}"),
      check(doc(`${WORDS}<div style="height:220svh"></div>`, "<style>html,body{margin:0;height:100%;overflow-x:hidden}</style>")),
      fails(`${WORDS}<input id="low" type="radio" class="sr"><label for="low" style="display:inline-block;padding:14px 20px">Low tide</label>`, ".sr{position:absolute;width:1px;height:1px;clip-path:inset(50%)}"),
      // This one is a fault: the whole page sits in an element that a visitor can push sideways.
      fails(`<main style="height:100svh;overflow:auto">${WORDS}<div style="width:1700px;height:150svh"></div></main>`),
    ]);
    assert.deepEqual([twoLines, cutOff, lines(bodyScrolls.problems, "fail"), radios], ["", "", "", ""]);
    assert.equal(bodyScrolls.shots.filter((s) => s.view === "desktop").length, 3, "photographed to its end");
    assert.match(sideways, /desktop: the page scrolls sideways by \d+px/);
  });

  test("the browser checks find words cut in two and words drawn over", async () => {
    const all = async (body) => lines((await check(doc(WORDS + body))).problems);
    const bad = await all(`<p style="width:60px;overflow-wrap:anywhere">spreadsheet wren@example.org</p>
  <div style="position:relative;width:300px"><h3>The Moth Parade</h3><svg aria-hidden="true" width="80" height="80" style="position:absolute;left:0;top:0;pointer-events:none"><circle cx="40" cy="40" r="40" fill="red"/></svg></div>`);
    assert.match(bad, /fail desktop: words cut in two .*"spreadsheet"/);
    assert.match(bad, /look desktop: an address cut in two .*"wren@example.org"/);
    assert.match(bad, /look phone: words that something may be drawn over: "The Moth Parade" under <circle>/);
    // None of these is a fault: hyphens, a drop cap, words for screen readers, faint decoration, a picture behind.
    const fine = await all(`<style>.cap::first-letter{float:left;font-size:60px}</style><p style="width:60px;hyphens:auto">understanding</p><p class="cap">Something</p>
  <span style="position:absolute;width:1px;height:1px;overflow:hidden">Pull the eye along</span>
  <div style="position:relative;width:300px"><h3>Quiet title</h3><svg width="300" height="80" style="position:absolute;left:0;top:0"><rect width="300" height="80" fill="red" fill-opacity=".1"/></svg></div>
  <div style="position:relative;width:300px"><svg width="300" height="80" style="position:absolute;left:0;top:0;z-index:-1"><rect width="300" height="80" fill="gold"/></svg><h3>Front title</h3></div>`);
    assert.doesNotMatch(fine, /cut in two|drawn over/);
  });

  test("the browser checks press buttons, and find what was behind them", async () => {
    const { problems } = await check(doc(`${WORDS}<button style="width:80px;height:44px" onclick="document.querySelector('p').textContent='Used by 7000 wards';oops()">More</button><p></p>`));
    assert.match(lines(problems, "fail"), /oops is not defined/);
    assert.match(lines(problems, "fail"), /not in the facts: 7000/);
  });

  test("the camera films a page the way a visitor uses it", async () => {
    const eye = await openLook(browser);
    const { problems, takes, html, source } = await eye.look(LIVE, brief);
    await eye.close();
    assert.equal(lines(problems, "fail"), "");
    assert.deepEqual(takes.map((t) => t.name), ["first", "world", "Handover", "Pill Song", "phone", "whole-desktop", "whole-phone"]);
    const label = (name) => takes.find((t) => t.name === name).label;
    assert.match(label("world"), /using "Night" on a desktop: before, three moments while it is dragged/);
    assert.match(label("Handover"), /using "Hand over" on a desktop: before, then 0\.25,/);
    assert.ok(takes.every((t) => isJpeg(Buffer.from(t.data, "base64"))));
    assert.equal(source, LIVE);
    assert.ok(html.includes("wren") || html.includes("Wren"));
  });

  test("the camera finds a page where nothing happens", async () => {
    const film = (html, part, who = brief) => filmPage(browser, put(html), who, part);
    const dead = LIVE.replace("animation:go 6s linear infinite alternate", "").replace(/ oninput="document[^"]*"/, "").replace(/ onclick="this\.prev[^"]*"/, "");
    const [first, asked, world, handover, unmarked] = await Promise.all([film(dead, "first"), film(dead, "first", still), film(dead, "world"), film(dead, "Handover"), film(doc(WORDS), "world")]);
    assert.match(lines(first.problems), /fail nothing moves on the first screen/);
    assert.equal(lines(asked.problems), "", "they asked for a page that waits");
    assert.match(lines(world.problems), /fail The first screen: using "Night" changes almost nothing/);
    assert.match(lines(handover.problems), /fail Handover: using "Hand over" changes almost nothing/);
    assert.match(lines(unmarked.problems), /fail no control carries data-world/);
    assert.deepEqual(unmarked.takes, []);
  });

  test("the camera sees slow light, presses a button that bobs, and lets a sixth project be a line", async () => {
    const glow = (seconds) => doc(`${WORDS}<i style="position:absolute;inset:0;background:radial-gradient(#fd6,#0000 60%);animation:glow ${seconds}s ease-in-out infinite alternate"></i>`, "<style>body{background:#124;height:100svh}@keyframes glow{from{opacity:.3}to{opacity:1}}</style>");
    const bobbing = LIVE.replace("<button data-play", `<button data-play style="animation:bob 1.2s ease-in-out infinite alternate"`).replace("</style>", "@keyframes bob{to{transform:translateY(-6px)}}</style>");
    const six = briefFor({ ...person, content: { ...person.content, projects: ["Handover", "Pill Song", "Kite", "Lamp", "Boat", "Kettle"].map((title, i) => ({ ...person.content.projects[0], id: `p${i}`, title })) } });
    const sixth = doc(`${WORDS}${six.titles.slice(0, 5).map((t) => project(t, "<button data-play onclick=\"document.body.style.background='#063'\">Use it</button>")).join("")}<section data-project="Kettle"><h2>Kettle</h2></section>`);
    const films = await Promise.all([filmPage(browser, put(glow(2)), brief, "first"), filmPage(browser, put(glow(1)), brief, "first"), filmPage(browser, put(bobbing), brief, "Handover"), filmPage(browser, put(sixth), six, "Lamp")]);
    for (const { problems, takes } of films) assert.deepEqual([lines(problems), takes.length], ["", 1]);
  });

  test("the camera finds a control that comes to its place late, and leaves a first screen that needs no scrolling alone", async () => {
    const late = LIVE.replace(
      `<section data-project="Handover" style="height:90svh;padding:20px"><h2>Handover</h2><div class="stage"></div><button data-play`,
      `<section data-project="Handover" style="height:90svh;padding:20px;position:relative"><h2>Handover</h2><div class="stage"></div><button data-play id="late" style="position:absolute;left:0;top:-700px"`,
    ).replace("</body>", `<script>new IntersectionObserver(([e])=>{if(e.isIntersecting)late.style.top="60svh"}).observe(document.querySelector("[data-project] .stage"))</script></body>`);
    assert.notEqual(late.length, LIVE.length);
    // Its control sits low, in a wrapper without a drawing. Any scrolling ends in an error.
    const low = doc(
      `<main style="height:100svh"><h1>Wren Okafor</h1><div style="position:absolute;bottom:30px"><input data-world aria-label="Tide" type="range" value="0" oninput="document.body.style.background='hsl(200 60% '+(95-this.value*.8)+'%)'"></div></main><div style="height:200svh"></div>
<script>addEventListener("scroll",()=>{throw new Error("scrolled")})</script>`,
      "<style>body{margin:0}input{width:300px;height:44px}</style>",
    );
    const films = await Promise.all([filmPage(browser, put(late), brief, "Handover"), filmPage(browser, put(low), brief, "world")]);
    assert.deepEqual(films.map((f) => [lines(f.problems), f.takes.length]), [["", 1], ["", 1]]);
  });

  test("a page that keeps the computer busy is noticed, so that it can be filmed by itself", async () => {
    const busy = LIVE.replace("</body>", "<script>(function go(){const from=performance.now();while(performance.now()-from<150);requestAnimationFrame(go)})()</script></body>");
    const [light, heavy] = await Promise.all([pace(browser, put(LIVE)), pace(browser, put(busy))]);
    assert.ok(heavy.ms - light.ms > 500, `${light.ms} and ${heavy.ms} ms`);
  });

  test("pictures of two versions of a page are never kept as one", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "custom-"));
    const at = (name) => path.join(dir, name);
    fs.mkdirSync(at("film"));
    fs.writeFileSync(at("run.json"), JSON.stringify({ person: "wren" }));
    fs.writeFileSync(at("page.html"), LIVE);
    fs.writeFileSync(at("film/seen.json"), JSON.stringify({ page: "another version", problems: [], takes: [] }));
    const child = spawn(process.execPath, [fileURLToPath(new URL("../scripts/builder-custom.mjs", import.meta.url)), "film", "first", "--run", dir]);
    assert.equal(await new Promise((done) => child.on("exit", done)), 0);
    assert.deepEqual([fs.existsSync(at("film/first.jpg")), fs.existsSync(at("film/seen.json"))], [true, false]);
  });

  test("the camera pulls a handle the way it goes, and all the way", async () => {
    // Each darkens the whole screen, and says so when it has got to its end.
    const handle = (where, value) =>
      doc(
        `${WORDS}<div data-world role="slider" tabindex="0" aria-label="Pull" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" style="position:absolute;${where};width:44px;height:44px;background:#345;touch-action:none"></div>
<script>const h=document.querySelector("[data-world]"),b=document.body;let from=null;h.onpointerdown=e=>{from=[e.clientX,e.clientY];h.setPointerCapture(e.pointerId)};
h.onpointermove=e=>{if(!from)return;const x=e.clientX-from[0],y=e.clientY-from[1],v=Math.max(0,Math.min(100,${value}));h.ariaValueNow=Math.round(v);b.style.background="hsl(220 40% "+(95-v*.9)+"%)";if(v>=97)console.error("sandboxed: reached the end")};h.onpointerup=()=>from=null</script>`,
      );
    const all = await Promise.all([handle("left:80%;top:40%", "-x/9"), handle("left:10%;top:40%", "x/3"), handle("left:50%;top:10%", "y/6"), handle("left:50%;top:80%", "-y/2")].map((html) => filmPage(browser, put(html), brief, "world")));
    for (const { problems } of all) assert.equal(lines(problems), "fail desktop: the box stopped something: sandboxed: reached the end (on film)");
  });

  test("the camera uses a finger on a phone, and finds what only a mouse can use", async () => {
    // A handle that moves sideways, in a page that is longer than the screen. Once it is at its end it stays there.
    const handle = (css, body = "") =>
      doc(
        `${WORDS}<div data-world role="slider" tabindex="0" aria-label="Pull" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" style="position:absolute;left:10%;top:40%;width:44px;height:44px;background:#345;${css}"></div><div style="height:200svh"></div>${body}
<script>const h=document.querySelector("[data-world]"),set=v=>{if(h.ariaValueNow>99)return;h.ariaValueNow=Math.round(Math.max(0,Math.min(100,v)));document.body.style.background="hsl(220 40% "+(95-h.ariaValueNow*.9)+"%)"};let from=null;h.onpointerdown=e=>{from=e.clientX;h.setPointerCapture(e.pointerId)};
h.onpointermove=e=>{if(from!==null)set((e.clientX-from)/2)};h.onpointerup=h.onpointercancel=()=>from=null;h.onkeydown=e=>set(+h.ariaValueNow+({ArrowRight:5,ArrowLeft:-5}[e.key]??0))</script>`,
        "<style>body{margin:0}</style>",
      );
    // The last page is covered by a drawing that keeps every swipe for itself.
    const cover = `<canvas style="position:fixed;inset:0;width:100%;height:100%;touch-action:none"></canvas><style>[data-world]{z-index:1}</style>`;
    // A project that is itself the control: a dial, back where it began after 40 presses of a key.
    const dial = doc(`${WORDS}<section data-project="Handover" data-play role="slider" tabindex="0" aria-label="Turn" aria-valuemin="0" aria-valuemax="359" aria-valuenow="0" style="width:200px;height:200px;background:#345;touch-action:none"></section><div style="height:200svh"></div>
<script>const h=document.querySelector("[data-play]"),add=v=>h.ariaValueNow=(+h.ariaValueNow+v+360)%360;h.onpointerdown=e=>h.setPointerCapture(e.pointerId);h.onpointermove=()=>add(3);h.onkeydown=e=>add({ArrowRight:9,ArrowLeft:-9}[e.key]??0)</script>`);
    const [good, round, forgot, stuck] = await Promise.all([handle("touch-action:pan-y"), dial, handle(""), handle("touch-action:none", cover)].map((html) => filmPage(browser, put(html), brief, "phone")));
    assert.equal(lines(good.problems), "");
    assert.equal(lines(round.problems), "");
    assert.match(lines(forgot.problems), /^fail "Pull" does not answer a finger on a phone[^\n]*$/);
    assert.match(lines(stuck.problems), /^fail on a phone, a swipe beside "Pull" does not scroll the page[^\n]*$/);
  });

  test("Ctrl+C in the middle of a request keeps the bill", async () => {
    // The real command with a provider that never answers.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "custom-"));
    const silent = `data:text/javascript,globalThis.fetch=async()=>{process.stdout.write("asked\\n");return new Promise(()=>setInterval(()=>{},1e6))}`;
    const child = spawn(process.execPath, ["--import", silent, fileURLToPath(new URL("../scripts/builder-custom.mjs", import.meta.url)), "make", "--person", "wren", "--run", path.join(dir, "run")], { env: { ...process.env, ANTHROPIC_API_KEY: "not-a-key", BUILDER_RUNS: dir } });
    let said = "";
    for (const out of [child.stdout, child.stderr]) out.on("data", (d) => {
      said += d;
      if (said.split("asked").length === 4) child.kill("SIGINT");
    });
    const code = await new Promise((done) => child.on("exit", done));
    assert.equal(code, 130, said);
    const [entry, ...more] = fs.readFileSync(path.join(dir, "ledger.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.deepEqual([more.length, entry.model, entry.note], [0, "opus", "stopped by hand, counted at its most"]);
    const about = JSON.parse(fs.readFileSync(path.join(dir, "run/run.json"), "utf8"));
    assert.ok(entry.usd > 1.9 && about.usd === entry.usd && about.model === "opus", `three ideas on their way, counted as $${entry.usd}`);
  });

  test("the camera wants a control that answers the keys, and a way to stop what moves", async () => {
    // A dial made of nothing but a role, which only a mouse can turn; and a pause button that pauses nothing.
    const deaf = LIVE.replace(/<input data-world[^>]*>/, `<div data-world role="slider" tabindex="0" aria-label="Night" aria-valuenow="0" aria-valuemin="0" aria-valuemax="100" style="width:200px;height:200px;background:#345"></div>`).replace(".rest .sun{animation-play-state:paused}", "");
    const { problems } = await filmPage(browser, put(deaf), brief, "all");
    assert.match(lines(problems), /fail "Night" does not answer the arrow keys/);
    assert.match(lines(problems), /fail something still moves after the data-pause button is pressed/);
  });
});
