// The design reading (pipeline/design.mjs): fixture pages in headless
// Chromium read in the capture's order (the colour behind the first screen in
// the light and the dark scheme, the reveal watch, the capture's own
// scroll-through, then the reading), and the pure rules that turn readings
// into the stored facts.design (WCAG contrast, the main colours, the kinds of
// animation). No page links anywhere real.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import sharp from "sharp";
import { chromium } from "playwright";
import {
  DESIGN_VERSION,
  animationKinds,
  contrastOf,
  contrastRatio,
  designOf,
  isDarkHex,
  needFor,
  pageBgNow,
  ratioShown,
  readDesign,
  watchReveals,
  withDesign,
} from "../pipeline/design.mjs";
import { paletteOf } from "../pipeline/design-palette.mjs";
import { captureViewAsSeen } from "../pipeline/fullpage.mjs";
import { pngDiff } from "../pipeline/png-diff.mjs";
import { buildRubricRequest, checksScore, codeChecks, factLines } from "../pipeline/rubric.mjs";
import { checkShares } from "../lib/check-points.mjs";
import { checksReading } from "../lib/fresh-facts.mjs";

const PROSE = "I build payment systems and developer tools that stay up at three in the morning.";
const tall = (inner) => `${inner}<div style="height:2400px"></div>`;

const pages = {
  // A light page: one paragraph in light grey on white falls short; a big heading at 3.95 to 1 passes as large text;
  // a caption on a photo, one on a gradient and one on a panel drawn by ::before are not checked; text in an oklch()
  // colour (as Tailwind 4 writes them) is read; a visually hidden label, invisible text and the text of a closed
  // accordion are not blocks.
  "/contrast": `<!doctype html><style>.veil{position:relative;padding:8px}.veil::before{content:"";position:absolute;inset:0;background:#111;z-index:-1}</style>
    <body style="margin:0;font:16px system-ui;background:#fff;color:#222">
    <h1 style="font-size:40px;color:#808080">Jane Doe</h1>
    <p>${PROSE}</p>
    <p style="color:oklch(0.3 0 0)">Dark grey written in oklch</p>
    <div class="veil" style="isolation:isolate"><p style="color:#fff;margin:0">White on a panel drawn by its box's ::before</p></div>
    <div style="max-height:0;overflow:hidden"><p style="color:#eee">The answer of a closed accordion</p></div>
    <p style="color:#b0b0b0">Light grey words that are hard to read</p>
    <div style="background:#1f2937;color:#f9fafb;padding:8px"><p>Light on a dark panel</p></div>
    <div style="background:rgba(0,0,0,.75);padding:8px"><p style="color:#fff">White on a dark veil</p></div>
    <div style="background-image:linear-gradient(90deg,#f0f,#0ff);padding:8px"><p style="color:#fff">On a gradient</p></div>
    <div style="position:relative;width:300px;height:120px"><img alt="" src="data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACwAAAAAAQABAAACAkQBADs=" style="position:absolute;inset:0;width:100%;height:100%">
      <p style="position:absolute;top:30px;left:10px;margin:0;color:#fff">On a photo</p></div>
    <a href="#main" style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)">Skip to content</a>
    <p style="color:rgba(0,0,0,0)">Invisible words</p></body>`,
  // A dark page with a switch to the light theme (never pressed).
  "/dark-switch": `<!doctype html><body style="margin:0;font:16px system-ui;background:#0b0d12;color:#e5e7eb">
    <header style="display:flex;justify-content:space-between;padding:12px"><b>JD</b>
      <button type="button" aria-label="Switch to light theme" onclick="document.body.dataset.pressed='yes'" style="background:#1f2937;color:#e5e7eb;border:0">☀</button></header>
    <h1 style="font-size:48px">Jane Doe</h1><p>${PROSE}</p></body>`,
  // A page that follows the device's setting: light, and dark when the device asks for dark.
  "/follows": `<!doctype html><style>body{background:#fafafa;color:#111} @media (prefers-color-scheme: dark){body{background:#111318;color:#eee}}</style>
    <body style="margin:0;font:16px system-ui"><h1>Jane Doe</h1><p>${PROSE}</p></body>`,
  // Sections below the first screen that rise in as the scroll reaches them, a heading that fades in on load,
  // and the rules that calm both for visitors who ask for less motion.
  "/reveal": `<!doctype html><style>
    body{margin:0;font:16px system-ui;background:#fff;color:#111}
    h1{animation:fade-in .6s ease both}
    @keyframes fade-in{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:none}}
    .r{opacity:0;transform:translateY(24px);transition:opacity .4s ease,transform .4s ease;height:500px;padding:20px}
    .r.in{opacity:1;transform:none}
    @media (prefers-reduced-motion: reduce){h1{animation:none}.r{opacity:1;transform:none;transition:none}}
    </style><body><h1>Jane Doe</h1><p style="height:900px">${PROSE}</p>
    ${Array.from({ length: 6 }, (_, i) => `<section class="r"><h2>Project ${i + 1}</h2><p style="color:#555">${PROSE}</p></section>`).join("")}
    <script>const io=new IntersectionObserver((es)=>es.forEach((e)=>{if(e.isIntersecting)e.target.classList.add("in")}),{threshold:.1});
    document.querySelectorAll(".r").forEach((s)=>io.observe(s));</script></body>`,
  // The same, but each section hides again when it leaves the window (a reveal that plays every time).
  "/reveal-again": `<!doctype html><style>
    body{margin:0;font:16px system-ui;background:#fff;color:#111}
    .r{opacity:0;transition:opacity .3s;height:500px;padding:20px}.r.in{opacity:1}
    </style><body><h1>Jane Doe</h1><p style="height:900px">${PROSE}</p>
    ${Array.from({ length: 5 }, (_, i) => `<section class="r"><h2 style="color:#c8c8c8">Project ${i + 1}</h2></section>`).join("")}
    <script>const io=new IntersectionObserver((es)=>es.forEach((e)=>e.target.classList.toggle("in",e.isIntersecting)),{threshold:.1});
    document.querySelectorAll(".r").forEach((s)=>io.observe(s));</script></body>`,
  // Words dimmed until the scroll reaches them, then dimmed again when it leaves (a scroll-linked text reveal).
  "/lit-words": `<!doctype html><body style="margin:0;font:24px system-ui;background:#fff;color:#333"><h1>Jane Doe</h1><div style="height:1200px"></div>
    <p id="lit">${PROSE.split(" ").map((w) => `<span style="opacity:.2">${w}</span>`).join(" ")}</p><div style="height:1600px"></div>
    <script>const spans=[...document.querySelectorAll("#lit span")];const light=()=>{for(const s of spans){const r=s.getBoundingClientRect();
    s.style.opacity=r.top>0&&r.bottom<innerHeight?"1":".2"}};addEventListener("scroll",light,{passive:true});light();</script></body>`,
  // No animation at all.
  "/still": tall(`<!doctype html><body style="margin:0;font:16px system-ui;background:#fff;color:#111"><h1>Jane Doe</h1><p>${PROSE}</p>`),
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

/** One page read as the capture reads it (pipeline/capture.mjs captureOnce): returns the stored reading. */
async function capture(p) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(`${base}${p}`, { waitUntil: "load" });
  await page.waitForTimeout(700);
  const f0 = await page.screenshot({ type: "png" });
  await page.waitForTimeout(300);
  const f2 = await page.screenshot({ type: "png" });
  const pageBg = await pageBgNow(page);
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForTimeout(200);
  const pageBgDark = await pageBgNow(page);
  await page.emulateMedia({ colorScheme: "light" });
  const watch = await watchReveals(page);
  await captureViewAsSeen(page, "desktop");
  const raw = await readDesign(page, watch);
  const pressed = await page.evaluate(() => document.body.dataset.pressed ?? null);
  const design = designOf({ page: raw, colours: await paletteOf(f2), pageBg, pageBgDark, ongoing: pngDiff(f0, f2) });
  await ctx.close();
  return { design, raw, pressed };
}

test("a light page: the one paragraph that falls short is the worst, text on a picture or a gradient is not checked", { timeout: 60000 }, async () => {
  const { design, raw } = await capture("/contrast");
  assert.equal(design.state, "measured", JSON.stringify(design));
  assert.equal(design.v, DESIGN_VERSION);
  const c = design.contrast;
  // Jane Doe (large, 3.95 to 1), the prose, the grey line, the dark panel, the veil; the gradient and the photo are not checked.
  // Checked: the heading, the prose, the oklch line, the grey line, the dark panel, the veil. Not checked: the
  // gradient, the photo, the ::before panel.
  assert.deepEqual([c.checked, c.failed, c.unknown, c.unseen], [6, 1, 3, 0], JSON.stringify(raw.blocks));
  assert.deepEqual(raw.blocks.find((b) => /oklch/.test(b.text))?.fg, [46, 46, 46, 1], "oklch(0.3 0 0) is #2e2e2e");
  assert.deepEqual(c.worst, { ratio: 2.16, fg: "#b0b0b0", bg: "#ffffff", text: "Light grey words that are hard to read", need: 4.5 });
  assert.ok(!raw.blocks.some((b) => /Skip to content|Invisible words|closed accordion/.test(b.text)), "hidden text is not a block");
  assert.equal(design.pageBg, "#ffffff");
  assert.equal(design.followsSystem, false);
  assert.equal(design.toggle, null);
  assert.equal(design.colours[0].hex, "#ffffff");
  assert.ok(design.colours[0].share > 70, JSON.stringify(design.colours));
  assert.ok(typeof design.at === "string");
});

test("a dark page with a light switch: the switch is found by its label and never pressed", { timeout: 60000 }, async () => {
  const { design, pressed } = await capture("/dark-switch");
  assert.equal(design.toggle, "Switch to light theme");
  assert.equal(pressed, null, "the switch was not pressed");
  assert.equal(design.pageBg, "#0b0d12");
  assert.equal(isDarkHex(design.pageBg), true);
  assert.equal(design.followsSystem, false);
  assert.equal(design.contrast.failed, 0);
});

test("a page that follows the device: light in the light scheme, dark in the dark one", { timeout: 60000 }, async () => {
  const { design } = await capture("/follows");
  assert.deepEqual([design.pageBg, design.pageBgDark, design.followsSystem], ["#fafafa", "#111318", true]);
  assert.equal(design.toggle, null);
});

test("sections that rise in as the scroll reaches them, a heading that fades in, and a rule for less motion", { timeout: 60000 }, async () => {
  const { design } = await capture("/reveal");
  const m = design.motion;
  assert.equal(m.hiddenUntilRevealed, 6);
  assert.equal(m.revealedOnScroll, 6);
  assert.ok(m.cssAnimations.includes("fade-in"), JSON.stringify(m));
  assert.equal(m.reducedMotionRules, 1);
  assert.deepEqual(animationKinds(m), ["parts appear as you scroll", "text rises in as the page opens"]);
  // The revealed sections' text is checked: #555 on white passes.
  assert.ok(design.contrast.checked >= 12, JSON.stringify(design.contrast));
  assert.equal(design.contrast.failed, 0);
});

test("a part that hides again when scrolled away is still read, as it was seen", { timeout: 60000 }, async () => {
  const { design } = await capture("/reveal-again");
  assert.equal(design.motion.revealedOnScroll, 5);
  // Each light grey heading (#c8c8c8 on white, 1.66 to 1, 24 px bold is large: needs 3) falls short.
  assert.equal(design.contrast.failed, 5, JSON.stringify(design.contrast));
  assert.equal(design.motion.reducedMotionRules, 0);
});

test("words lit as the scroll reaches them are read as lit, not at their dimmed rest", { timeout: 60000 }, async () => {
  const { design, raw } = await capture("/lit-words");
  const words = raw.blocks.filter((b) => b.revealed);
  assert.equal(words.length, PROSE.split(" ").length, JSON.stringify(raw.blocks.slice(0, 4)));
  assert.equal(design.contrast.failed, 0, JSON.stringify(design.contrast));
});

test("a page with no animation: none found", { timeout: 60000 }, async () => {
  const { design } = await capture("/still");
  const m = design.motion;
  assert.deepEqual([m.cssAnimations, m.cssAnimationCount, m.canvases, m.videos, m.revealedOnScroll, m.ongoingChangedPct], [[], 0, 0, 0, 0, 0]);
  assert.deepEqual(animationKinds(m), []);
});

test("a page that cannot be read is stored as not measured, with the reason", { timeout: 30000 }, async () => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(`${base}/still`);
  await ctx.close();
  const raw = await readDesign(page, null);
  assert.match(String(raw.error), /could not be read/);
  const d = designOf({ page: raw });
  assert.deepEqual([d.state, d.v], ["not-measured", DESIGN_VERSION]);
  assert.match(d.reason, /could not be read/);
});

// ---------------------------------------------------------------- pure rules

test("WCAG 2.x: ratios, large text, never rounded up", () => {
  assert.equal(ratioShown(contrastRatio([0, 0, 0], [255, 255, 255])), 21);
  assert.equal(ratioShown(contrastRatio([118, 118, 118], [255, 255, 255])), 4.54);
  assert.equal(needFor(16, 400), 4.5);
  assert.equal(needFor(24, 400), 3);
  assert.equal(needFor(19, 700), 3);
  assert.equal(needFor(18, 700), 4.5);
  assert.equal(ratioShown(4.4999), 4.49);
  // A block exactly at 4.5 passes; transparency is laid over the background before the ratio.
  const b = (fg, layers, extra = {}) => ({ text: "x", px: 16, weight: 400, fg, fade: 1, layers, ...extra });
  assert.deepEqual(contrastOf([b([0, 0, 0, 0.3], [[255, 255, 255, 1]])]).failed, 1);
  assert.deepEqual(contrastOf([b([0, 0, 0, 1], [[255, 255, 255, 1]], { fade: 0.3 })]).failed, 1);
  assert.deepEqual(contrastOf([b([0, 0, 0, 1], [])]), { checked: 1, failed: 0, unknown: 0, unseen: 0, worst: null }, "no background: the browser's white");
  assert.deepEqual(contrastOf([{ text: "x", image: true }]), { checked: 0, failed: 0, unknown: 1, unseen: 0, worst: null });
  // Text in its background's own colour is not seen as drawn: neither checked nor failing.
  assert.deepEqual(contrastOf([b([255, 255, 255, 1], [[255, 255, 255, 1]])]), { checked: 0, failed: 0, unknown: 0, unseen: 1, worst: null });
  // The worst is the block furthest under its own minimum.
  const worst = contrastOf([b([150, 150, 150, 1], [[255, 255, 255, 1]]), { ...b([200, 200, 200, 1], [[255, 255, 255, 1]]), px: 30, text: "big" }]).worst;
  assert.equal(worst.text, "big");
  assert.equal(worst.need, 3);
});

test("the main colours: grouped, largest first, with their share of the screen", async () => {
  const w = 100;
  const h = 100;
  const px = Buffer.alloc(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    const [r, g, b] = i < 7000 ? [16, 20, 30] : i < 7100 ? [20, 22, 33] : i < 9000 ? [16, 185, 129] : [240, 240, 240];
    px.set([r, g, b], i * 3);
  }
  const png = await sharp(px, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
  const cols = await paletteOf(png);
  assert.deepEqual(cols.map((c) => Math.round(c.share)), [71, 19, 10]);
  assert.equal(cols[0].hex.slice(0, 4), "#101");
  assert.equal(cols[1].hex, "#10b981");
});

test("the kinds of animation, in the card's words", () => {
  assert.deepEqual(animationKinds({ revealedOnScroll: 29, cssAnimations: ["spin", "shimmer"], canvases: 0, videos: 0, ongoingChangedPct: 0 }), [
    "parts appear as you scroll",
    "a spinning effect",
    "a shimmer effect",
  ]);
  assert.deepEqual(animationKinds({ revealedOnScroll: 2, cssAnimations: ["rise-in"] }), ["text rises in as the page opens"]);
  assert.deepEqual(animationKinds({ cssAnimations: ["scroll"], canvases: 1, videos: 1, ongoingChangedPct: 47.8 }), ["a drawn animation", "video", "keeps moving while you watch"]);
  assert.deepEqual(animationKinds(null), []);
});

test("follows the device: by the colour behind the page, else by the dark mode check on a screen that holds still", () => {
  const page = { blocks: [], motion: {} };
  assert.equal(designOf({ page, pageBg: "#ffffff", pageBgDark: "#111111", darkShift: false, ongoing: 0 }).followsSystem, true);
  assert.equal(designOf({ page, pageBg: "#ffffff", pageBgDark: "#fefefe", darkShift: true, ongoing: 0 }).followsSystem, false);
  // A picture hides the colour: the dark mode check tells, unless the screen keeps moving.
  assert.equal(designOf({ page, pageBg: null, pageBgDark: null, darkShift: true, ongoing: 0 }).followsSystem, true);
  assert.equal(designOf({ page, pageBg: null, pageBgDark: null, darkShift: false, ongoing: 0.004 }).followsSystem, false);
  assert.equal(designOf({ page, pageBg: null, pageBgDark: null, darkShift: true, ongoing: 0.3 }).followsSystem, null);
  assert.equal(designOf({ page, pageBg: null, pageBgDark: null }).followsSystem, null);
});

test("a new reading replaces a stored one; one that failed keeps the stored measured one", () => {
  const measured = { v: DESIGN_VERSION, state: "measured", at: "2026-11-20T00:00:00.000Z" };
  const failed = { v: DESIGN_VERSION, state: "not-measured", reason: "x", at: "2026-11-29T00:00:00.000Z" };
  assert.deepEqual(withDesign(measured, failed), measured);
  assert.deepEqual(withDesign(failed, measured), measured);
  assert.deepEqual(withDesign(null, failed), failed);
  assert.deepEqual(withDesign({ ...measured, v: 99 }, failed), failed, "another version is not kept");
});

test("the reading moves nothing that grades or ranks: the code checks, the prompt's fact lines and the points are the same with it", () => {
  const now = new Date("2026-11-29T00:00:00Z");
  const base = { v: 4, resume: true, github: false, contact: true, own_domain: true, footer_year: 2026, template: false, motion: false, internal_pages: 3, sections: 2, signals: { score: 5 }, project_links: { checked: 4, ok: 3, broken: 1, blocked: 0 } };
  const design = designOf({
    page: { blocks: [{ text: "x", px: 16, weight: 400, fg: [200, 200, 200, 1], fade: 1, layers: [] }], toggle: "Toggle theme", motion: { cssAnimations: ["spin"], canvases: 1 } },
    colours: [{ hex: "#ffffff", share: 90 }],
    pageBg: "#ffffff",
    pageBgDark: "#000000",
    ongoing: 0.5,
    at: now,
  });
  const withIt = { ...base, design };
  assert.deepEqual(codeChecks(withIt, now), codeChecks(base, now));
  assert.equal(checksScore(codeChecks(withIt, now)), checksScore(codeChecks(base, now)));
  assert.deepEqual(factLines(withIt, now), factLines(base, now));
  // The whole grading request (the prompt, the facts lines, the settings) is the same.
  const request = (facts) => buildRubricRequest({ name: "Jane Doe", url: "https://jane.invalid/", pageText: "Jane Doe, backend engineer.", facts, image: null, now });
  assert.deepEqual(request(withIt), request(base));
  const grade = (facts) => ({ facts, checks: codeChecks(facts, now) });
  assert.deepEqual(checkShares({ grade: grade(withIt), year: 2026 }), checkShares({ grade: grade(base), year: 2026 }));
  const a = checksReading(null, JSON.stringify(withIt), { now });
  const b = checksReading(null, JSON.stringify(base), { now });
  assert.deepEqual([a.checks, a.checks_score], [b.checks, b.checks_score]);
});
