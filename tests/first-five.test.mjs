// The first five seconds (pipeline/first-five.mjs): the reading of the first
// screen five seconds after the page starts loading, on fixture pages in
// headless Chromium, and the pure rules that turn readings into the stored
// facts.first_five (name, a way to reach the person or see the work, still on
// an intro). Every outbound link points at .invalid hosts.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { chromium } from "playwright";
import sharp from "sharp";
import {
  FIRST_FIVE_PICTURES,
  FIRST_FIVE_VERSION,
  MOBILE,
  MOBILE_APPLIED,
  PICTURE_GAP_MS,
  attachPictures,
  isBlankPicture,
  mainMoment,
  pictureOfFrame,
  watchScreen,
  pictureFiles,
  picturesNotStored,
  sameMoment,
  stalePictures,
  firstFiveOf,
  introAt5,
  nameOnScreen,
  readAtFive,
  readMobileFirstFive,
  readNow,
  screenReading,
  wayOnScreen,
  withFirstFive,
} from "../pipeline/first-five.mjs";
import { checksScore, codeChecks, factLines } from "../pipeline/rubric.mjs";
import { deleteFiles, storeFiles } from "../pipeline/shot-store.mjs";
import { checkShares } from "../lib/check-points.mjs";
import { checksReading } from "../lib/fresh-facts.mjs";

const PROSE = `<p>${"I build payment systems and developer tools that stay up at three in the morning. ".repeat(3)}</p>`;
const SITE = `<header style="display:flex;gap:16px;font-size:14px"><a href="/">JD</a><a href="#projects">Projects</a><a href="#about">About</a></header>
<h1 style="font-size:56px;margin:24px 0 8px">Jane Doe</h1><h2 style="font-size:22px">Backend engineer</h2>${PROSE}`;

const pages = {
  // The name in a big heading, a contact link below the fold only; a "visually hidden" skip link in a bigger font,
  // and a slide outside its carousel's frame, neither of which a visitor sees.
  "/named": `<!doctype html><title>Jane Doe</title><body style="font:16px system-ui;margin:0;padding:16px">
    <a href="#main" style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;font-size:72px">Skip to main content</a>
    <div style="position:absolute;right:0;top:300px;width:300px;height:100px;overflow:hidden"><div style="transform:translateX(320px);font-size:80px">Contact me</div></div>${SITE}
    <div style="height:3000px"></div><a href="mailto:jane@mail.invalid">Email me</a></body>`,
  // An intro that holds the screen for 8 seconds, then the site.
  "/intro8": `<!doctype html><title>Jane Doe</title><body style="font:16px system-ui;margin:0;padding:16px"><div id=intro style="font-size:40px">Loading 0%</div><div id=site hidden>${SITE}</div><script>
    let p = 0; const t = setInterval(() => { p = Math.min(99, p + 7); intro.textContent = "Loading " + p + "%"; }, 400);
    setTimeout(() => { clearInterval(t); intro.remove(); site.hidden = false; }, 8000);</script></body>`,
  // Nothing readable: a spinner, and the text drawn transparent until a reveal that never runs.
  "/nothing": `<!doctype html><title>Jane Doe</title><body style="margin:0"><div style="width:60px;height:60px;border-radius:50%;border:6px solid #888;margin:40vh auto"></div>
    <h1 style="color:rgba(0,0,0,0);font-size:48px">Jane Doe</h1></body>`,
  // A contact link on the first screen.
  "/contact": `<!doctype html><title>Jane Doe</title><body style="font:16px system-ui;margin:0;padding:16px"><h1 style="font-size:48px">Hi, I'm Jane</h1>
    <p>Backend engineer.</p><p><a href="https://social.invalid/in/jane" style="font-size:14px">Get in touch</a></p></body>`,
  // A dark intro that holds the screen for 8 seconds, then a white site.
  "/dark-intro8": `<!doctype html><title>Jane Doe</title><body style="font:16px system-ui;margin:0;padding:16px;background:#000;color:#eee"><div id=intro style="font-size:40px">Loading</div><div id=site hidden>${SITE}</div><script>
    setTimeout(() => { intro.remove(); document.body.style.background = "#fff"; document.body.style.color = "#111"; site.hidden = false; }, 8000);</script></body>`,
  // A dark screen that turns white at 3 seconds: read and pictured at five seconds, both after the change.
  "/white-at3": `<!doctype html><title>Jane Doe</title><body style="font:16px system-ui;margin:0;padding:16px;background:#000;color:#000"><div id=site hidden>${SITE}</div><script>
    setTimeout(() => { document.body.style.background = "#fff"; document.body.style.color = "#111"; site.hidden = false; }, 3000);</script></body>`,
  // A small line at once; the main content (a big block of text) only at 6.5 seconds.
  "/late-main": `<!doctype html><title>Jane Doe</title><body style="font:16px system-ui;margin:0;padding:16px"><p style="font-size:12px">Jane Doe</p><div id=main></div><script>
    setTimeout(() => { main.innerHTML = ${JSON.stringify(SITE)}; }, 6500);</script></body>`,
  // A page still busy loading: red, green at 0.3 s, then its main thread is taken for 3 seconds from 0.6 s, and it ends blue.
  "/busy": `<!doctype html><title>Jane Doe</title><body style="margin:0;background:#f00"><h1 id=h></h1><script>
    setTimeout(() => { document.body.style.background = "#0f0"; }, 300);
    setTimeout(() => { const t = Date.now(); while (Date.now() - t < 3000) {} document.body.style.background = "#00f"; h.textContent = "Jane Doe"; }, 600);</script></body>`,
  // A site that loads slowly: the document answers after 6 seconds.
  "/slow": "slow",
  // A site whose protection answers every visit but the first with a bot check.
  "/challenge": "challenge",
};

let server;
let browser;
let base;
const visits = {};

before(async () => {
  server = http.createServer((req, res) => {
    const html = { "content-type": "text/html" };
    const p = req.url;
    visits[p] = (visits[p] ?? 0) + 1;
    if (p === "/slow") return void setTimeout(() => res.writeHead(200, html).end(`<!doctype html><body>${SITE}</body>`), 6000);
    if (p === "/challenge" && visits[p] > 1)
      return res.writeHead(403, { ...html, "cf-mitigated": "challenge" }).end("<!doctype html><title>Just a moment...</title><h1>Verifying you are human</h1>");
    if (p === "/challenge") return res.writeHead(200, html).end(`<!doctype html><body>${SITE}</body>`);
    res.writeHead(pages[p] ? 200 : 404, html).end(pages[p] ?? "not found");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
}, { timeout: 60000 });

after(async () => {
  await browser?.close();
  server?.close();
});

/**
 * The desktop reading of one page, as the capture makes it: at five seconds, then settled. "Settled" is `laterMs`
 * after the visit began and, when `settledWhen` (a page expression) is given, also once the page says it is true:
 * a page's own timers start when its script runs, which under load is well after the visit began, so a fixed
 * time alone can read the intro that is meant to be gone.
 */
async function desktopReading(p, { laterMs = 0, settledWhen = "", picture = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const cdp = picture ? await ctx.newCDPSession(page) : null;
  const startedAt = Date.now();
  const at5 = readAtFive(page, startedAt, { cdp }).then((r) => ({ ...r, status: 200, cfMitigated: "" }));
  await page.goto(`${base}${p}`, { waitUntil: "load" }).catch(() => {});
  const five = await at5;
  if (laterMs) await page.waitForTimeout(Math.max(0, startedAt + laterMs - Date.now()));
  if (settledWhen) await page.waitForFunction(settledWhen, null, { timeout: 20000 });
  const later = await readNow(page, startedAt);
  await ctx.close();
  return { five, later };
}

test("a name in a big heading is the biggest text, and the name is seen", { timeout: 30000 }, async () => {
  const { five, later } = await desktopReading("/named");
  assert.ok(five.atMs >= 5000 && five.atMs < 7000, `read at ${five.atMs} ms`);
  const r = screenReading(five.raw, { name: "Jane Doe", atMs: five.atMs });
  assert.equal(r.biggest, "Jane Doe");
  assert.equal(r.nameHit, "jane");
  assert.ok(r.words >= 20, `words ${r.words}`);
  // The projects link is on the first screen; the email link is far below it, and the logo goes to the page itself.
  assert.deepEqual([r.way, r.wayKind], ["Projects", "work"]);
  const ff = firstFiveOf({ desktopAt5: five, desktopLater: later, mobile: { error: "not made in this test" }, name: "Jane Doe", viewport: { width: 1440, height: 900 } });
  assert.equal(ff.desktop.state, "measured");
  assert.equal(ff.desktop.intro, false);
  assert.equal(ff.desktop.applied, "1440x900 at 1x; no throttling");
});

test("an intro that holds the screen for 8 seconds is still an intro at five seconds", { timeout: 30000 }, async () => {
  const { five, later } = await desktopReading("/intro8", { laterMs: 9000, settledWhen: '!document.getElementById("intro") && !document.getElementById("site").hidden' });
  const r = screenReading(five.raw, { name: "Jane Doe", atMs: five.atMs });
  assert.match(String(r.biggest), /^Loading \d+%$/);
  assert.equal(r.nameHit, null);
  assert.equal(r.way, null);
  const ff = firstFiveOf({ desktopAt5: five, desktopLater: later, mobile: { error: "x" }, name: "Jane Doe", viewport: { width: 1440, height: 900 } });
  assert.equal(ff.desktop.later.biggest, "Jane Doe");
  assert.equal(ff.desktop.intro, true);
});

test("a page with nothing readable reads as nothing, and is still loading", { timeout: 30000 }, async () => {
  const { five } = await desktopReading("/nothing");
  const r = screenReading(five.raw, { name: "Jane Doe", atMs: five.atMs });
  assert.deepEqual([r.biggest, r.nameHit, r.way, r.words], [null, null, null, 0], JSON.stringify(five.raw));
  // The site has words once settled (here: the capture's other view), so a blank screen at five seconds is still loading.
  assert.equal(introAt5(r, null, 40), true);
  // A page that never shows a word in any view (a canvas site) is not called an intro.
  assert.equal(introAt5(r, { words: 0, biggest: null }, 0), false);
});

test("a contact link on the first screen is a way to reach the person", { timeout: 30000 }, async () => {
  const { five } = await desktopReading("/contact");
  const r = screenReading(five.raw, { name: "Jane Doe" });
  assert.deepEqual([r.way, r.wayKind], ["Get in touch", "contact"]);
  assert.equal(r.biggest, "Hi, I'm Jane");
  assert.equal(r.nameHit, "jane");
});

test("the phone's reading is a throttled visit of its own, read at five seconds", { timeout: 30000 }, async () => {
  const m = await readMobileFirstFive(browser, `${base}/contact`, { name: "Jane Doe", userAgent: "Mozilla/5.0 Chrome/141.0.0.0" });
  assert.equal(m.error, undefined, m.error);
  assert.ok(m.at5.atMs >= 5000, `read at ${m.at5.atMs}`);
  assert.equal(m.at5.biggest, "Hi, I'm Jane");
  assert.deepEqual([m.at5.way, m.at5.wayKind], ["Get in touch", "contact"]);
});

test("a site that has not answered by five seconds is a blank screen, not a failure", { timeout: 30000 }, async () => {
  const m = await readMobileFirstFive(browser, `${base}/slow`, { name: "Jane Doe" });
  assert.equal(m.error, undefined, m.error);
  assert.deepEqual([m.at5.biggest, m.at5.words], [null, 0]);
  // Its picture is the blank screen a visitor was looking at: taken, stored, and said to be blank.
  assert.ok(m.pictures.at5.image, JSON.stringify(m.pictures.at5));
  assert.equal(await isBlankPicture(m.pictures.at5.image), true);
  const { firstFive, files } = await attachPictures(firstFiveOf({ desktopAt5: { error: "x" }, mobile: m, viewport: { width: 1440, height: 900 } }), { mobile: m, v: "abc0" });
  assert.deepEqual(firstFive.mobile.at5.picture, { file: "abc0/five-phone.avif", atMs: m.pictures.at5.atMs, bytes: files["abc0/five-phone.avif"].length, blank: true });
});

test("a second visit answered with a bot check is not measured, with the reason", { timeout: 30000 }, async () => {
  await (await fetch(`${base}/challenge`)).text();
  const m = await readMobileFirstFive(browser, `${base}/challenge`, { name: "Jane Doe" });
  assert.match(String(m.error), /HTTP 403 \(challenge\)/);
  const ff = firstFiveOf({ desktopAt5: { error: "x" }, mobile: m, name: "Jane Doe", viewport: { width: 1440, height: 900 } });
  assert.deepEqual([ff.mobile.state, ff.mobile.applied], ["not-measured", MOBILE_APPLIED]);
  assert.match(ff.mobile.reason, /HTTP 403/);
});

// ---------------------------------------------------------------- pure rules

test("a name is found by its parts, as whole words, without accents, never by a particle", () => {
  assert.equal(nameOnScreen("Prarit Sidana", "PS PORTFOLIO Prarit Sidana"), "prarit");
  assert.equal(nameOnScreen("José Álvarez", "Hola, soy Jose"), "jose");
  assert.equal(nameOnScreen("Delba de Oliveira", "Portfolio by de facto"), null);
  assert.equal(nameOnScreen("Ann Lee", "Annual report"), null);
  assert.equal(nameOnScreen("Ann Lee", "Hi, I am Ann."), "ann");
  assert.equal(nameOnScreen("山田 太郎", "こんにちは 山田です"), "山田");
  assert.equal(nameOnScreen("", "anything"), null);
});

test("a way is a contact or a work link; a logo back to the page is neither", () => {
  const here = "https://jane.invalid/";
  assert.equal(wayOnScreen([{ text: "JD Jane Doe Portfolio", href: "https://jane.invalid/" }], here), null);
  assert.deepEqual(wayOnScreen([{ text: "", href: "mailto:jane@mail.invalid" }], here), { text: "jane@mail.invalid", kind: "contact" });
  assert.deepEqual(wayOnScreen([{ text: "Let's talk", href: "https://jane.invalid/#talk" }], here), { text: "Let's talk", kind: "contact" });
  assert.deepEqual(wayOnScreen([{ text: "Explore my work", href: "https://jane.invalid/#x" }], here), { text: "Explore my work", kind: "work" });
  assert.deepEqual(wayOnScreen([{ text: "", href: "https://github.invalid/jane" }, { text: "Blog", href: "/blog" }], here), null);
  assert.deepEqual(wayOnScreen([{ text: "Code", href: "https://github.com/jane" }], here), { text: "Code", kind: "work" });
  assert.equal(wayOnScreen([{ text: "Home", href: "/" }, { text: "Blog", href: "/blog" }], here), null);
});

test("intro: under half of the settled screen and under 20 words, or nothing at all on a site with words", () => {
  assert.equal(introAt5({ words: 5, biggest: "Home About Projects Resume Contact" }, { words: 21, biggest: "Hey, I'm Abhishek" }), true);
  assert.equal(introAt5({ words: 52, biggest: "Prarit Sidana" }, { words: 52, biggest: "Prarit Sidana" }), false);
  // A sparse page that looks the same later is not an intro.
  assert.equal(introAt5({ words: 8, biggest: "Jane Doe" }, { words: 9, biggest: "Jane Doe" }), false);
  assert.equal(introAt5({ words: 0, biggest: null }, { words: 31, biggest: "Abhishek" }), true);
  assert.equal(introAt5(null, null), null);
});

test("a new capture's reading replaces a stored one; a view it could not measure keeps the stored measured one", () => {
  const measured = (w) => ({ state: "measured", at: "2026-11-20T00:00:00.000Z", applied: "x", at5: { words: w }, later: null, intro: false });
  const failed = { state: "not-measured", reason: "the second visit was answered with HTTP 403", at: "2026-11-27T00:00:00.000Z", applied: "x" };
  const prev = { v: FIRST_FIVE_VERSION, mobile: measured(10), desktop: measured(20) };
  const merged = withFirstFive(prev, { v: FIRST_FIVE_VERSION, mobile: failed, desktop: measured(30) });
  assert.deepEqual(merged.mobile, measured(10));
  assert.deepEqual(merged.desktop, measured(30));
  assert.deepEqual(withFirstFive(null, { v: FIRST_FIVE_VERSION, mobile: failed, desktop: failed }).mobile, failed);
  // A stored reading of another version is not kept.
  assert.deepEqual(withFirstFive({ v: 99, mobile: measured(1) }, { mobile: failed, desktop: failed }).mobile, failed);
});

test("the reading moves nothing that grades or ranks: the code checks, the prompt's fact lines and the points are the same with it", () => {
  const now = new Date("2026-11-27T00:00:00Z");
  const base = { v: 4, resume: true, github: false, contact: true, own_domain: true, footer_year: 2026, template: false, motion: false, internal_pages: 3, sections: 2, signals: { score: 5 }, project_links: { checked: 4, ok: 3, broken: 1, blocked: 0 } };
  const intro = { state: "measured", at: now.toISOString(), applied: "x", at5: { biggest: null, nameHit: null, way: null, words: 0 }, later: null, intro: true };
  const withIt = { ...base, first_five: { v: FIRST_FIVE_VERSION, mobile: intro, desktop: intro } };
  assert.deepEqual(codeChecks(withIt, now), codeChecks(base, now));
  assert.equal(checksScore(codeChecks(withIt, now)), checksScore(codeChecks(base, now)));
  assert.deepEqual(factLines(withIt, now), factLines(base, now));
  const grade = (facts) => ({ facts, checks: codeChecks(facts, now) });
  assert.deepEqual(checkShares({ grade: grade(withIt), year: 2026 }), checkShares({ grade: grade(base), year: 2026 }));
  const a = checksReading(null, JSON.stringify(withIt), { now });
  const b = checksReading(null, JSON.stringify(base), { now });
  assert.deepEqual([a.checks, a.checks_score], [b.checks, b.checks_score]);
});

test("a desktop reading made while a bot check or an error page showed is not measured", () => {
  const ff = firstFiveOf({
    desktopAt5: { raw: { words: 9, biggest: "Verifying you are human", text: "Verifying you are human", controls: [] }, atMs: 5001, status: 403, cfMitigated: "challenge" },
    mobile: { error: "x" },
    viewport: { width: 1440, height: 900 },
  });
  assert.equal(ff.desktop.state, "not-measured");
  assert.match(ff.desktop.reason, /HTTP 403/);
});

// ---------------------------------------------------------------- pictures

/** The mean brightness (0 to 255) of a picture. */
const brightness = async (img) => {
  const { channels } = await sharp(img).stats();
  return (channels[0].mean + channels[1].mean + channels[2].mean) / 3;
};

/** The mean of each colour channel of a picture, rounded: [r, g, b]. */
const colour = async (img) => (await sharp(img).removeAlpha().stats()).channels.map((c) => Math.round(c.mean));

const b64 = (s) => Buffer.from(s).toString("base64");

/**
 * A CDP session whose screen can be watched. Each screencast started hands over the frame `frame()` gives,
 * `delayMs` after it is asked for, as Chrome's compositor does (`delayMs` null: it has none to give);
 * `push(frame)` is a change of the screen. `calls` are the methods sent (the frames' acknowledgements left out),
 * `listeners` who is listening.
 */
function fakeCdp({ frame = () => ({ data: b64("frame") }), delayMs = 0 } = {}) {
  const listeners = new Set();
  const calls = [];
  const push = (f) => [...listeners].forEach((fn) => fn(f));
  return {
    calls,
    listeners,
    push,
    on: (_name, fn) => listeners.add(fn),
    off: (_name, fn) => listeners.delete(fn),
    send: async (method) => {
      if (method !== "Page.screencastFrameAck") calls.push(method);
      if (method === "Page.startScreencast" && delayMs != null) setTimeout(() => push(frame()), delayMs);
      return {};
    },
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("a picture does not wait for a page that is busy loading: it is the frame on screen, in milliseconds", { timeout: 30000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  const startedAt = Date.now();
  const screen = watchScreen(cdp, startedAt);
  await screen.ready;
  await page.goto(`${base}/busy`, { waitUntil: "commit" });
  // 1.5 s in, the page's main thread is taken until about 3.6 s. The screen shows green.
  await sleep(Math.max(0, startedAt + 1500 - Date.now()));
  const asked = Date.now();
  const answered = page.evaluate(() => 1).then(() => Date.now() - asked);
  const picture = await screen.picture();
  const took = Date.now() - asked;
  assert.ok(picture.image, JSON.stringify(picture));
  assert.ok(took < 600, `the picture took ${took} ms`);
  const [red, green, blue] = await colour(picture.image);
  assert.ok(red < 20 && green > 235 && blue < 20, `what the screen showed while the page was busy: ${[red, green, blue]}`);
  assert.ok(Math.abs(picture.atMs - (asked - startedAt)) < 600, `the frame's own time, ${picture.atMs}, is when it was asked for`);
  // The page itself answered only when its main thread was free again, as a CDP screenshot would have.
  assert.ok((await answered) > 1000, "the page was busy");
  await screen.stop();
  // A reading the busy page answers late is pictured when it answers: both are of the screen after the busy stretch.
  await page.goto("about:blank");
  const again = Date.now();
  const five = readAtFive(page, again, { atMs: 2000, lateMs: 6000, cdp });
  await page.goto(`${base}/busy`, { waitUntil: "commit" });
  const r = await five;
  assert.ok(r.atMs > 2500, `answered at ${r.atMs} ${r.error ?? ""}`);
  assert.equal(r.raw.text, "Jane Doe");
  assert.ok(Math.abs(r.picture.atMs - r.atMs) < 500, `${r.picture.atMs} against ${r.atMs}`);
  assert.ok((await colour(r.picture.image))[2] > 200, "the picture shows what the reading read");
  await ctx.close();
});

test("the picture of a moment is the last frame the screen had been given: one from before stands, a later one is never used, none is a blank screen", async () => {
  // The choice itself: the frame's own time; no frame is a blank screen at the moment's time.
  assert.deepEqual(pictureOfFrame({ data: b64("at 3 s"), atMs: 3012.4 }, 5019), { image: Buffer.from("at 3 s"), atMs: 3012 });
  assert.deepEqual(pictureOfFrame(null, 5019.3), { blank: true, atMs: 5019 });
  const startedAt = Date.now() - 5000;
  const frameAt = (name, agoMs = 0) => ({ data: b64(name), metadata: { timestamp: (Date.now() - agoMs) / 1000 }, sessionId: 1 });

  // The compositor has no frame of the moment to give (a new document has the page and has drawn nothing):
  // the frame the screen was given before stands, with its own time, which is before the moment.
  const held = fakeCdp({ delayMs: null });
  const screen = watchScreen(held, startedAt, { freshMs: 40 });
  await screen.ready;
  held.push(frameAt("before", 400));
  const moment = Date.now() - startedAt;
  const waiting = screen.picture();
  // A frame that comes after the wait for this moment's frame is over is never used for this picture.
  setTimeout(() => held.push(frameAt("late")), 90);
  const before = await waiting;
  assert.equal(String(before.image), "before");
  assert.ok(before.atMs < moment && before.atMs > moment - 600, `${before.atMs} against ${moment}`);
  await sleep(100);
  assert.equal(String(before.image), "before");
  // By the next moment it is the last frame the screen was given.
  assert.equal(String((await screen.picture()).image), "late");
  // Ended: the screencast is stopped and nobody is left listening.
  await screen.stop();
  assert.deepEqual([held.calls.at(-1), held.listeners.size], ["Page.stopScreencast", 0]);
  // Asked again after that, it starts nothing: the last frame it was given is all it has.
  const sent = held.calls.length;
  assert.equal(String((await screen.picture()).image), "late");
  assert.equal(held.calls.length, sent);

  // No frame at all, ever: nothing was drawn, a blank screen, said so and not an error.
  const nothing = watchScreen(fakeCdp({ delayMs: null }), startedAt, { freshMs: 20 });
  const blank = await nothing.picture();
  assert.deepEqual([blank.blank, blank.image, blank.error], [true, undefined, undefined]);
  assert.ok(blank.atMs >= 5000 && blank.atMs < 5600, `at ${blank.atMs}`);

  // The usual case: asked for the frame it is showing, the compositor hands it over at once, with its own time.
  let n = 0;
  const cdp = fakeCdp({ frame: () => ({ data: b64(`frame ${++n}`), metadata: { timestamp: (startedAt + 5012) / 1000 } }) });
  const live = watchScreen(cdp, startedAt);
  await live.ready;
  await sleep(10);
  // Two pictures asked for at once are taken one after the other, each with a frame of its own moment.
  const [a, b] = await Promise.all([live.picture(), live.picture()]);
  assert.deepEqual([String(a.image), a.atMs, String(b.image)], ["frame 2", 5012, "frame 3"]);
  assert.deepEqual(cdp.calls, ["Page.startScreencast", "Page.stopScreencast", "Page.startScreencast", "Page.stopScreencast", "Page.startScreencast"]);
  // A frame with no time of its own, or one that is no time near now: when it came.
  for (const metadata of [undefined, { timestamp: 12 }]) {
    const untimed = await watchScreen(fakeCdp({ frame: () => ({ data: b64("x"), metadata }) }), startedAt).picture();
    assert.ok(untimed.atMs >= 5000 && untimed.atMs < 5600, `at ${untimed.atMs}`);
  }

  // A screen that cannot be watched says so, and throws nothing; once it can be, the pictures come.
  let refusals = Infinity;
  const flaky = fakeCdp();
  const send = flaky.send;
  flaky.send = async (method) => (method === "Page.startScreencast" && refusals-- > 0 ? Promise.reject(new Error("Not attached to an active page")) : send(method));
  const shaky = watchScreen(flaky, startedAt, { freshMs: 20 });
  assert.match((await shaky.picture()).error, /^the picture could not be taken \(Not attached to an active page\)$/);
  refusals = 0;
  assert.equal(String((await shaky.picture()).image), "frame");
  // Refused once, as the page changes hands: asked once more a moment later, and the frame comes.
  refusals = 1;
  n = 0;
  const handover = fakeCdp({ frame: () => ({ data: b64(`frame ${++n}`) }) });
  const sendOver = handover.send;
  const steady = watchScreen(handover, startedAt);
  await steady.ready;
  await sleep(10);
  handover.send = async (method) => (method === "Page.startScreencast" && refusals-- > 0 ? Promise.reject(new Error("Not attached to an active page")) : sendOver(method));
  assert.equal(String((await steady.picture()).image), "frame 2");
});

test("a blank screen is one flat colour; a screen with anything drawn on it is not", async () => {
  const flat = (background) => sharp({ create: { width: 412, height: 823, channels: 3, background } }).png().toBuffer();
  assert.equal(await isBlankPicture(await flat("#fff")), true);
  assert.equal(await isBlankPicture(await flat("#0b1020")), true);
  const dot = await sharp(await flat("#fff")).composite([{ input: await sharp({ create: { width: 6, height: 6, channels: 3, background: "#888" } }).png().toBuffer(), left: 200, top: 400 }]).png().toBuffer();
  assert.equal(await isBlankPicture(dot), false, "a spinner's dot is something on the screen");
});

test("the desktop picture is taken in the same instant as its five-second reading, and shows what it read", { timeout: 30000 }, async () => {
  // Still on a dark intro at five seconds: the reading says so, and so does the picture.
  const intro = await desktopReading("/dark-intro8", { picture: true });
  assert.equal(screenReading(intro.five.raw, { name: "Jane Doe" }).biggest, "Loading");
  assert.ok(intro.five.picture.image, JSON.stringify(intro.five.picture));
  assert.ok(intro.five.picture.atMs >= 5000, `pictured at ${intro.five.picture.atMs}`);
  assert.ok(Math.abs(intro.five.picture.atMs - intro.five.atMs) <= PICTURE_GAP_MS, `${intro.five.picture.atMs} against ${intro.five.atMs}`);
  assert.ok((await brightness(intro.five.picture.image)) < 60, "a dark picture");
  // The site appeared at three seconds: read and pictured at five, both show it.
  const site = await desktopReading("/white-at3", { picture: true });
  assert.equal(screenReading(site.five.raw, { name: "Jane Doe" }).biggest, "Jane Doe");
  assert.ok((await brightness(site.five.picture.image)) > 200, "a white picture");
  const meta = await sharp(site.five.picture.image).metadata();
  assert.deepEqual([meta.width, meta.height], [1440, 900], "the viewport only");
});

test("the phone's visit pictures its five-second reading and the moment its main content settled", { timeout: 40000 }, async () => {
  const m = await readMobileFirstFive(browser, `${base}/late-main`, { name: "Jane Doe" });
  assert.equal(m.error, undefined, m.error);
  // At five seconds only the small line: read and pictured.
  assert.equal(m.at5.biggest, "Jane Doe");
  assert.ok(m.at5.words < 5, `words ${m.at5.words}`);
  assert.ok(Math.abs(m.pictures.at5.atMs - m.at5.atMs) <= PICTURE_GAP_MS);
  const shot = await sharp(m.pictures.at5.image).metadata();
  // The viewport only (Chrome may give it in CSS or in device pixels).
  assert.ok([412, 721].includes(shot.width) && Math.abs(shot.height / shot.width - 823 / 412) < 0.01, `${shot.width} x ${shot.height}`);
  // The main content came at 6.5 s, after a quiet first paint: the visit went on to its end, and the
  // last Largest Contentful Paint is the main content, pictured as soon as it was seen.
  assert.ok(m.main.lcpMs >= 6500 && m.main.lcpMs < 9000, JSON.stringify(m.main));
  assert.equal(m.main.settled, true);
  assert.equal(m.main.sameAsAt5, undefined);
  assert.ok(m.pictures.main.atMs >= m.main.lcpMs && m.pictures.main.atMs < m.main.lcpMs + 1500, JSON.stringify([m.main, m.pictures.main.atMs]));
  // Stored as small AVIFs, the phone at 412 wide (1x), with their names and times.
  const ff = firstFiveOf({ desktopAt5: { error: "x" }, mobile: m, name: "Jane Doe", viewport: { width: 1440, height: 900 } });
  const { firstFive, files } = await attachPictures(ff, { mobile: m, v: "abc1" });
  assert.deepEqual(Object.keys(files).sort(), ["abc1/five-phone-main.avif", "abc1/five-phone.avif"]);
  assert.deepEqual(firstFive.mobile.at5.picture, { file: "abc1/five-phone.avif", atMs: m.pictures.at5.atMs, bytes: files["abc1/five-phone.avif"].length });
  assert.equal(firstFive.mobile.main.picture.file, "abc1/five-phone-main.avif");
  assert.equal(firstFive.mobile.main.lcpMs, m.main.lcpMs);
  const avif = await sharp(files["abc1/five-phone.avif"]).metadata();
  assert.deepEqual([avif.format, avif.width, avif.height], ["heif", 412, 823]);
  assert.ok((await brightness(files["abc1/five-phone.avif"])) > (await brightness(files["abc1/five-phone-main.avif"])), "the main content added text");
});

test("a page whose main content was already painted at five seconds keeps one picture for both moments", { timeout: 30000 }, async () => {
  const m = await readMobileFirstFive(browser, `${base}/contact`, { name: "Jane Doe" });
  assert.equal(m.error, undefined, m.error);
  assert.equal(m.main.sameAsAt5, true, JSON.stringify(m.main));
  assert.ok(m.main.lcpMs < m.at5.atMs);
  assert.equal(m.pictures.main, m.pictures.at5);
  const { firstFive, files } = await attachPictures(firstFiveOf({ desktopAt5: { error: "x" }, mobile: m, viewport: { width: 1440, height: 900 } }), { mobile: m, v: "abc2" });
  assert.deepEqual(Object.keys(files), ["abc2/five-phone.avif"]);
  assert.equal(firstFive.mobile.main.picture.file, firstFive.mobile.at5.picture.file);
});

test("mainMoment: each new paint is pictured as it comes, the last one is kept; none by the end is said", async () => {
  const startedAt = Date.now() - 5000;
  const none = await mainMoment({ lcp: { latest: () => null }, screen: null, startedAt, endAt: Date.now() + 50, pollMs: 10 });
  assert.match(none.main.error, /^no main content was painted by/);
  assert.equal(none.picture, null);
  // Two paints after the five-second picture: each pictured when seen; the last is the main content.
  let shots = 0;
  const screen = { picture: async () => ({ image: Buffer.from(`shot ${++shots}`), atMs: Date.now() - startedAt }) };
  const entries = [{ lcpMs: 5600, seenAt: Date.now() + 20 }, { lcpMs: 6400, seenAt: Date.now() + 60 }];
  const lcp = { latest: () => entries.filter((e) => e.seenAt <= Date.now()).at(-1) ?? null };
  const at5Picture = { image: Buffer.from("at5"), atMs: 5000 };
  const two = await mainMoment({ lcp, screen, startedAt, endAt: Date.now() + 150, at5Picture, pollMs: 5, quietMs: 50 });
  assert.deepEqual([two.main.lcpMs, two.main.settled, two.main.sameAsAt5], [6400, true, undefined]);
  assert.equal(shots, 2, "one picture for each paint");
  assert.equal(String(two.picture.image), "shot 2");
  // A paint still fresh when the visit ends is not settled.
  const fresh = await mainMoment({ lcp: { latest: () => ({ lcpMs: 9000, seenAt: Date.now() }) }, screen, startedAt, endAt: Date.now() + 30, pollMs: 5 });
  assert.deepEqual([fresh.main.lcpMs, fresh.main.settled], [9000, false]);
  assert.ok(fresh.picture.image);
  // Nothing after the five-second picture: it stands for the main content.
  const early = { lcpMs: 1200, seenAt: startedAt + 1300 };
  const same = await mainMoment({ lcp: { latest: () => early }, screen, startedAt, endAt: Date.now() + 30, at5Picture, pollMs: 5 });
  assert.deepEqual([same.main.sameAsAt5, same.picture], [true, at5Picture]);
  // The five-second picture is a frame from 3 s that was still on screen, and the paint was seen at 4 s, before the
  // reading at 5 s: nothing came after the reading, so that picture stands for both moments, never a second one of the same screen.
  const heldFrame = { image: Buffer.from("at 3 s"), atMs: 3000 };
  const seenBefore = { lcpMs: 3000, seenAt: startedAt + 4000 };
  shots = 0;
  const held = await mainMoment({ lcp: { latest: () => seenBefore }, screen, startedAt, endAt: Date.now() + 30, at5Picture: heldFrame, at5AtMs: 5000, pollMs: 5 });
  assert.deepEqual([held.main.sameAsAt5, held.picture, shots], [true, heldFrame, 0]);
});

test("a picture from more than PICTURE_GAP_MS after its reading is not of the same moment, and is not kept; a frame from before it is", () => {
  assert.deepEqual(sameMoment({ image: Buffer.alloc(1), atMs: 5300 }, 5000), { image: Buffer.alloc(1), atMs: 5300 });
  assert.match(sameMoment({ image: Buffer.alloc(1), atMs: 6200 }, 5000).error, /^the picture came 1200 ms after the reading$/);
  // A frame from two seconds before the reading is what the screen was still showing; a blank screen is no failure.
  assert.deepEqual(sameMoment({ image: Buffer.alloc(1), atMs: 3000 }, 5000), { image: Buffer.alloc(1), atMs: 3000 });
  assert.deepEqual(sameMoment({ blank: true, atMs: 5001 }, 5000), { blank: true, atMs: 5001 });
  assert.deepEqual(sameMoment({ error: "gone" }, 5000), { error: "gone" });
  assert.deepEqual(sameMoment(null, 5000), { error: "no picture" });
});

test("pictures: only a measured view gets them; a failed one says why; not stored, the files go and the times stay", async () => {
  const png = await sharp({ create: { width: 1440, height: 900, channels: 3, background: "#fff" } }).png().toBuffer();
  const raw = { words: 3, biggest: "Jane Doe", text: "Jane Doe here", controls: [] };
  const desktopAt5 = { raw, atMs: 5004, status: 200, cfMitigated: "", picture: { image: png, atMs: 5012 } };
  const mobile = { at5: { atMs: 5010, biggest: "Jane", nameHit: "jane", way: null, wayKind: null, words: 1 }, main: { lcpMs: 7000, settled: true }, pictures: { at5: { error: "the picture could not be taken (x)" }, main: { image: png, atMs: 9100 } } };
  const ff = firstFiveOf({ desktopAt5, mobile, name: "Jane Doe", viewport: { width: 1440, height: 900 } });
  const { firstFive, files } = await attachPictures(ff, { desktopAt5, mobile, v: "v1" });
  assert.deepEqual(Object.keys(files).sort(), [`v1/${FIRST_FIVE_PICTURES.desktopAt5}`, `v1/${FIRST_FIVE_PICTURES.phoneMain}`]);
  assert.equal(firstFive.desktop.at5.picture.atMs, 5012);
  assert.deepEqual((await sharp(files["v1/five-desktop.avif"]).metadata()).width, 720);
  assert.deepEqual(firstFive.mobile.at5.picture, { error: "the picture could not be taken (x)" });
  assert.deepEqual(pictureFiles(firstFive).sort(), ["v1/five-desktop.avif", "v1/five-phone-main.avif"]);
  // A view that is not measured (a bot check showing) gets no picture, whatever was taken.
  const blocked = firstFiveOf({ desktopAt5: { ...desktopAt5, status: 403, cfMitigated: "challenge" }, mobile: { error: "x" }, viewport: { width: 1440, height: 900 } });
  const none = await attachPictures(blocked, { desktopAt5, mobile: null, v: "v2" });
  assert.deepEqual([Object.keys(none.files), none.firstFive.desktop.at5], [[], undefined]);
  // A screen that had been given no frame at all: a blank screen, said so, with no file to store.
  const unpainted = await attachPictures(ff, { desktopAt5: { ...desktopAt5, picture: { blank: true, atMs: 5004.2 } }, mobile, v: "v3" });
  assert.deepEqual(unpainted.firstFive.desktop.at5.picture, { blank: true, atMs: 5004 });
  assert.deepEqual(Object.keys(unpainted.files), ["v3/five-phone-main.avif"]);
  assert.deepEqual(picturesNotStored(unpainted.firstFive).desktop.at5.picture, { blank: true, atMs: 5004 });
  // Not stored: no file is named, the time and size stay.
  const unstored = picturesNotStored(firstFive, "no images bucket");
  assert.deepEqual(pictureFiles(unstored), []);
  assert.deepEqual(unstored.desktop.at5.picture, { atMs: 5012, bytes: files["v1/five-desktop.avif"].length, blank: true, notStored: true, reason: "no images bucket" });
  assert.deepEqual(unstored.mobile.at5.picture, { error: "the picture could not be taken (x)" });
});

test("pictures follow their view: a kept view keeps its pictures, a replaced one's are stale", () => {
  const view = (file, at = "2026-11-20T00:00:00.000Z") => ({ state: "measured", at, applied: "x", at5: { words: 1, picture: { file, atMs: 5000, bytes: 1 } }, later: null, intro: false });
  const failed = { state: "not-measured", reason: "HTTP 403", at: "2026-12-01T00:00:00.000Z", applied: "x" };
  const stored = { v: FIRST_FIVE_VERSION, mobile: { ...view("old/five-phone.avif"), main: { lcpMs: 1, settled: true, sameAsAt5: true, picture: { file: "old/five-phone.avif", atMs: 5000, bytes: 1 } } }, desktop: view("old/five-desktop.avif") };
  const next = { v: FIRST_FIVE_VERSION, mobile: failed, desktop: view("new/five-desktop.avif", "2026-12-01T00:00:00.000Z") };
  const merged = withFirstFive(stored, next);
  assert.equal(merged.mobile.at5.picture.file, "old/five-phone.avif");
  assert.equal(merged.tried, "2026-12-01T00:00:00.000Z");
  assert.deepEqual(stalePictures(stored, merged), ["old/five-desktop.avif"]);
  assert.deepEqual(stalePictures(null, merged), []);
  // A stored reading of another version is dropped, with its pictures.
  assert.deepEqual(stalePictures({ ...stored, v: 0 }, withFirstFive({ ...stored, v: 0 }, next)).sort(), ["old/five-desktop.avif", "old/five-phone.avif"]);
});

/** Lighthouse's benchmarkIndex of the machine, in the page (its page function computeBenchmarkIndex, replicated). */
function computeBenchmarkIndex() {
  function benchmarkIndexGC() {
    const start = Date.now();
    let iterations = 0;
    while (Date.now() - start < 500) {
      let s = "";
      for (let j = 0; j < 10000; j++) s += "a";
      if (s.length === 1) throw new Error("never");
      iterations++;
    }
    return Math.round(iterations / 10 / ((Date.now() - start) / 1000));
  }
  function benchmarkIndexNoGC() {
    const arrA = [];
    const arrB = [];
    for (let i = 0; i < 100000; i++) arrA[i] = arrB[i] = i;
    const start = Date.now();
    let iterations = 0;
    while (iterations % 10 !== 0 || Date.now() - start < 500) {
      const src = iterations % 2 === 0 ? arrA : arrB;
      const tgt = iterations % 2 === 0 ? arrB : arrA;
      for (let j = 0; j < src.length; j++) tgt[j] = src[j];
      iterations++;
    }
    return Math.round(iterations / 10 / ((Date.now() - start) / 1000));
  }
  return (benchmarkIndexGC() + benchmarkIndexNoGC()) / 2;
}

// Not a check: logs how fast this machine is (Lighthouse's benchmarkIndex), alone and under the mobile
// visit's CPU slowdown, so a CI run shows what a throttled phone page gets on a GitHub runner
// (Lighthouse's 4x is meant for a 1500-2000 desktop, to give a mid-tier phone).
test("the machine's speed, as Lighthouse's benchmarkIndex, alone and under the mobile slowdown (logged)", { timeout: 30000 }, async (t) => {
  const os = await import("node:os");
  const index = async (rate) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    if (rate > 1) await (await ctx.newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate });
    const v = await page.evaluate(computeBenchmarkIndex);
    await ctx.close();
    return v;
  };
  const alone = await index(1);
  const slowed = await index(MOBILE.cpuSlowdown);
  t.diagnostic(`benchmarkIndex ${alone} alone, ${slowed} at ${MOBILE.cpuSlowdown}x; ${os.cpus().length} x ${os.cpus()[0]?.model}; load ${os.loadavg().map((l) => l.toFixed(1)).join(" ")}`);
  console.log(`first-five benchmarkIndex: ${alone} alone, ${slowed} at ${MOBILE.cpuSlowdown}x (${os.cpus().length} x ${os.cpus()[0]?.model}, load ${os.loadavg()[0].toFixed(1)})`);
  assert.ok(alone > 0 && slowed > 0);
});

test("storeFiles and deleteFiles write only <v>/<name>.avif under a shot key, immutable", async () => {
  class PutObjectCommand { constructor(input) { this.input = input; } }
  class DeleteObjectsCommand { constructor(input) { this.input = input; } }
  const sent = [];
  const send = async (c) => (sent.push(c), {});
  const shotKey = "0123456789abcdef";
  const commands = { PutObjectCommand, DeleteObjectsCommand };
  assert.equal(await storeFiles({ send, commands, bucket: "b", shotKey, files: { "mj1/five-phone.avif": Buffer.alloc(3) } }), 1);
  assert.deepEqual(sent[0].input, { Bucket: "b", Key: `${shotKey}/mj1/five-phone.avif`, Body: Buffer.alloc(3), ContentType: "image/avif", CacheControl: "public, max-age=31536000, immutable" });
  await assert.rejects(storeFiles({ send, commands, bucket: "b", shotKey, files: { "../x/five-phone.avif": Buffer.alloc(1) } }), /not a version file/);
  await assert.rejects(storeFiles({ send, commands, bucket: "b", shotKey: "nope", files: {} }), /not a shot key/);
  assert.equal(await deleteFiles({ send, commands, bucket: "b", shotKey, files: ["mj1/five-phone.avif", "mj1/five-phone.avif"] }), 1);
  assert.deepEqual(sent[1].input.Delete.Objects, [{ Key: `${shotKey}/mj1/five-phone.avif` }]);
  assert.equal(await deleteFiles({ send, commands, bucket: "b", shotKey, files: [] }), 0);
  assert.equal(sent.length, 2, "nothing sent for nothing to delete");
});
