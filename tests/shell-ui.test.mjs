// Browser tests for the shared shell (components/shell/): the header's
// navigation, the settings menu, the phone tab bar and its More sheet, and the
// skip link, against the production build scripts/test-e2e.sh starts.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { sessionToken } from "./helpers/session.mjs";

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:7691";
// "Add your portfolio" (TOOLS_ENABLED): the header is Play, Top and Blog, the phone bar Play, Top, Add and More.
const adding = process.env.TOOLS_ENABLED === "true";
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
  page.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
  return { page, context, errors };
}

/** Waits for every finite animation on the page (entrances), never the looping ones. */
const settled = (page) =>
  page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => {}))
    )
  );

const theme = (page) => page.evaluate(() => document.documentElement.dataset.theme ?? "none");
const bg = (page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);

test("desktop header: one Main nav, the current page marked, the maker link named", async () => {
  const { page, context, errors } = await freshPage(1440);
  await page.goto(BASE + "/top");
  const banner = page.getByRole("banner");
  const nav = banner.getByRole("navigation", { name: "Main" });
  await nav.waitFor();
  // Blog joins at the end once a post is published (components/shell/useBlogLive.tsx), which depends on what other tests stored.
  assert.deepEqual((await nav.getByRole("link").allTextContents()).filter((t) => t !== "Blog"), adding ? ["Play", "Top"] : ["Leaderboard", "Play", "Browse"]);
  assert.equal(await nav.getByRole("link", { name: adding ? "Top" : "Leaderboard" }).getAttribute("aria-current"), "page");
  assert.equal(await nav.getByRole("link", { name: "Play" }).getAttribute("aria-current"), null);
  // Every link in the shell goes somewhere that exists.
  for (const href of await page.locator("header a[href^='/'], footer a[href^='/'], nav a[href^='/']").evaluateAll((as) => [...new Set(as.map((a) => a.getAttribute("href")))])) {
    const res = await fetch(BASE + href.split("#")[0], { redirect: "manual" });
    assert.ok(res.status < 400, `${href} answered ${res.status}`);
  }
  const maker = banner.getByRole("link", { name: "n8builds.dev, the maker of PortfolioRank" });
  assert.equal(await maker.getAttribute("href"), "https://n8builds.dev");
  assert.ok(await maker.getByText("n8builds.dev").isVisible(), "the maker's name shows on desktop");
  // The phone tab bar is not shown on desktop.
  assert.equal(await page.locator("nav[aria-label=Main]").filter({ hasText: "More" }).isVisible(), false);
  assert.deepEqual(errors, []);
  await context.close();
});

test("the site is dark only: a light system setting or a saved light choice still gets dark, with no theme controls", async () => {
  const { page, context, errors } = await freshPage(1440, 900, { colorScheme: "light" });
  // A visitor from the old theme switch who saved "light".
  await page.addInitScript(() => localStorage.setItem("pr-theme", "light"));
  await page.goto(BASE + "/how", { waitUntil: "commit" });
  await page.waitForSelector("body");
  assert.equal(await theme(page), "none");
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), "dark");
  assert.equal(await bg(page), "rgb(7, 7, 9)");
  assert.equal(await page.evaluate(() => document.querySelector('meta[name="theme-color"]')?.getAttribute("content")), "#070709");
  // The gear is a plain link to Settings; there is no theme menu.
  const gear = page.getByRole("banner").getByRole("link", { name: "Settings" });
  await gear.waitFor();
  assert.equal(await gear.getAttribute("href"), "/settings");
  assert.equal(await page.getByRole("banner").getByRole("button", { name: "Settings" }).count(), 0);
  assert.deepEqual(errors, []);
  await context.close();
});

test("the Settings page has no theme choice", async () => {
  const { page, context, errors } = await freshPage(390, 844, { colorScheme: "light" });
  await page.goto(BASE + "/settings");
  await page.getByRole("heading", { name: "Preferences" }).waitFor();
  assert.equal(await page.getByRole("radiogroup", { name: "Theme" }).count(), 0);
  assert.equal(await bg(page), "rgb(7, 7, 9)");
  assert.deepEqual(errors, []);
  await context.close();
});

test("phones: a bottom tab bar with More, which holds settings and sign-in", async () => {
  const { page, context, errors } = await freshPage(390, 844);
  await page.goto(BASE + "/top");
  const tabs = page.locator("nav[aria-label=Main]").filter({ hasText: "More" });
  await tabs.waitFor();
  assert.deepEqual(
    (await tabs.locator("a, button").allTextContents()).map((t) => t.trim()),
    adding ? ["Play", "Top", "Add", "More"] : ["Top", "Play", "Browse", "More"]
  );
  if (adding) assert.equal(await tabs.getByRole("link", { name: "Add" }).getAttribute("href"), "/add");
  assert.equal(await tabs.getByRole("link", { name: "Top" }).getAttribute("aria-current"), "page");
  // Every tab is a 44px-plus target, and the bar sits at the bottom edge.
  const boxes = await tabs.locator("a, button").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
  assert.ok(boxes.every((h) => h >= 44), JSON.stringify(boxes));
  const bar = await tabs.boundingBox();
  assert.equal(Math.round(bar.y + bar.height), 844);
  // The desktop links are hidden; the maker shows as its icon only.
  assert.equal(await page.getByRole("banner").getByRole("navigation").isVisible(), false);

  await tabs.getByRole("button", { name: "More" }).click();
  const sheet = page.getByRole("dialog", { name: "More" });
  await sheet.waitFor();
  assert.equal(await sheet.getByRole("link", { name: "Settings" }).getAttribute("href"), "/settings");
  await page.keyboard.press("Escape");
  await sheet.waitFor({ state: "hidden" });

  // The header's gear goes straight to Settings.
  assert.equal(await page.getByRole("banner").getByRole("link", { name: "Settings" }).getAttribute("href"), "/settings");

  // Sign in from the sheet opens the site's sign-in dialog.
  await tabs.getByRole("button", { name: "More" }).click();
  await sheet.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("dialog", { name: "Sign in to PortfolioRank" }).waitFor();
  assert.deepEqual(errors, []);
  await context.close();
});

test("signed in: the avatar opens an account menu that works from the keyboard", async () => {
  const id = "800900001";
  const token = await sessionToken({ id, login: "e2e-shell" });
  const { page, context, errors } = await freshPage(1440);
  await context.addCookies([{ name: "authjs.session-token", value: token, url: BASE }]);
  await page.goto(BASE + "/settings");
  const avatar = page.getByRole("banner").getByRole("button", { name: "Account: e2e-shell" });
  await avatar.waitFor();
  assert.equal(await page.getByRole("banner").getByRole("button", { name: "Sign in" }).count(), 0);

  await avatar.click();
  const menu = page.getByRole("menu", { name: "Account" });
  await menu.waitFor();
  const items = menu.getByRole("menuitem");
  // With /add on, its action leads the menu, by its own name (lib/nav.ts primaryAction).
  const first = adding ? "Add your portfolio" : "Profile, likes and lists";
  assert.deepEqual((await items.allTextContents()).map((t) => t.trim()), [...(adding ? [first] : []), "Profile, likes and lists", "My votes", "All settings", "Sign out"]);
  // Focus starts on the first item; arrows wrap, Home and End jump.
  const focused = () => page.evaluate(() => document.activeElement?.textContent?.trim());
  assert.equal(await focused(), first);
  await page.keyboard.press("ArrowUp");
  assert.equal(await focused(), "Sign out");
  await page.keyboard.press("Home");
  assert.equal(await focused(), first);
  await page.keyboard.press("End");
  assert.equal(await focused(), "Sign out");
  // Escape closes it and gives focus back to the avatar.
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "detached" });
  assert.ok(await avatar.evaluate((el) => el === document.activeElement));
  // A click outside closes it too.
  await avatar.click();
  await menu.waitFor();
  await page.locator("h1").click();
  await menu.waitFor({ state: "detached" });
  assert.deepEqual(errors, []);
  await context.close();
});

test("the skip link is the first Tab stop and moves focus to main", async () => {
  const { page, context } = await freshPage(1440);
  await page.goto(BASE + "/removed");
  await page.locator("h1").waitFor();
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "Skip to content" });
  assert.ok(await skip.evaluate((el) => el === document.activeElement));
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.activeElement?.id === "main");
  // One main landmark, with the page's one h1 inside it.
  assert.equal(await page.locator("main").count(), 1);
  assert.equal(await page.locator("main h1").count(), 1);
  await context.close();
});

test("email sign-up: input and button are separate, side by side when wide, stacked when narrow, with error and success", async () => {
  for (const width of [320, 390, 768, 1440]) {
    const { page, context, errors } = await freshPage(width, 900);
    await page.goto(BASE + "/ui-kit");
    // Measure the settled layout: mid-way through main's entrance (.page-in, a
    // fractional translate) a 44px box can measure 43.99997px.
    await settled(page);
    for (const form of await page.locator("form").filter({ has: page.getByLabel("Your email") }).all()) {
      const input = form.getByLabel("Your email");
      const button = form.getByRole("button", { name: "Subscribe" });
      // Never nested: the button is not inside the input's box or a bordered wrapper of the input.
      const nested = await button.evaluate((b) => {
        for (let el = b.parentElement; el && el.tagName !== "FORM"; el = el.parentElement)
          if (parseFloat(getComputedStyle(el).borderTopWidth) > 0) return true;
        return false;
      });
      assert.equal(nested, false, `button sits in a bordered wrapper at ${width}px`);
      const i = await input.boundingBox();
      const b = await button.boundingBox();
      // Rounded: layout can put a 44px box at 43.9998px (subpixel positions).
      assert.ok(Math.round(i.height) >= 44 && Math.round(b.height) >= 44, `44px targets at ${width}px: ${JSON.stringify({ i, b })}`);
      const formWidth = (await form.boundingBox()).width;
      if (formWidth >= 384) {
        // Within a pixel: layout lands on half pixels.
        assert.ok(Math.abs(i.y - b.y) < 1, `side by side at ${width}px`);
        assert.ok(Math.abs(i.height - b.height) < 1, "the same height");
        assert.ok(Math.abs(b.x - (i.x + i.width) - 8) < 1, "an 8px gap");
      } else {
        assert.ok(b.y >= i.y + i.height + 7, `stacked at ${width}px`);
        assert.ok(Math.abs(b.width - i.width) < 1, "full width when stacked");
      }
    }
    assert.deepEqual(errors, []);
    await context.close();
  }

  const { page, context } = await freshPage(1440, 900);
  await page.goto(BASE + "/ui-kit");
  const form = page.locator("form").filter({ has: page.getByLabel("Your email") }).first();
  const input = form.getByLabel("Your email");
  await input.fill("not-an-address");
  await form.getByRole("button", { name: "Subscribe" }).click();
  await form.getByRole("alert").filter({ hasText: "Enter an email address" }).waitFor();
  assert.equal(await input.getAttribute("aria-invalid"), "true");
  await input.fill("bounce-fail@example.com");
  await form.getByRole("button", { name: "Subscribe" }).click();
  assert.ok(await form.getByRole("button", { name: "Subscribing..." }).isDisabled());
  await form.getByRole("alert").filter({ hasText: "bounced" }).waitFor();
  assert.equal(await input.inputValue(), "bounce-fail@example.com", "the address is kept after an error");
  await input.fill("you@example.com");
  await form.getByRole("button", { name: "Subscribe" }).click();
  await page.getByRole("status").filter({ hasText: "Check your inbox" }).first().waitFor();
  await context.close();
});

test("the UI kit page answers in the test build and is never indexed", async () => {
  // The test build runs with SITE_ENV=test, so here it answers 200; production builds answer 404 (app/ui-kit/page.tsx).
  const res = await fetch(BASE + "/ui-kit");
  assert.equal(res.status, 200);
  assert.match(res.headers.get("x-robots-tag") ?? (await res.text()), /noindex/);
});

test("no page in the shell scrolls sideways from 320 to 1440px", async () => {
  for (const width of [320, 768, 1024, 1440]) {
    const { page, context } = await freshPage(width, 800);
    for (const path of ["/top", "/how", "/removed", "/settings", "/rank", "/zz-no-such-page"]) {
      await page.goto(BASE + path);
      await page.locator("h1").first().waitFor();
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(over, 0, `${path} at ${width}px overflows by ${over}px`);
    }
    await context.close();
  }
});

test("/removed on a desktop: a long reason wraps instead of squeezing the name and address away", async () => {
  const { page, context } = await freshPage(1280, 800);
  await page.goto(BASE + "/removed");
  const summary = page.locator("main summary");
  if (await summary.count()) await summary.click();
  // A short name is narrow by itself; one that is cut off must still have had a fair share of the row.
  const squeezed = await page.locator("main li > div:first-child p").evaluateAll((lines) =>
    lines.filter((p) => p.scrollWidth > p.clientWidth && p.clientWidth < 150).map((p) => `${p.textContent} (${p.clientWidth}px)`)
  );
  assert.deepEqual(squeezed, [], "no name or address is cut off in a sliver of its row");
  await context.close();
});
