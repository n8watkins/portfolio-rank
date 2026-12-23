// What a new visitor reads and taps on the public pages is true and works,
// end to end against the production build scripts/test-e2e.sh starts:
//   - no page says an AI ranks or judges a portfolio (RANKING.md: code checks
//     place a site first, people's votes move it from there)
//   - "Submit yours" and the FAQ's answer open the site's own Add page
//   - the claim page's address box is as tall as its button on a phone, and
//     no other public form has a squashed field
//   - the newsletter sign-up says when no post is published, and stops
//     saying it once one is
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { startWithProfileOn } from "./helpers/presence-server.mjs";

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

/** A page's HTML with React's separators and its entities undone; tags stay, so descriptions are read too. */
const read = async (p) => (await (await fetch(BASE + p)).text()).replaceAll("<!-- -->", "").replaceAll("&#x27;", "'").replaceAll("&amp;", "&").replace(/\s+/g, " ");

/** Ways of saying an AI ranks: the judge was retired (docs/DECISIONS.md, 2026-12-13). */
const AI_RANKS = [/ranked by[^.<"]*\bAI\b/i, /\bAI judge\b/i, /votes,? (and )?an AI\b/i, /votes and AI\b/i, /an AI grade\b/i, /AI review\b/i];

test("no public page says an AI ranks portfolios", async () => {
  for (const p of ["/", "/top", "/browse", "/how", "/grading", "/terms", "/removal", "/about-posts", "/add", "/play", "/polls", "/blog", "/claim", "/removed", "/manifest.webmanifest"]) {
    const html = await read(p);
    for (const claim of AI_RANKS) assert.doesNotMatch(html, claim, p);
  }
  const home = await read("/");
  const description = "community-curated developer portfolios, ranked by code checks and your votes. Browse, compare, get inspired.";
  for (const attr of ['name="description"', 'property="og:description"', 'name="twitter:description"']) {
    const tag = home.match(new RegExp(`<meta ${attr} content="([^"]*)"`));
    assert.ok(tag?.[1].endsWith(description), `${attr}: ${tag?.[1]}`);
  }
});

test("the terms, page and source, say what ranks a site", async () => {
  const source = fs.readFileSync(new URL("../docs/legal/terms.md", import.meta.url), "utf8");
  const page = (await read("/terms")).replace(/<[^>]+>/g, "");
  for (const text of [
    "PortfolioRank ranks public developer portfolios: automatic checks set where a site starts, and people's votes move it from there.",
    "Grades, ranks and posts are opinions, from automatic checks and people's votes, measured against published criteria.",
  ]) {
    assert.ok(source.includes(text), `docs/legal/terms.md: ${text}`);
    assert.ok(page.includes(text), `/terms: ${text}`);
  }
});

test("Submit yours and the FAQ open the site's own Add page, in the same tab", async () => {
  for (const width of [390, 1200]) {
    const page = await browser.newPage({ viewport: { width, height: 844 } });
    await page.goto(BASE + "/browse");
    await page.getByRole("link", { name: "Submit yours" }).click();
    await page.waitForURL(BASE + "/add");
    assert.equal(await page.getByRole("heading", { level: 1 }).innerText(), "Add your portfolio");

    await page.goto(BASE + "/browse");
    await page.getByRole("button", { name: "How do I get added?" }).click();
    await page.getByRole("main").getByRole("link", { name: "Add your portfolio" }).click();
    await page.waitForURL(BASE + "/add");

    // The footer has one way to add a portfolio, not a second one on GitHub.
    const footer = page.getByRole("contentinfo");
    assert.equal(await footer.getByRole("link", { name: "Add your portfolio" }).count(), 1);
    assert.equal(await footer.getByRole("link", { name: "Submit a portfolio" }).count(), 0);
    await page.close();
  }
});

test("no form on a public page has a squashed field, on a phone or a wide screen", async () => {
  for (const width of [320, 390, 1200]) {
    const page = await browser.newPage({ viewport: { width, height: 844 } });
    for (const p of ["/claim", "/claim?url=nobody-here.example", "/add", "/browse", "/blog"]) {
      await page.goto(BASE + p);
      const fields = page.locator("main input:visible");
      if (p !== "/blog") await fields.first().waitFor();
      for (const f of await fields.all()) {
        // Rounded to a tenth: a 38 px box that starts at a fraction of a pixel measures 37.99999.
        const height = Math.round((await f.boundingBox()).height * 10) / 10;
        assert.ok(height >= 38, `${p} at ${width}: ${await f.getAttribute("id")} is ${height}px tall`);
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0, `${p} scrolls sideways at ${width}`);
    }
    // The claim page's box: as tall as its button, and as wide on a phone.
    await page.goto(BASE + "/claim");
    // Both read at the same moment: the page can still move by a line while its font loads.
    const [box, button] = await page.locator("#claim-url").evaluate((input) =>
      [input, input.form.querySelector("button[type=submit]")].map((el) => {
        const { width, height, y } = el.getBoundingClientRect();
        return { width, height, y };
      })
    );
    assert.deepEqual([box.height, button.height], [44, 44], `the claim form at ${width}`);
    if (width < 640) assert.equal(box.width, button.width);
    else assert.ok(box.width > button.width && Math.abs(box.y - button.y) < 1, "side by side on a wide screen");
    await page.close();
  }
});

test("the newsletter sign-up says no post is out until one is", async () => {
  // Its own empty database, so other test files' posts don't decide the answer.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "no-posts-"));
  const server = await startWithProfileOn({ PRESENCE_PROFILE_ENABLED: "false", PRESENCE_OPEN: "false", LOCAL_DB_FILE: path.join(dir, "db.sqlite") });
  try {
    for (const width of [390, 1200]) {
      const context = await browser.newContext({ viewport: { width, height: 844 } });
      let live = false;
      await context.route("**/api/newsletter/status", (r) => r.fulfill({ json: { on: true, readers: 37 } }));
      if (width === 1200) await context.route("**/api/blog/live", (r) => r.fulfill({ json: { live } }));
      const page = await context.newPage();
      // A page rendered on every request, so its shell reads this server's database.
      await page.goto(server.base + "/claim");
      const form = page.locator('[data-newsletter="footer"]');
      await form.getByRole("heading", { name: "Get the first post by email" }).waitFor();
      const text = await form.innerText();
      assert.ok(text.includes("No posts are out yet: sign up and we'll email you the first one"), text);
      assert.ok(!text.includes("37 readers"), "nobody reads posts that are not out");
      assert.ok(await form.getByRole("button", { name: "Subscribe" }).isVisible(), "the sign-up stays");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);

      if (width === 1200) {
        live = true;
        await page.evaluate(() => localStorage.clear());
        await page.reload();
        await form.getByRole("heading", { name: "New posts by email" }).waitFor();
        const after = await form.innerText();
        assert.ok(!after.includes("No posts are out yet") && after.includes("Join 37 readers."), after);
      }
      await context.close();
    }
  } finally {
    server.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
