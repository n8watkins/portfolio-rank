// The admin's Discovery week page (/admin/discovery, lib/discovery/week-days.mjs) end to end
// against the running production build (scripts/test-e2e.sh): only the admin gets it; the
// week's seven days are cards, the first with its counts and every site in its lists, the
// owner's answer on a review site and whether a listed site is on the site; the phone width
// has no sideways scroll.
import { before, test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@libsql/client";
import { chromium } from "playwright";
import { ADMIN_ID, sessionCookie } from "./helpers/session.mjs";
import { DISCOVERY_WEEK } from "../lib/discovery/trial-week.mjs";

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:7691";
const DB_URL = process.env.E2E_DB_URL ?? `file:${process.cwd()}/data/portfoliorank.db`;
const SHOTS = process.env.E2E_SHOTS_DIR ?? null;
const LISTED = "https://e2e-dw-listed-with-a-long-address-that-has-to-wrap-on-a-phone.dev/";
const WAITING = "https://e2e-dw-not-on-the-site-yet.dev/";
const REVIEW = "https://e2e-dw-review.dev/";
const DROPPED = "https://e2e-dw-shop.dev/";
const AT = `${DISCOVERY_WEEK.start}T08:20:00.000Z`;

let cookie;
let db;

before(async () => {
  for (let i = 0; i < 60; i++) {
    try {
      await fetch(BASE + "/");
      break;
    } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  cookie = await sessionCookie({ id: ADMIN_ID, login: "e2e-admin" });
  // The page makes sure the schema is there.
  assert.equal((await fetch(`${BASE}/admin/discovery`, { headers: { cookie } })).status, 200);
  db = createClient({ url: DB_URL, timeout: 10000 });
  await db.execute({ sql: "DELETE FROM discovery_decisions WHERE url LIKE 'https://e2e-dw-%'" });
  await db.execute({ sql: "DELETE FROM status_reviews WHERE url LIKE 'https://e2e-dw-%'" });
  const log = (key, url, outcome, reason, by) =>
    db.execute({ sql: "INSERT INTO discovery_decisions (site_key, url, outcome, reason, decided_by, at) VALUES (?, ?, ?, ?, ?, ?)", args: [key, url, outcome, reason, by, AT] });
  await log("e2e-dw-1", LISTED, "listed", null, "rule:discovery-clear");
  await log("e2e-dw-2", WAITING, "listed", null, "rule:discovery-clear");
  await log("e2e-dw-3", REVIEW, "review", "work,contact", "rule:discovery-unsure");
  await log("e2e-dw-4", DROPPED, "dropped", "not_portfolio", "rule:discovery");
  await db.execute({ sql: "INSERT OR REPLACE INTO portfolios (url, name, status) VALUES (?, 'Listed', 'live')", args: [LISTED] });
  await db.execute({ sql: "UPDATE portfolios SET delisted_at = NULL WHERE url = ?", args: [LISTED] });
  await db.execute({ sql: "DELETE FROM portfolios WHERE url = ?", args: [WAITING] });
  await db.execute({
    sql: `INSERT INTO status_reviews (batch, url, grp, current, proposed, agreed, reason, off_list, verdicts, signals, created_at, status)
          VALUES ('discovery', ?, 'discovery_unsure', 'unlisted', 'relist', 0, 'x', 1, '{}', '{}', ?, 'pending')`,
    args: [REVIEW, AT],
  });
});

test("discovery week: only the admin gets the page", async () => {
  const other = await sessionCookie({ id: "424242", login: "someone-else" });
  assert.equal((await fetch(`${BASE}/admin/discovery`)).status, 404);
  assert.equal((await fetch(`${BASE}/admin/discovery`, { headers: { cookie: other } })).status, 404);
});

test("discovery week: seven day cards, the first with its counts and lists, at desktop and phone widths", async () => {
  const browser = await chromium.launch();
  try {
    for (const [width, height] of [
      [1280, 900],
      [390, 844],
    ]) {
      const context = await browser.newContext({ viewport: { width, height }, extraHTTPHeaders: { cookie } });
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(String(e)));
      await page.goto(`${BASE}/admin/discovery`);
      await page.locator("[data-admin-header] h1").waitFor();
      assert.equal(await page.locator("h1").textContent(), "Discovery week");
      assert.equal(await page.locator("[data-day]").count(), 7);
      const day1 = page.locator(`[data-day="${DISCOVERY_WEEK.start}"]`);
      assert.equal(await day1.getAttribute("data-state"), "done");
      const counts = (await day1.locator("[data-day-counts] dd").allTextContents()).map(Number);
      assert.ok(counts[0] >= 2 && counts[1] >= 1 && counts[2] >= 1, `day 1 counts ${counts}`);
      // Lists are closed except the first; open them all to read every row.
      for (const s of await day1.locator("details summary").all()) if (!(await s.evaluate((el) => el.parentElement.open))) await s.click();
      assert.equal((await day1.locator(`[data-site="${LISTED}"] span`).last().textContent())?.trim(), "On the site");
      assert.equal((await day1.locator(`[data-site="${WAITING}"] span`).last().textContent())?.trim(), "Not listed yet");
      assert.match((await day1.locator(`[data-site="${REVIEW}"]`).textContent()) ?? "", /Waiting for you.*Unsure about: work, contact/s);
      assert.match((await day1.locator(`[data-site="${DROPPED}"]`).textContent()) ?? "", /not a portfolio/);
      assert.equal(await page.locator('nav[aria-label="Admin"] a[href="/admin/discovery"][aria-current="page"]').count(), 1);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(overflow, 0, `no sideways scroll at ${width}px`);
      assert.deepEqual(errors, []);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/discovery-week-${width}.png`, fullPage: true });
      await context.close();
    }
  } finally {
    await browser.close();
  }
});
