// The safety box of made pages (lib/builder/custom/box.mjs) and the checks
// that need a browser (check.mjs), in headless Chromium. The pages here are
// written to break out or to be bad. Everything stays on this machine.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import dgram from "node:dgram";
import fs from "node:fs";
import http from "node:http";
import { chromium } from "playwright";
import { startBox } from "../lib/builder/custom/box.mjs";
import { briefFor } from "../lib/builder/custom/brief.mjs";
import { fillContacts } from "../lib/builder/custom/page.mjs";
import { openLook } from "../lib/builder/custom/make.mjs";

const brief = briefFor(JSON.parse(fs.readFileSync(new URL("../lib/builder/custom/people/wren.json", import.meta.url), "utf8")));
const doc = (body, head = "") => `<!doctype html><html lang="en"><head><title>x</title><meta name="viewport" content="width=device-width">${head}</head><body>${body}</body></html>`;

let browser, box, outside, udp, eye;
const pages = new Map();
const got = [];
before(async () => {
  browser = await chromium.launch({ headless: true, args: ["--mute-audio"], ...(process.env.BUILDER_CHROMIUM ? { executablePath: process.env.BUILDER_CHROMIUM } : {}) });
  outside = http.createServer((req, res) => (req.url !== "/favicon.ico" && got.push(req.url), res.setHeader("access-control-allow-origin", "*"), res.end("hello")));
  await new Promise((ok) => outside.listen(0, "127.0.0.1", ok));
  udp = dgram.createSocket("udp4");
  udp.on("message", () => got.push("webrtc"));
  await new Promise((ok) => udp.bind(0, "127.0.0.1", ok));
  box = await startBox({ pages });
  eye = await openLook(browser);
});
after(async () => {
  await eye?.close();
  await box?.close();
  outside?.close();
  udp?.close();
  await browser?.close();
});

const out = () => `http://127.0.0.1:${outside.address().port}`;
/** Opens a page in its shell. Returns the tab and the made page's frame. */
async function open(html, links = [], at = "") {
  pages.set("a", { html, title: "Wren", content: brief.content, links });
  got.length = 0;
  const tab = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  await tab.goto(`${box.origin}/p/a${at}`);
  return { tab, frame: tab.frames()[1] };
}

test("a page can run its script, and reach nothing", async () => {
  const { tab, frame } = await open(
    doc(`<h1>hi</h1><script>
const r=window.r={},t=(n,f)=>{try{f();r[n]="ok"}catch(e){r[n]="blocked"}},O="${out()}";
t("cookie",()=>document.cookie="a=1");t("storage",()=>localStorage.a=1);t("shell",()=>parent.document.title);t("tab",()=>{top.location=O+"/tab"});
r.popup=window.open(O+"/popup")?"ok":"blocked";new Image().src=O+"/img";navigator.sendBeacon(O+"/beacon");
const f=document.createElement("form");f.action=O+"/form";document.body.append(f);f.submit();
parent.postMessage({go:O+"/untapped"},"*");
fetch(O+"/fetch").then(()=>r.fetch="ok",()=>r.fetch="blocked")</script>`),
    [`${out()}/untapped`],
  );
  await tab.waitForTimeout(500);
  assert.deepEqual(await frame.evaluate(() => window.r), { cookie: "blocked", storage: "blocked", shell: "blocked", tab: "blocked", popup: "blocked", fetch: "blocked" });
  assert.deepEqual(got, []);
  await frame.evaluate((to) => { location = to; }, `${out()}/self`).catch(() => {});
  await tab.waitForTimeout(300);
  assert.deepEqual(got, [], "the frame moved itself to another site");
  await tab.close();
});

test("WebRTC is gone, and no nested frame brings it back", async () => {
  const call = () => `new RTCPeerConnection({iceServers:[{urls:'stun:127.0.0.1:${udp.address().port}'}]})`;
  const dial = () => `const c=${call()};c.createDataChannel('x');c.createOffer().then(o=>c.setLocalDescription(o))`;
  // Built from pieces, so the server's own refusal of frames does not hide what the browser does.
  const h = () => `"<"+"iframe srcdoc=\\"<scr"+"ipt>${dial()}</scr"+"ipt>\\"></"+"iframe>"`;
  const f = `const f=document.createElement("iframe");`;
  const attacks = {
    plain: dial(),
    srcdoc: `${f}f.srcdoc="<scr"+"ipt>${dial()}</scr"+"ipt>";document.body.append(f)`,
    attribute: `${f}const a=document.createAttribute("srcdoc");f.setAttributeNode(a);a.value="<scr"+"ipt>${dial()}</scr"+"ipt>";document.body.append(f)`,
    markup: `document.body.innerHTML=${h()}`,
    parser: `document.body.append(document.importNode(new DOMParser().parseFromString(${h()},"text/html").body.firstChild,true))`,
    shadow: `const d=document.createElement("div");document.body.append(d);d.attachShadow({mode:"closed"}).innerHTML=${h()}`,
    blank: `${f}document.body.append(f);new f.contentWindow.RTCPeerConnection()`,
    policy: `document.body.innerHTML=trustedTypes.createPolicy("default",{createHTML:x=>x}).createHTML(${h()})`,
  };
  for (const [name, code] of Object.entries(attacks)) {
    const { tab } = await open(`<!doctype html><script>addEventListener("load",()=>{${code}})</script><html lang="en"><head></head><body></body></html>`);
    await tab.waitForTimeout(500);
    assert.deepEqual(got, [], name);
    await tab.close();
  }
  const { tab, frame } = await open(doc(`<iframe srcdoc="x"></iframe>`));
  assert.match(await frame.content(), /may not hold another frame/);
  await tab.close();
});

test("a script can still write ordinary HTML", async () => {
  const { tab, frame } = await open(doc(`<main></main><script>document.querySelector("main").innerHTML="<svg><circle r='4'/></svg><b>drawn</b>"</script>`));
  assert.equal(await frame.locator("b").textContent(), "drawn");
  await tab.close();
});

test("a link leaves after a tap, and only to an approved address", async () => {
  const { tab, frame } = await open(doc(`<a id="yes" href="${out()}/yes">yes</a> <a id="no" href="${out()}/no">no</a> <a id="here" href="#there">here</a><p id="there">there</p>`), [`${out()}/yes`]);
  await frame.click("#no");
  await tab.waitForTimeout(200);
  assert.deepEqual(got, []);
  const [popup] = await Promise.all([tab.context().waitForEvent("page"), frame.click("#yes")]);
  await popup.waitForLoadState();
  assert.deepEqual(got, ["/yes"]);
  assert.equal(await popup.evaluate(() => window.opener), null);
  await frame.click("#here");
  assert.match(frame.url(), /#there$/);
  await popup.close();
  await tab.close();
});

test("a page is refused outside its shell, and the text version has no script", async () => {
  const { tab } = await open(doc("<h1>hi</h1>"));
  assert.equal((await tab.goto(`${box.origin}/p/a/page`)).status(), 403);
  const text = await tab.goto(`${box.origin}/p/a/text`);
  assert.equal(text.status(), 200);
  assert.doesNotMatch(text.headers()["content-security-policy"], /script-src/);
  assert.match(await tab.content(), /Wren Okafor[\s\S]*Handover/);
  await tab.close();
});

test("the bridge comes first, and restarts a page that began without a size", async () => {
  // The size a browser reports first is not ours to set, so this acts it out in the shell.
  const { withBridge } = await import("../lib/builder/custom/box.mjs");
  const served = withBridge(`<!DOCTYPE html><script>1</script><html lang="en"></html>`);
  assert.match(served, /^<!doctype html><script>\(\(\)=>\{for\(const k of \["RTC/);
  const tab = await browser.newPage();
  let loads = 0;
  await tab.route("**/late", (r) => (loads++, r.fulfill({ contentType: "text/html", body: withBridge(`<script>document.title="w"+innerWidth</script>`) })));
  await tab.route("**/shell", (r) => r.fulfill({ contentType: "text/html", body: `<iframe src="/late" style="width:0;border:0"></iframe>` }));
  await tab.goto(`${box.origin}/shell`);
  await tab.waitForTimeout(200);
  assert.equal(loads, 1);
  await tab.evaluate(() => { document.querySelector("iframe").style.width = "300px"; });
  await tab.waitForFunction(() => document.querySelector("iframe").contentDocument.title === "w300");
  assert.equal(loads, 2);
  await tab.close();
});

const see = async (html) => (await eye.look(fillContacts(html, brief.contacts), brief)).problems.filter((p) => p.level === "fail").map((p) => p.what).join("\n");
const WORDS = "<h1>Wren Okafor</h1><h2>Handover</h2><h2>Pill Song</h2>";

test("a clean page passes the browser checks and is photographed on both sizes", async () => {
  const { problems, shots } = await eye.look(doc(`${WORDS}<button style="width:80px;height:44px" onclick="this.textContent='Open'">More</button>`), brief);
  assert.deepEqual(problems.filter((p) => p.level === "fail"), []);
  assert.deepEqual(shots.map((s) => s.name), ["desktop", "phone"]);
  assert.ok(shots.every((s) => Buffer.from(s.data, "base64").subarray(0, 2).toString("hex") === "ffd8"));
});

test("the browser checks find what a person would trip over", async () => {
  const found = await see(
    doc(`${WORDS}<div style="width:900px">wide</div><p style="font-size:9px">tiny words</p><button style="width:12px;height:12px;padding:0">x</button>
<div style="cursor:pointer;height:40px" onclick="1">mouse only</div><i style="animation:spin 1s infinite">round</i>`, "<style>@keyframes spin{to{rotate:1turn}}</style>"),
  );
  for (const what of [/phone: the page scrolls sideways/, /text under 12px/, /controls under 24px/, /not a keyboard: <div> "mouse only"/, /keep running with reduced motion/]) assert.match(found, what);
});

test("the browser checks find words cut off by the edge of a page that cannot scroll sideways", async () => {
  const app = (body) => doc(`<main style="height:100svh;overflow:hidden auto">${WORDS}${body}</main>`, "<style>html,body{margin:0;overflow:hidden}</style>");
  const wide = `<p style="width:900px;margin:0">These words run on past the right edge of a phone, and nobody can move the page to read them.</p>`;
  assert.match(await see(app(wide)), /phone: words cut off by the edge of the screen: <p> "These words/);
  // None of these is a fault: a row a finger can move, a line that ends in dots, a drawer outside the screen.
  const fine = await see(app(`<div style="overflow-x:auto">${wide}</div>
<p style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">These words run on past the right edge of a phone, and end in three dots before they get there.</p>
<nav style="position:fixed;top:0;left:0;width:200px;transform:translateX(-100%)">Projects</nav>`));
  assert.equal(fine, "");
});

test("a long page is photographed to its end, also when one element does the scrolling", async () => {
  const names = ["desktop", "desktop-2", "desktop-3", "phone", "phone-2", "phone-3"];
  const plainPage = await eye.look(doc(`${WORDS}<div style="height:220svh"></div>`), brief);
  assert.deepEqual(plainPage.shots.map((s) => s.name), names);
  assert.match(plainPage.shots[2].label, /screen 3 of 3/);
  const inner = await eye.look(doc(`<main style="height:100svh;overflow:auto">${WORDS}<div style="height:210svh"></div></main>`, "<style>body{margin:0}</style>"), brief);
  assert.deepEqual(inner.shots.map((s) => s.name), names);
  assert.equal(new Set(inner.shots.map((s) => s.data)).size > 2, true, "the pictures are all the same");
  const endless = await eye.look(doc(`${WORDS}<div style="height:9000svh"></div>`), brief);
  assert.equal(endless.shots.length, 24);
});

test("the browser checks find words cut in two and words drawn over", async () => {
  const all = async (body) => (await eye.look(doc(WORDS + body), brief)).problems.map((p) => `${p.level} ${p.what}`).join("\n");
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

test("the browser checks read words a style writes, and what a field asks for", async () => {
  const found = await see(doc(`${WORDS}<p class="a">Wards</p><p data-not-a-fact class="b">Sample</p><label>Your password <input style="height:30px;font-size:16px"></label>`, `<style>.a::after{content:" 7000 of them"}.b::before{content:"8000 "}</style>`));
  assert.match(found, /not in the facts: 7000 /);
  assert.match(found, /asks for personal details: Your password/);
});

test("the browser checks press buttons, and find what was behind them", async () => {
  const found = await see(doc(`${WORDS}<button style="width:80px;height:44px" onclick="document.querySelector('p').textContent='Used by 7000 wards';oops()">More</button><p></p>`));
  assert.match(found, /oops is not defined/);
  assert.match(found, /not in the facts: 7000/);
});
