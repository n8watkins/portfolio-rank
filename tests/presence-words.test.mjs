// What the capture notes of a page in a real, headless browser: which words a
// visitor sees, which are a click or a swipe away and which nobody sees
// (lib/presence/audit/words.mjs), and a person's picture as the page draws it
// (lib/presence/audit/capture.mjs, pictures.mjs). The pages are made up; the
// one thing fetched is their picture, from a server of this test's own.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import jpeg from "jpeg-js";
import { chromium } from "playwright";
import { capturePortraits, picturesShown, settle } from "../lib/presence/audit/capture.mjs";
import { filterWords } from "../lib/presence/audit/pictures.mjs";
import { WORDS_MAX, readWords, wordsOf } from "../lib/presence/audit/words.mjs";
import { makeJpeg } from "./helpers/presence-files.mjs";

/** @type {import("playwright").Browser} */
let browser;
/** The address of a picture of 600 by 600. */
let photo = "";
const server = http.createServer((_req, res) => res.writeHead(200, { "content-type": "image/jpeg" }).end(Buffer.from(makeJpeg(600, 600))));
before(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", () => r()));
  photo = `http://127.0.0.1:${server.address().port}/ines-moreau.jpg`;
  browser = await chromium.launch({ headless: true, args: ["--mute-audio"] });
});
after(async () => {
  await browser?.close();
  server.close();
});

/** Runs `look` on a page with this body, at a desktop's or a phone's width. */
async function on(body, look, { width = 1280, height = 800 } = {}) {
  const context = await browser.newContext({ viewport: { width, height } });
  try {
    const page = await context.newPage();
    await page.setContent(`<!doctype html><html><head><style>body{margin:0;font:16px/1.4 sans-serif}</style></head><body>${body}</body></html>`);
    return await look(page);
  } finally {
    await context.close();
  }
}

const PAGE = `
<style>
  html { scroll-behavior: smooth }
  .fades { opacity: 0 } .fades.seen { opacity: 1 }
  .only-phone { display: none } @media (max-width: 600px) { .only-phone { display: block } }
  .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0) }
  .slider { display: flex; width: 400px; overflow: auto hidden } .slider p { flex: 0 0 400px }
  .folded { height: 0; overflow: hidden; visibility: hidden }
</style>
<h1>Ines Moreau</h1>
<p>Building with:<b>Rust</b> and <i>Go</i>.</p>
<p class="only-phone">Tap to call the workshop now.</p>
<span class="sr">Skip to the main content</span>
<p style="color: transparent">Painted in no colour at all.</p>
<div class="slider"><p>The first slide of the hive tools.</p><p>The second slide of the hive tools.</p></div>
<button aria-controls="more">More</button>
<div id="more" class="folded"><p>What I did at the old mill, folded away.</p><p hidden>Shown only when the feed is down.</p></div>
<details><summary>Details</summary><p>The closed part of the details.</p></details>
<p hidden>The feed is not live right now, sorry.</p>
<div style="height: 6000px"></div>
<p class="fades">The last line, which fades in at the very bottom.</p>
<script>new IntersectionObserver((list) => list.forEach((e) => e.isIntersecting && e.target.classList.add("seen"))).observe(document.querySelector(".fades"));</script>`;

test("words are told apart: on screen, a click or a swipe away, and seen by nobody", async () => {
  const { shown, aside, hidden } = await on(PAGE, readWords);
  assert.match(shown, /^Ines Moreau\nBuilding with: Rust and Go\.\n/, "one line stays one line, with a space after the colon");
  assert.match(shown, /The first slide of the hive tools\./);
  assert.match(shown, /The last line, which fades in at the very bottom\.$/, "a page that scrolls smoothly and fades in is read to its end");
  assert.deepEqual(aside, ["The second slide of the hive tools.", "What I did at the old mill, folded away.", "The closed part of the details."]);
  assert.deepEqual(hidden, ["Tap to call the workshop now.", "Skip to the main content", "Painted in no colour at all.", "Shown only when the feed is down.", "The feed is not live right now, sorry."]);
});

test("the two visits are put together: what only a phone shows is said to be so, and is hidden from nobody", async () => {
  const desktop = await on(PAGE, readWords);
  const phone = await on(PAGE, readWords, { width: 390, height: 844 });
  const words = wordsOf(desktop, phone);
  assert.deepEqual(words.phoneOnly, ["Tap to call the workshop now."]);
  assert.ok(!words.hidden.includes("Tap to call the workshop now."));
  assert.equal(words.aside.length, 3);
  assert.equal(wordsOf(undefined, phone), undefined);
  assert.equal(wordsOf({ shown: " ", hidden: [] }, phone), undefined, "a page with no words has no record");
  const long = wordsOf({ shown: "word ".repeat(20_000), aside: [], hidden: Array.from({ length: 500 }, (_, i) => `a hidden line number ${i}`) }, undefined);
  assert.equal(long.text.length, WORDS_MAX.text);
  assert.ok(long.hidden.length <= WORDS_MAX.lines);
});

test("looking changes nothing: the page is back at its top", async () => {
  assert.equal(await on(PAGE, async (page) => (await readWords(page), await settle(page), page.evaluate(() => scrollY))), 0);
});

test("a filter is told in words a person would use", () => {
  assert.equal(filterWords("none"), "");
  assert.match(filterWords("grayscale(1)"), /black and white/);
});

test("a picture the page hides on phones is not on a phone's screen", async () => {
  const body = `<style>@media (max-width: 600px) { .side { display: none } }</style><div class="side"><img src="${photo}" alt="Ines Moreau" width="300" height="300"></div>`;
  const asked = [photo, "https://ines.example/someone-else.jpg"];
  assert.deepEqual(await on(body, (page) => picturesShown(page, asked)), [true, null], "and one the page does not have is neither shown nor hidden");
  assert.deepEqual(await on(body, (page) => picturesShown(page, asked), { width: 390, height: 844 }), [false, null]);
});

test("a portrait is taken as the page draws it: its filter is named, and the file's own size is kept", async () => {
  const body = (style) => `<h1>Ines Moreau</h1><img src="${photo}" alt="Portrait of Ines Moreau" width="300" height="300" style="${style}">`;
  const portrait = async (style) => (await on(body(style), (page) => capturePortraits(page, { host: "ines.example", name: "Ines Moreau" })))[0];
  /** How far the middle of a picture is from grey. */
  const colour = (data) => {
    const { width, height, data: px } = jpeg.decode(data);
    const at = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4;
    return Math.max(px[at], px[at + 1], px[at + 2]) - Math.min(px[at], px[at + 1], px[at + 2]);
  };
  const plain = await portrait("");
  assert.doesNotMatch(plain.label, /black and white/);
  assert.equal(plain.fileWidth, undefined, "a picture shown as it is, is the file");
  assert.ok(colour(plain.data) > 60);

  const grey = await portrait("filter: grayscale(1)");
  assert.match(grey.label, /in black and white \(the page's own filter\).*\(as the page draws it\)/);
  assert.deepEqual([grey.fileWidth, grey.fileHeight], [600, 600]);
  assert.ok(colour(grey.data) < 12, "and what is judged is black and white too");
});
