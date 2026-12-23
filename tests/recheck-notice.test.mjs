// "Check again" on a profile (components/profile-next/CheckAgain.tsx), for the
// site's verified owner: after a good re-check the page reloads, and the owner
// must see on the new page that the speed numbers update within a day (the
// daily job measures them). Headless Chromium against the running app, with
// /api/recheck answered by the test (the owner proof itself is
// tests/ownership-e2e.test.mjs).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createClient } from "@libsql/client";
import { listedSites } from "./helpers/sites.mjs";
import { migrate } from "../lib/schema.mjs";

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:7691";
const DB_URL = process.env.E2E_DB_URL ?? `file:${process.cwd()}/data/portfoliorank.db`;
const MESSAGE = "Re-checked. Speed numbers and screenshots update within a day.";
const [SITE] = listedSites("recheck-notice");
const PROFILE = `${BASE}/p/${encodeURIComponent(SITE.url)}`;
let browser;

before(async () => {
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(BASE + "/api/rank")).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  // "Check again" sits in the report's first lines, so the site needs something measured: its saved page check.
  const db = createClient({ url: DB_URL, timeout: 10000 });
  await migrate(db);
  await db.execute({
    sql: "INSERT OR REPLACE INTO cache (k, v, at) VALUES (?, ?, ?)",
    args: [`inspect:${SITE.url}`, JSON.stringify({ ok: true, finalUrl: SITE.url, https: true, customDomain: true, description: "A developer.", ogImage: null, ogImageLoads: false, hasResume: false, hasContact: true, copyrightYear: 2026 }), Date.now()],
  });
  db.close();
  browser = await chromium.launch({ args: ["--mute-audio"] });
});
after(() => browser?.close());

/** A page whose /api/recheck says the visitor is the owner, and answers a re-check like the real route. */
async function ownerPage(viewport, { storage = true } = {}) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  // Storage that refuses writes (a full or blocked store): the page's own code must not be affected.
  if (!storage) await page.addInitScript(() => { Storage.prototype.setItem = () => { throw new DOMException("blocked", "QuotaExceededError"); }; });
  let nextAt = null;
  await page.route("**/api/recheck**", async (route) => {
    const req = route.request();
    if (req.method() === "POST") {
      nextAt = new Date(Date.now() + 3600_000).toISOString();
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, nextAt, message: MESSAGE }) });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ owner: true, nextAt }) });
  });
  await page.goto(PROFILE, { waitUntil: "domcontentloaded" });
  return { page, context };
}
const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
const again = (page) => page.getByRole("button", { name: "Check again" });
const waitNote = (page) => page.getByText(/\(again at /);

for (const [name, viewport] of [["phone", { width: 390, height: 844 }], ["desktop", { width: 1366, height: 800 }]]) {
  test(`${name}: the owner sees that speed numbers and screenshots update within a day, once, after the reload`, async () => {
    const { page, context } = await ownerPage(viewport);
    // For the owner "Check again" is a button (for anyone else a link to the claim page).
    const button = again(page);
    await button.waitFor();
    assert.equal(await page.getByRole("status").filter({ hasText: "within a day" }).count(), 0, "no notice before a re-check");
    await Promise.all([page.waitForNavigation({ waitUntil: "domcontentloaded" }), button.click()]);
    const notice = page.getByRole("status").filter({ hasText: "within a day" });
    await notice.waitFor();
    assert.equal((await notice.innerText()).trim(), MESSAGE);
    assert.equal(await overflow(page), false, "no horizontal scroll");
    const box = await notice.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= viewport.width, "the notice is inside the screen");
    assert.ok(await waitNote(page).isVisible(), "the hourly limit note is still shown beside it");
    assert.ok(await again(page).isDisabled(), "no second re-check within the hour");
    // Shown once: the next load has none.
    await page.reload({ waitUntil: "domcontentloaded" });
    await again(page).waitFor();
    assert.equal(await page.getByRole("status").filter({ hasText: "within a day" }).count(), 0);
    await context.close();
  });
}

test("with browser storage refusing writes the re-check still reloads, without the notice", async () => {
  const { page, context } = await ownerPage({ width: 390, height: 844 }, { storage: false });
  const button = again(page);
  await button.waitFor();
  await Promise.all([page.waitForNavigation({ waitUntil: "domcontentloaded" }), button.click()]);
  await waitNote(page).waitFor();
  assert.equal(await page.getByRole("status").filter({ hasText: "within a day" }).count(), 0);
  await context.close();
});
