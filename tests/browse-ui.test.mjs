// Browser tests for browse filters in the address and small-phone layouts,
// against the production build scripts/test-e2e.sh starts.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:7691";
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

test("search and filters come from the address, update it, and clear", async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto(BASE + "/browse?q=dev&role=Frontend");
  const search = page.locator("#browse-search");
  await page.waitForFunction(() => document.querySelector("#browse-search")?.value === "dev");
  assert.equal(await page.getByRole("button", { name: "Frontend" }).getAttribute("aria-pressed"), "true");
  assert.match(await page.locator("#browse [role=status]").textContent(), /^[\d,]+ of [\d,]+ portfolios$/);

  await search.fill("design");
  await page.getByRole("button", { name: "Names starting with B" }).click();
  const url = new URL(page.url());
  assert.equal(url.searchParams.get("q"), "design");
  assert.equal(url.searchParams.get("letter"), "B");

  await page.getByRole("button", { name: "Clear filters" }).click();
  assert.equal(new URL(page.url()).search, "");
  assert.equal(await search.inputValue(), "");
  await page.close();
});

test("home, browse and the leaderboard don't scroll sideways on a 320px phone", async () => {
  const page = await browser.newPage({ viewport: { width: 320, height: 640 } });
  for (const path of ["/", "/browse", "/top"]) {
    await page.goto(BASE + path);
    await page.locator("h1").first().waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320, path);
  }
  // The header stays one 64px row: logo, maker mark and Sign in, nothing wraps.
  await page.goto(BASE + "/");
  const banner = page.getByRole("banner");
  const signIn = banner.getByRole("button", { name: "Sign in" });
  await signIn.waitFor();
  assert.equal(Math.round((await banner.boundingBox()).height), 65); // 64px row + 1px border
  const box = await signIn.boundingBox();
  assert.ok(box.height < 40 && box.x + box.width <= 320, JSON.stringify(box));
  await page.close();
});

// ---------------------------------------------------------------------------
// Back from a site: the same rows, the same filters and search, the same place
// ---------------------------------------------------------------------------

/** How far the top of a card sits below the top of the window, or null when the card isn't on the page. */
const cardTop = (page, href) => page.evaluate((h) => document.querySelector(`#browse a[href="${h}"]`)?.getBoundingClientRect().top ?? null, href);
const cards = (page) => page.locator("#browse a[href^='/p/']");

/**
 * Clicks a link in the sticky header where it is on screen. locator.click() would scroll the page first (the
 * header sits inside the page's scroll padding), and the reader doesn't.
 */
async function clickInHeader(page, name) {
  const box = await page.getByRole("banner").getByRole("link", { name, exact: true }).boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

/** Filters the list, shows three more lots of rows and stops with one card from far down in the middle of the window. */
async function readFarDown(page) {
  // The test server fetches each site's icon from outside, slowly enough to hold up everything else; the icon's
  // box has a fixed size, so the layout is the same without it.
  await page.route("**/favicon/**", (r) => r.abort());
  await page.goto(BASE + "/browse?letter=A");
  await page.getByRole("button", { name: "Names starting with A", pressed: true }).waitFor();
  await page.locator("#browse-search").fill("a");
  for (let i = 0; i < 3; i++) await page.getByRole("button", { name: /^Show more/ }).click();
  assert.equal(await cards(page).count(), 72);
  const link = cards(page).nth(60);
  const href = await link.getAttribute("href");
  await link.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
  return { link, href, top: await cardTop(page, href), search: new URL(page.url()).search };
}

/** Browse is as it was left: the filters, the search, every row shown and the same card at the same height. */
async function asLeft(page, { href, top, search }) {
  await page
    .waitForFunction(([h, t]) => Math.abs((document.querySelector(`#browse a[href="${h}"]`)?.getBoundingClientRect().top ?? 1e9) - t) < 4, [href, top], { timeout: 10000 })
    .catch(() => {});
  const now = await cardTop(page, href);
  assert.ok(now !== null && Math.abs(now - top) < 4, `the card was ${top}px down the window, after Back it is ${now === null ? "not on the page" : `${now}px down`}`);
  assert.equal(new URL(page.url()).search, search);
  assert.equal(await page.locator("#browse-search").inputValue(), "a");
  assert.equal(await page.getByRole("button", { name: "Names starting with A" }).getAttribute("aria-pressed"), "true");
  assert.equal(await cards(page).count(), 72);
}

for (const [name, options] of [
  ["phone", { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: "reduce" }],
  // Motion on: the page's smooth scrolling must not leave the reader on the way there.
  ["desk", { viewport: { width: 1280, height: 800 } }],
]) {
  test(`${name}: Back from a site lands on the same row, with the same filters and search`, async () => {
    const context = await browser.newContext(options);
    const page = await context.newPage();
    const left = await readFarDown(page);
    // The new rows' entrance moves them for half a second; the place is where they come to rest.
    await page.waitForTimeout(1000);
    left.top = await cardTop(page, left.href);
    await left.link.click();
    await page.waitForURL(/\/p\//);
    await page.locator("h1").first().waitFor();
    await page.goBack();
    await asLeft(page, left);

    // Changing a filter starts the list at its first rows again.
    await page.getByRole("button", { name: "Names starting with A" }).click();
    await page.getByRole("button", { name: "All letters" }).click();
    assert.equal(await cards(page).count(), 18);
    await context.close();
  });
}

test("Back after a header link returns to the same row; a new visit starts at the top", async () => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  const left = await readFarDown(page);
  await clickInHeader(page, "PortfolioRank");
  await page.waitForURL(BASE + "/");
  await page.goBack();
  await asLeft(page, left);

  await page.getByRole("contentinfo").getByRole("link", { name: "Browse", exact: true }).click();
  await page.waitForFunction(() => window.location.search === "" && window.scrollY === 0);
  assert.equal(await cards(page).count(), 18);
  await context.close();
});

test("skipping to the content keeps the rows you had loaded", async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  await readFarDown(page);
  // A link within the page makes a new history entry, which has no place of its own yet.
  await page.getByRole("link", { name: /skip to/i }).focus();
  await page.keyboard.press("Enter");
  await page.waitForURL(/#main$/);
  await page.waitForTimeout(500);
  assert.equal(await cards(page).count(), 72);
  await context.close();
});

test("Back returns to the same row after leaving by the address bar", async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  const left = await readFarDown(page);
  // No link is clicked: the place is kept as the page is put away.
  await page.goto(BASE + "/how");
  await page.goBack();
  await asLeft(page, left);
  await context.close();
});

test("Back returns to the same row when the browser kept the page in memory", async (t) => {
  // Playwright turns the back and forward cache off; this is the full browser with it on.
  const cached = await chromium.launch({ channel: "chromium", ignoreDefaultArgs: ["--disable-back-forward-cache"] });
  t.after(() => cached.close());
  const context = await cached.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
  const page = await context.newPage();
  await page.addInitScript(() => window.addEventListener("pageshow", (e) => (window.__fromMemory = e.persisted)));
  const left = await readFarDown(page);
  await left.link.click();
  await page.waitForURL(/\/p\//);
  await page.locator("h1").first().waitFor();
  // A page taken from memory fires no load event.
  await page.goBack({ waitUntil: "commit" });
  await page.waitForURL(/\/browse/, { waitUntil: "commit" });
  await asLeft(page, left);
  assert.equal(await page.evaluate(() => window.__fromMemory), true, "the page came from the browser's memory");
  await context.close();
});
