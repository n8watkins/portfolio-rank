// Browser tests for the home page (app/page.tsx), its hero card deck
// (components/home/Showcase.tsx, shown on /ui-kit with stand-in frames) and
// the visitor's own page (app/me/page.tsx), against the production build
// scripts/test-e2e.sh starts (TOOLS_ENABLED on; tests/retired-grader.test.mjs
// covers the redirects with production's switches).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:7691";
const games = process.env.GAMES_V2 === "true";
let browser;

before(async () => {
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(BASE + "/api/rank")).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
});

async function freshPage(width, height = 900, options = {}) {
  const context = await browser.newContext({ viewport: { width, height }, ...options });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && !/Failed to load resource|turnstile|challenges\.cloudflare/i.test(m.text()) && errors.push(m.text()));
  return { page, context, errors };
}

const caption = (deck) => deck.locator("p[aria-live]").locator("span.font-semibold").first().textContent();

test("the hero deck: one link in front, 44px controls, dots and a counter, pauses on hover", async () => {
  const { page, context, errors } = await freshPage(1440);
  await page.goto(BASE + "/ui-kit");
  const deck = page.getByRole("region", { name: "Top graded portfolios" });
  await deck.scrollIntoViewIfNeeded();

  // Only the front card is a link; the cards behind it are hidden from everyone.
  const links = deck.getByRole("link");
  assert.equal(await links.count(), 1);
  assert.equal(await links.first().getAttribute("aria-label"), "See the report for Ada");
  assert.equal(await deck.locator("div[aria-hidden=true].pointer-events-none").count(), 3);
  assert.equal(await caption(deck), "Ada");
  assert.match(await deck.textContent(), /1 of 4/);

  for (const name of ["Previous portfolio", "Pause the showcase", "Next portfolio"]) {
    const box = await deck.getByRole("button", { name }).boundingBox();
    // Rounded: layout can put a 44px box at 43.9998px (subpixel positions).
    assert.ok(Math.round(box.width) >= 44 && Math.round(box.height) >= 44, `${name}: ${JSON.stringify(box)}`);
  }

  // "See report" shows on hover of the front card.
  const label = links.first().getByText("See report →");
  assert.equal(await label.evaluate((el) => getComputedStyle(el).opacity), "0");
  await links.first().hover();
  await page.waitForFunction((el) => getComputedStyle(el).opacity === "1", await label.elementHandle());

  // Next, previous and the dots all move the front card, and the caption follows.
  await page.mouse.move(0, 0);
  await deck.getByRole("button", { name: "Next portfolio" }).click();
  assert.equal(await caption(deck), "Grace");
  await deck.getByRole("button", { name: "4: Margaret" }).click();
  assert.equal(await caption(deck), "Margaret");
  assert.equal(await deck.getByRole("button", { name: "4: Margaret" }).getAttribute("aria-current"), "true");
  await deck.getByRole("button", { name: "Previous portfolio" }).click();
  assert.equal(await caption(deck), "Linus");
  assert.equal(await deck.getByRole("link").getAttribute("aria-label"), "See the report for Linus");

  // Hovering holds it still past the 4.2s turn.
  await deck.hover();
  await page.waitForTimeout(5000);
  assert.equal(await caption(deck), "Linus");
  // Away from it, it turns on its own.
  await page.mouse.move(0, 0);
  await page.evaluate(() => document.activeElement?.blur());
  await page.waitForFunction((el) => el.querySelector("p[aria-live] span.font-semibold")?.textContent !== "Linus", await deck.elementHandle(), { timeout: 8000 });

  // The pause button stops it.
  await deck.getByRole("button", { name: "Pause the showcase" }).click();
  await page.mouse.move(0, 0);
  await page.evaluate(() => document.activeElement?.blur());
  const held = await caption(deck);
  await page.waitForTimeout(5000);
  assert.equal(await caption(deck), held);
  assert.ok(await deck.getByRole("button", { name: "Play the showcase" }).isVisible());
  assert.deepEqual(errors, []);
  await context.close();
});

test("under reduced motion the deck never turns on its own and has nothing to pause", async () => {
  const { page, context } = await freshPage(1440, 900, { reducedMotion: "reduce" });
  await page.goto(BASE + "/ui-kit");
  const deck = page.getByRole("region", { name: "Top graded portfolios" });
  await page.evaluate(() => document.activeElement?.blur());
  await page.waitForTimeout(5000);
  assert.equal(await caption(deck), "Ada");
  assert.equal(await deck.getByRole("button", { name: /Pause|Play/ }).isVisible(), false);
  await deck.getByRole("button", { name: "Next portfolio" }).click();
  assert.equal(await caption(deck), "Grace");
  await context.close();
});

test("home, browse and /me don't scroll sideways from 320 to 1440px", async () => {
  for (const width of [320, 390, 768, 1024, 1440]) {
    const { page, context, errors } = await freshPage(width, 800);
    for (const path of ["/", "/browse", "/me"]) {
      await page.goto(BASE + path);
      await page.locator("h1").first().waitFor({ state: "attached" });
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(over, 0, `${path} at ${width}px overflows by ${over}px`);
    }
    assert.deepEqual(errors, [], `console errors at ${width}px`);
    await context.close();
  }
});

test("every site icon on home asks for a site's address, never its tagline", async () => {
  const html = await (await fetch(`${BASE}/`)).text();
  const icons = [...html.matchAll(/src="\/favicon\/([^"]*)"/g)].map((m) => decodeURIComponent(m[1]));
  for (const domain of icons) assert.match(domain, /^[a-z0-9.-]+\.[a-z]{2,}$/i, `favicon for "${domain}"`);
});

test("old browse links land on /browse with their filters", async () => {
  const { page, context } = await freshPage(1280);
  await page.goto(BASE + "/?q=dev&role=Frontend");
  await page.waitForURL(/\/browse\?q=dev&role=Frontend$/);
  await page.goto(BASE + "/#browse");
  await page.waitForURL(/\/browse$/);
  await page.locator("#browse-search").waitFor();
  await context.close();
});

test("/me stays the visitor's page, with no old-grade parts", async () => {
  const res = await fetch(BASE + "/me", { redirect: "manual" });
  assert.equal(res.status, 200);
  const html = (await res.text()).replaceAll("<!-- -->", "");
  assert.match(html, /Add your portfolio to see it here/);
  assert.match(html, /href="\/add"/);
  assert.doesNotMatch(html, /on the AI grade alone|What Gemini saw|re-grade/i);
  // The badges live on Play; /me only links to them (with the games on, as in production).
  if (games) assert.match(html, /href="\/play\?mode=badges"/);
  else assert.doesNotMatch(html, /mode=badges/);
});

test("/me links to the Badges tab with how many are earned", { skip: !games }, async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const p = await context.newPage();
  await p.goto(BASE + "/me");
  const link = p.getByRole("link", { name: /^Your badges/ });
  await link.getByText(/^\d+ of 18$/).waitFor();
  await link.click();
  await p.waitForURL(/\/play\?mode=badges$/);
  await p.getByRole("heading", { name: "Badges" }).waitFor();
  await context.close();
});

test("the retired grader's pages redirect to /add while it is on", async () => {
  for (const path of ["/grade", "/api/grade/link?t=x"]) {
    const res = await fetch(BASE + path, { redirect: "manual" });
    assert.equal(res.status, 308, path);
    assert.equal(new URL(res.headers.get("location") ?? "", BASE).pathname, "/add", path);
  }
  // A report id that was never on record lands on /add too.
  const res = await fetch(BASE + "/grade/neverRecordedReport000", { redirect: "manual" });
  assert.equal(res.status, 308);
  assert.equal(new URL(res.headers.get("location") ?? "", BASE).pathname, "/add");
});
