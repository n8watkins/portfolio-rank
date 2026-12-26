// Dialogs on load (pipeline/splash.mjs passModal): a dialog on top of a page
// that is already there is closed the way a visitor would, with its primary
// button or Escape, so the capture shows the site's default view. A cookie
// bar and an ordinary page are left alone. Pages are served locally to
// headless Chromium; nothing leaves the machine.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { chromium } from "playwright";
import { passModal } from "../pipeline/splash.mjs";

const PAGE = `<main><h1>Ashutosh Pandey</h1><p>${"AI and automation lead shipping internal tools for operations teams. ".repeat(12)}</p></main>`;
const close = "document.getElementById('m').remove()";
const SCREEN_READER_TEXT = `<section style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap">${"<p><a href=/w>Project page: a thing I built</a></p>".repeat(8)}</section>`;
const pages = {
  // about.ashutoshcodes.in's kind: "Choose a Theme", a download link, and the primary "Continue with ChatGPT".
  "/theme": `<body>${PAGE}<div id=m role=dialog aria-modal=true style="position:fixed;inset:0;background:#111;display:grid;place-items:center">
    <div><h2>Choose a Theme</h2><button>ChatGPT Interface</button><button>Terminal</button><button>Model Card Resume</button>
    <a href="https://example.invalid/resume.pdf">Download Résumé</a><button onclick="${close}">Continue with ChatGPT</button></div></div></body>`,
  // No button to press: Escape closes it.
  "/escape": `<body>${PAGE}<div id=m role=dialog style="position:fixed;inset:10%;background:#fff;border:1px solid">Welcome! Press Esc to start.</div>
    <script>addEventListener("keydown",(e)=>{if(e.key==="Escape")${close}})</script></body>`,
  // A fixed overlay with no dialog role, closed by its Close button.
  "/overlay": `<body>${PAGE}<div id=m style="position:fixed;inset:0;background:#000;color:#fff;z-index:9">Our new look is here<button onclick="${close}">Close</button></div></body>`,
  // shubhadeepsec.github.io's kind: a "CLICK TO ENTER" overlay over a page that already has text, so
  // the splash check (nearly empty screens only) never fires; the overlay's own button is clicked.
  "/enter": `<body>${PAGE}<div id=m style="position:fixed;inset:0;background:#0b0b10;color:#fff;display:grid;place-items:center;z-index:9"><div role=button tabindex=0 style="cursor:pointer;padding:20px" onclick="${close}"><div>LOADING 100%</div><div>CLICK TO ENTER</div></div></div></body>`,
  // qazimaazarshad.github.io's kind: a "Knock knock" door dialog with a "COME IN" control over a page that already has text.
  "/door": `<body>${PAGE}<div id=m role=dialog aria-modal=true style="position:fixed;inset:0;background:#050816;color:#fff;display:grid;place-items:center;z-index:9"><div><h2>Knock knock.</h2><div style="cursor:pointer" onclick="${close}">COME IN</div><p>and I'll say hello back</p></div></div></body>`,
  // A fake phone lock screen dialog: "Tap to unlock".
  "/lock": `<body>${PAGE}<div id=m role=dialog aria-modal=true style="position:fixed;inset:0;background:#000;color:#fff;display:grid;place-items:center;z-index:9"><div>17:08<button onclick="${close}">Tap to unlock</button></div></div></body>`,
  // A cookie bar: too small to count.
  "/cookies": `<body>${PAGE}<div role=dialog style="position:fixed;left:0;right:0;bottom:0;height:80px;background:#eee">We use cookies <button>Accept</button></div></body>`,
  "/plain": `<body>${PAGE}</body>`,
  // barathchander.is-a.dev's kind: a full-screen fixed first screen, and the page's text once more for
  // screen readers only. Nothing a visitor could see is covered.
  "/screen-reader-text": `<body style="margin:0">${SCREEN_READER_TEXT}<div style="position:fixed;inset:0;background:#000;color:#fff;z-index:1">Jane Doe, builder</div></body>`,
  // The same hidden text under a real overlay over a real page.
  "/overlay-and-screen-reader-text": `<body>${SCREEN_READER_TEXT}${PAGE}<div id=m style="position:fixed;inset:0;background:#000;color:#fff;z-index:9">Our new look is here<button onclick="${close}">Close</button></div></body>`,
  // shubhamgupta.dev's kind: the whole site drawn in a full-screen fixed container, with more
  // text elsewhere in the DOM, off screen. It is the page, not an overlay.
  "/canvas-site": `<body style="margin:0"><div style="position:fixed;inset:0;background:#f4f4f4;overflow:auto">${PAGE}<button>Get in touch</button></div>
    <div style="position:absolute;top:3000px">${"Hidden footer text for search engines. ".repeat(10)}</div></body>`,
};
let server;
let browser;
let base;
before(async () => {
  server = http.createServer((req, res) => res.writeHead(200, { "content-type": "text/html" }).end(pages[req.url] ?? "<p>other</p>"));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  server?.close();
});

async function open(path) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.route("https://example.invalid/**", (r) => r.fulfill({ status: 200, contentType: "text/html", body: "<p>elsewhere</p>" }));
  await page.goto(base + path, { waitUntil: "load" });
  return page;
}

test("Choose a Theme: the primary Continue is clicked, never the download link", async () => {
  const page = await open("/theme");
  const r = await passModal(page, { waitMs: 300 });
  assert.equal(r.kind, "dialog");
  assert.equal(r.button, "Continue with ChatGPT");
  assert.deepEqual(r.how, ["button"]);
  assert.equal(r.passed, true);
  assert.equal(new URL(page.url()).pathname, "/theme");
  assert.equal(await page.locator("#m").count(), 0);
  await page.close();
});

test("a dialog with no button is closed with Escape", async () => {
  const page = await open("/escape");
  const r = await passModal(page, { waitMs: 300 });
  assert.deepEqual([r.button, r.how, r.passed], [null, ["escape"], true]);
  await page.close();
});

test("a full-screen fixed overlay without a dialog role counts, and its Close button closes it", async () => {
  const page = await open("/overlay");
  const r = await passModal(page, { waitMs: 300 });
  assert.deepEqual([r.kind, r.button, r.passed], ["overlay", "Close", true]);
  await page.close();
});

test("a CLICK TO ENTER overlay over a page with text: its button is clicked, not Escape", async () => {
  const page = await open("/enter");
  const r = await passModal(page, { waitMs: 300 });
  assert.deepEqual([r.kind, r.button, r.how, r.passed], ["overlay", "CLICK TO ENTER", ["button"], true]);
  await page.close();
});

test("a COME IN door and a Tap to unlock screen over a page with text: their control is clicked, not Escape", async () => {
  for (const [path, button] of [["/door", "COME IN"], ["/lock", "Tap to unlock"]]) {
    const page = await open(path);
    const r = await passModal(page, { waitMs: 300 });
    assert.deepEqual([r.kind, r.button, r.how, r.passed], ["dialog", button, ["button"], true], path);
    await page.close();
  }
});

test("a cookie bar, an ordinary page and a site drawn in a full-screen fixed container are left alone", async () => {
  for (const p of ["/cookies", "/plain", "/canvas-site", "/screen-reader-text"]) {
    const page = await open(p);
    assert.equal(await passModal(page), null, p);
    await page.close();
  }
});

test("a real overlay is still closed on a page that also has text for screen readers only", async () => {
  const page = await open("/overlay-and-screen-reader-text");
  const r = await passModal(page, { waitMs: 300 });
  assert.deepEqual([r.kind, r.button, r.passed], ["overlay", "Close", true]);
  await page.close();
});
