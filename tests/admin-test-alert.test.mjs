// The admin's test owner alert (POST /api/admin/alerts/test), end to end
// against the running production build (scripts/test-e2e.sh): only the
// admin, only from the site's own pages, and it says plainly what is missing
// when owner alerts can't be sent. The e2e server has no OWNER_EMAIL, so the
// sending itself is covered by pipeline/alerts.mjs emailSender's tests.
import { before, test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@libsql/client";
import { chromium } from "playwright";
import { ensureTierSchema } from "../lib/tiers-db.mjs";
import { ADMIN_ID, sessionCookie } from "./helpers/session.mjs";

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:7691";
const DB_URL = process.env.E2E_DB_URL ?? `file:${process.cwd()}/data/portfoliorank.db`;

before(async () => {
  for (let i = 0; i < 60; i++) {
    try {
      await fetch(BASE + "/");
      return;
    } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`no server at ${BASE}`);
});

const post = (cookie, { origin = BASE } = {}) =>
  fetch(`${BASE}/api/admin/alerts/test`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(origin ? { origin } : {}), ...(cookie ? { cookie } : {}) },
    body: "{}",
  });

test("test alert: signed out is 401, another account is 403, another site is refused", async () => {
  assert.equal((await post()).status, 401);
  const other = await post(await sessionCookie({ id: ADMIN_ID + 1, login: "e2e-admin" }));
  assert.equal(other.status, 403);
  const admin = await sessionCookie({ id: ADMIN_ID, login: "e2e-admin" });
  assert.equal((await post(admin, { origin: "https://evil.example" })).status, 403);
});

test("test alert: without OWNER_EMAIL it names what is missing and sends nothing", async () => {
  const r = await post(await sessionCookie({ id: ADMIN_ID, login: "e2e-admin" }));
  assert.equal(r.status, 503);
  assert.equal(r.headers.get("cache-control"), "private, no-store");
  const body = await r.json();
  assert.equal(body.error, "no_sender");
  assert.ok(body.missing.includes("OWNER_EMAIL"), JSON.stringify(body));
});

test("alerts page: the admin sees the email setup and the Send test alert button; anyone else gets a 404", async () => {
  const page = (cookie) => fetch(`${BASE}/admin/alerts`, { headers: cookie ? { cookie } : {} });
  assert.equal((await page()).status, 404);
  assert.equal((await page(await sessionCookie({ id: ADMIN_ID + 1, login: "someone" }))).status, 404);
  const r = await page(await sessionCookie({ id: ADMIN_ID, login: "e2e-admin" }));
  assert.equal(r.status, 200);
  const html = await r.text();
  assert.match(html, /Send test alert/);
  assert.match(html, /not set \(OWNER_EMAIL\)/);
  assert.match(html, /Site alerts go through Cloudflare Email Service/);
  assert.match(html, /Newsletters go through Kit/);
  assert.match(html, /Test: PortfolioRank site alerts \(Cloudflare Email Service\)/);
});

test("alerts page: the sites whose new score waits for a look are listed, and nothing is said when there are none", async () => {
  const cookie = await sessionCookie({ id: ADMIN_ID, login: "e2e-admin" });
  const html = async () => (await fetch(`${BASE}/admin/alerts`, { headers: { cookie } })).text();
  assert.doesNotMatch(await html(), /Places waiting for a look/);

  const db = createClient({ url: DB_URL, timeout: 10000 });
  await ensureTierSchema(db);
  const url = "https://a-long-name-for-a-portfolio-that-still-has-to-fit.waits-for-a-look.example/portfolio/index.html";
  const since = Date.parse("2026-12-30T09:00:00Z");
  try {
    await db.batch(
      [
        { sql: "INSERT INTO tier_ratings (url, mu, sigma, rating, bucket, member, seeded, points, basis, updated_at) VALUES (?, 20, 8, 0, 0, 1, 1, 61.5, ?, ?)", args: [url, JSON.stringify({ at: since, rows: null, look: { at: since, points: 94 } }), new Date(since).toISOString()] },
        { sql: "INSERT OR REPLACE INTO tier_meta (k, v, at) VALUES ('reseed', ?, ?)", args: [JSON.stringify({ at: new Date(since).toISOString(), look: 1 }), since] },
      ],
      "write"
    );
    const browser = await chromium.launch();
    try {
      for (const width of [1440, 390]) {
        const context = await browser.newContext({ viewport: { width, height: 900 }, extraHTTPHeaders: { cookie } });
        const page = await context.newPage();
        await page.goto(`${BASE}/admin/alerts`);
        const section = page.locator("[data-places-waiting]");
        const text = (await section.innerText()).replace(/\s+/g, " ");
        assert.match(text, /1 site has a new code score too far from the old one/);
        assert.ok(text.includes(url), text);
        assert.match(text, /code score 61\.5 to 94/);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0, `no sideways scroll at ${width}px`);
        await context.close();
      }
    } finally {
      await browser.close();
    }
  } finally {
    await db.batch([{ sql: "DELETE FROM tier_ratings WHERE url = ?", args: [url] }, "DELETE FROM tier_meta WHERE k = 'reseed'"], "write");
    db.close();
  }
});
