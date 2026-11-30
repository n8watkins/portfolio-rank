// The writing reading (pipeline/writing.mjs): fixture pages in headless
// Chromium read as the capture reads them (the desktop page at 1440 wide, the
// facts' own word count, then the same page resized to 390 wide), and the pure
// rules that turn readings into the stored facts.writing. No page links
// anywhere real.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { chromium } from "playwright";
import {
  WRITING_VERSION,
  bodySizeOf,
  comfortable,
  lineHeightOf,
  median,
  readWriting,
  withWriting,
  writingOf,
} from "../pipeline/writing.mjs";
import { measureFacts } from "../pipeline/facts.mjs";
import { readRenderedPage } from "../pipeline/gate.mjs";
import { buildRubricRequest, checksScore, codeChecks, factLines } from "../pipeline/rubric.mjs";
import { checkShares } from "../lib/check-points.mjs";
import { checksReading } from "../lib/fresh-facts.mjs";

/** A sentence of exactly ten words. */
const TEN = "I build payment systems that stay up through the night.";
const words = (n) => Array.from({ length: Math.ceil(n / 10) }, () => TEN).join(" ").split(" ").slice(0, n).join(" ").replace(/[^.]$/, (c) => `${c}.`);
const nav = (links = "") => `<nav style="display:flex;gap:12px"><a href="/">Home</a><a href="#work">Work</a>${links}</nav>`;
const page = (style, inner) => `<!doctype html><meta name="viewport" content="width=device-width"><body style="margin:0;padding:0 16px;font-family:Arial,sans-serif;${style}">${inner}</body>`;

const pages = {
  // A long home page: 30 paragraphs of 40 words, 1,200 words of prose, at 16 px and 1.6.
  "/long": page("font-size:16px;line-height:1.6", `${nav()}<h1>Jane Doe</h1>${Array.from({ length: 30 }, () => `<p>${words(40)}</p>`).join("")}`),
  // Small body text: 13 px with a line height of 1.3; one heading at 32 px.
  "/small": page("font-size:13px;line-height:1.3", `${nav()}<h1 style="font-size:32px">Jane Doe</h1>${Array.from({ length: 6 }, () => `<p>${words(30)}</p>`).join("")}`),
  // Long paragraphs: three of 120 words, in divs of running text (no <p>), and a footer line that is not one.
  "/long-paras": page(
    "font-size:18px;line-height:1.5",
    `${nav()}<h1>Jane Doe</h1>${Array.from({ length: 3 }, () => `<div class="text-lg">${words(120)}</div>`).join("")}<footer><p>© 2026 Jane Doe. All rights reserved.</p></footer>`
  ),
  // A blog in the navigation, named "Articles"; a post further down does not replace it.
  "/blog-nav": page(
    "font-size:16px;line-height:1.5",
    `${nav('<a href="/articles">Articles</a><a href="https://github.com/jane">GitHub</a>')}<h1>Jane Doe</h1><p>${words(30)}</p><a href="/blog/a-post">A post I wrote</a>`
  ),
  // Only a post under /blog and a Medium profile: the Medium profile is the blog. "Posts" to a section of
  // this page is not one.
  "/blog-post": page("font-size:16px;line-height:1.5", `${nav('<a href="/#posts">Posts</a><a href="/blog-post#latest">Writing</a>')}<p>${words(30)}</p><a href="/blog/why-i-left">Why I left</a><a href="https://medium.com/@jane">Me elsewhere</a>`),
  // More text in 14 px project cards (list items) than in the 18 px paragraphs: the body text is the paragraphs'.
  "/cards": page(
    "font-size:18px;line-height:1.6",
    `${nav()}<p>${words(30)}</p><p>${words(30)}</p><ul style="font-size:14px;line-height:1.4">${Array.from({ length: 12 }, (_, i) => `<li>Card ${i} ${words(15)}</li>`).join("")}</ul>`
  ),
  // No paragraphs: a name, headings, short list items and links.
  "/no-paras": page(
    "font-size:16px;line-height:1.5",
    `${nav()}<h1>Jane Doe</h1><h2>Projects</h2><ul><li>Ledger</li><li>Atlas</li><li>Beacon</li></ul><a href="mailto:jane@example.invalid">Email</a>`
  ),
  // A "normal" line height (the font's own), read from the drawn lines; plus small 10 px labels on the phone.
  "/normal": page(
    "font-size:16px;line-height:normal",
    `${nav()}<h1>Jane Doe</h1>${Array.from({ length: 4 }, (_, i) => `<p>Part ${i}. ${words(50)}</p>`).join("")}${Array.from({ length: 4 }, (_, i) => `<span style="font-size:10px;display:block">Tag ${i} ${words(20)}</span>`).join("")}<span style="font-size:10px">Tag 0 ${words(20)}</span>`
  ),
};

let server;
let browser;
let base;

before(async () => {
  server = http.createServer((req, res) => {
    res.writeHead(pages[req.url] ? 200 : 404, { "content-type": "text/html; charset=utf-8" }).end(pages[req.url] ?? "not found");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ args: ["--mute-audio"] });
}, { timeout: 60000 });

after(async () => {
  await browser?.close();
  server?.close();
});

/** One page read as the capture reads it (pipeline/capture.mjs captureOnce, narrowView): returns the stored reading. */
async function capture(p) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const pg = await ctx.newPage();
  await pg.goto(`${base}${p}`, { waitUntil: "load" });
  const seen = await pg.evaluate(readRenderedPage);
  const facts = measureFacts({ html: seen.html, text: seen.text, url: `${base}${p}` });
  const desk = await readWriting(pg);
  await pg.setViewportSize({ width: 390, height: 844 });
  const phone = await readWriting(pg, { phone: true });
  await ctx.close();
  return { writing: writingOf({ page: desk, phone, words: facts.words }), desk, phone, facts };
}

test("a long home page: over 1,000 words, the facts' own count, comfortable 16 px text", { timeout: 60000 }, async () => {
  const { writing: w, facts } = await capture("/long");
  assert.deepEqual([w.v, w.state], [WRITING_VERSION, "measured"]);
  assert.equal(w.words, facts.words, "the facts' own word count");
  assert.ok(w.words > 1200 && w.words < 1220, String(w.words));
  assert.deepEqual([w.paragraphs, w.avgPara], [30, 40]);
  assert.deepEqual([w.bodySize, w.lineHeight], [16, 1.6]);
  assert.ok(comfortable(w.bodySize, w.lineHeight));
  assert.equal(w.blog, null);
  // 16 px Arial at 358 px of line: in the comfortable range's neighbourhood, from the drawn lines.
  assert.ok(w.charsPerLine >= 38 && w.charsPerLine <= 52, String(w.charsPerLine));
  assert.equal(w.smallTextShare, 0);
  assert.equal(w.phone, undefined);
});

test("small 13 px body text with a tight line height", { timeout: 60000 }, async () => {
  const { writing: w } = await capture("/small");
  assert.deepEqual([w.bodySize, w.lineHeight], [13, 1.3]);
  assert.equal(comfortable(w.bodySize, w.lineHeight), false);
  assert.deepEqual([w.paragraphs, w.avgPara], [6, 30]);
  // 13 px is not under 12: no small words.
  assert.equal(w.smallTextShare, 0);
  assert.ok(w.charsPerLine > 50, String(w.charsPerLine));
});

test("long paragraphs in divs of running text; the footer line is not a paragraph", { timeout: 60000 }, async () => {
  const { writing: w } = await capture("/long-paras");
  assert.deepEqual([w.paragraphs, w.avgPara], [3, 120]);
  assert.deepEqual([w.bodySize, w.lineHeight], [18, 1.5]);
});

test("a blog in the navigation, by its words, opened at its own address", { timeout: 60000 }, async () => {
  const { writing: w } = await capture("/blog-nav");
  assert.deepEqual(w.blog, { href: `${base}/articles`, text: "Articles" });
  const post = (await capture("/blog-post")).writing;
  assert.deepEqual(post.blog, { href: "https://medium.com/@jane", text: "Me elsewhere" });
});

test("the body text is the paragraphs' size, though more text is set smaller in cards", { timeout: 60000 }, async () => {
  const { writing: w } = await capture("/cards");
  assert.deepEqual([w.bodySize, w.lineHeight, w.bodyFrom, w.paragraphs], [18, 1.6, "paragraphs", 2]);
});

test("a page with no paragraphs", { timeout: 60000 }, async () => {
  const { writing: w } = await capture("/no-paras");
  assert.deepEqual([w.paragraphs, w.avgPara, w.charsPerLine], [0, null, null]);
  assert.deepEqual([w.bodySize, w.bodyFrom], [16, "all text"]);
  assert.equal(w.blog, null);
});

test("a normal line height is read from the drawn lines; small labels on the phone are counted once each", { timeout: 60000 }, async () => {
  const { writing: w, phone } = await capture("/normal");
  assert.equal(w.bodySize, 16);
  assert.ok(w.lineHeight >= 1.05 && w.lineHeight <= 1.3, String(w.lineHeight));
  // Four 22-word labels at 10 px (the fifth repeats the first: counted once) of about 300 words on the page.
  assert.ok(w.smallTextShare > 20 && w.smallTextShare < 35, `${w.smallTextShare} ${phone.smallWords}/${phone.allWords}`);
});

test("a page that cannot be read is stored as not measured, with the reason; a missing phone view keeps the desktop part", { timeout: 30000 }, async () => {
  const ctx = await browser.newContext();
  const pg = await ctx.newPage();
  await pg.goto(`${base}/long`);
  await ctx.close();
  const raw = await readWriting(pg);
  assert.match(String(raw.error), /could not be read/);
  const d = writingOf({ page: raw });
  assert.deepEqual([d.state, d.v], ["not-measured", WRITING_VERSION]);
  const half = writingOf({ page: { sizes: [[15, 900]], lineHeights: [["15|1.5", 900]], paragraphs: [20, 40], blog: null }, phone: { error: "no phone view (blocked)" }, words: 300 });
  assert.deepEqual(
    [half.state, half.bodySize, half.lineHeight, half.avgPara, half.charsPerLine, half.smallTextShare, half.phone],
    ["measured", 15, 1.5, 30, null, null, "no phone view (blocked)"]
  );
});

// ---------------------------------------------------------------- pure rules

test("the rules: the most common size and its line height, the middle value, comfortable text", () => {
  assert.equal(bodySizeOf([[14, 300], [16, 900], [32, 40]]), 16);
  assert.equal(bodySizeOf([]), null);
  assert.equal(lineHeightOf([["16|1.5", 100], ["16|1.75", 600], ["14|1.2", 900]], 16), 1.75);
  assert.equal(lineHeightOf([["14|1.2", 900]], 16), null);
  assert.equal(median([40, 30, 50]), 40);
  assert.equal(median([30, 40]), 35);
  assert.equal(median([]), null);
  assert.equal(comfortable(16, 1.6), true);
  assert.equal(comfortable(16, 1.2), false);
  assert.equal(comfortable(15, 1.6), false);
  assert.equal(comfortable(16, null), true);
  // A blog link that is not http(s) is not kept.
  assert.equal(writingOf({ page: { sizes: [], paragraphs: [], blog: { href: "javascript:alert(1)", text: "Blog" } } }).blog, null);
});

test("a new reading replaces a stored one; one that failed keeps the stored measured one", () => {
  const measured = { v: WRITING_VERSION, state: "measured", at: "2026-11-20T00:00:00.000Z" };
  const failed = { v: WRITING_VERSION, state: "not-measured", reason: "x", at: "2026-11-29T00:00:00.000Z" };
  assert.deepEqual(withWriting(measured, failed), measured);
  assert.deepEqual(withWriting(failed, measured), measured);
  assert.deepEqual(withWriting(null, failed), failed);
  assert.deepEqual(withWriting({ ...measured, v: 99 }, failed), failed, "another version is not kept");
});

test("the reading moves nothing that grades or ranks: the code checks, the prompt's fact lines, the request and the points are the same with it", () => {
  const now = new Date("2026-11-29T00:00:00Z");
  const base = { v: 4, resume: true, github: false, contact: true, own_domain: true, footer_year: 2026, template: false, motion: false, internal_pages: 3, sections: 2, words: 4527, signals: { score: 5 }, project_links: { checked: 4, ok: 3, broken: 1, blocked: 0 } };
  const writing = writingOf({
    page: { sizes: [[14, 9000]], lineHeights: [["14|1.62", 9000]], paragraphs: [39, 39], blog: { href: "https://jane.invalid/blog", text: "Blog" } },
    phone: { charsPerLine: [40], smallWords: 447, allWords: 1000 },
    words: 4527,
    at: now,
  });
  const withIt = { ...base, writing };
  assert.deepEqual(codeChecks(withIt, now), codeChecks(base, now));
  assert.equal(checksScore(codeChecks(withIt, now)), checksScore(codeChecks(base, now)));
  assert.deepEqual(factLines(withIt, now), factLines(base, now));
  const request = (facts) => buildRubricRequest({ name: "Jane Doe", url: "https://jane.invalid/", pageText: "Jane Doe, backend engineer.", facts, image: null, now });
  assert.deepEqual(request(withIt), request(base));
  const grade = (facts) => ({ facts, checks: codeChecks(facts, now) });
  assert.deepEqual(checkShares({ grade: grade(withIt), year: 2026 }), checkShares({ grade: grade(base), year: 2026 }));
  const a = checksReading(null, JSON.stringify(withIt), { now });
  const b = checksReading(null, JSON.stringify(base), { now });
  assert.deepEqual([a.checks, a.checks_score], [b.checks, b.checks_score]);
});
