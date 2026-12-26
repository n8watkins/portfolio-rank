// Cloudflare's "are you a person?" check (components/ui/useHumanCheck.tsx and
// Turnstile.tsx) on /add, in a real browser against the production build
// (scripts/test-e2e.sh). The other forms that use it have their own case beside
// their other tests: the poll (tiers-on-e2e), the email sign-in (signin-email),
// the newsletter (newsletter-e2e) and "Report a problem" (problem-reports-e2e).
// Every request to /api/add is answered here: nothing is added.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { PAST_THE_QUIET_WAIT, standInCheck } from "./helpers/human-check.mjs";

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:7691";
let browser;

before(async () => {
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(BASE + "/add")).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
});

/** Answers /api/add: refused without a token, as the live site does, and "already listed" with one. Returns the tokens sent. */
async function answerAdd(page) {
  const sent = [];
  await page.route("**/api/add", (route) => {
    const token = route.request().postDataJSON().turnstileToken ?? null;
    sent.push(token);
    return token
      ? route.fulfill({ json: { path: "/p/yourname.dev", already: "listed" } })
      : route.fulfill({ status: 403, json: { error: "turnstile_failed" } });
  });
  return sent;
}

test("/add: the checks wait for Cloudflare's box to be ticked, and leaving the page meanwhile sends nothing", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const check = await standInCheck(page);
  const sent = await answerAdd(page);
  await page.goto(`${BASE}/add`);
  const add = page.getByRole("button", { name: "Add my portfolio" });
  await page.getByLabel("Your portfolio address").fill("yourname.dev");
  await check.started();
  await add.click();
  await check.ask();
  const line = page.locator("[data-human-tick]");
  await line.getByText("Cloudflare wants a quick check first: tick the box and the checks start.").waitFor();
  assert.equal(await page.getByText("Adding your portfolio").count(), 0, "no progress is shown before anything runs");
  await page.clock.runFor(PAST_THE_QUIET_WAIT);
  assert.deepEqual(sent, []);
  await check.pass("one");
  await page.getByText("That portfolio is already listed.").waitFor();
  assert.deepEqual(sent, ["one"]);
  assert.equal(await line.count(), 0);
  assert.equal(await check.resets(), 1, "a token works once, so the form asks for a new one");

  await add.click();
  await check.ask();
  await line.waitFor();
  await page.getByRole("link", { name: /^Browse/ }).first().click();
  await page.waitForURL(/\/browse/);
  assert.equal(await check.running(), false);
  await page.clock.runFor(PAST_THE_QUIET_WAIT);
  assert.deepEqual(sent, ["one"], "a form nobody looks at any more sends nothing");
  await page.close();
});

test("when Cloudflare's script doesn't load, the next press tries it again", async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const sent = await answerAdd(page);
  let blocked = true;
  await page.route("https://challenges.cloudflare.com/**", (route) =>
    blocked
      ? route.abort()
      : route.fulfill({
          contentType: "text/javascript",
          body: 'window.turnstile = { render(el, opts) { setTimeout(() => opts.callback("late"), 50); return "w1"; }, reset() {}, remove() {} };',
        })
  );
  await page.goto(`${BASE}/add`);
  const add = page.getByRole("button", { name: "Add my portfolio" });
  await page.getByLabel("Your portfolio address").fill("yourname.dev");
  await add.click();
  await page.getByRole("alert").getByText("We couldn't check that you're a person.").waitFor();
  blocked = false;
  // The first of these starts the script again and goes out with its token.
  await add.click();
  await page.getByText("That portfolio is already listed.").waitFor();
  assert.deepEqual(sent, [null, "late"]);
  await page.close();
});
