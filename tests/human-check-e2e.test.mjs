// Cloudflare's "are you a person?" check (components/ui/useHumanCheck.tsx and
// Turnstile.tsx) on /add, in a real browser against the production build
// (scripts/test-e2e.sh). The other forms that use it have their own case beside
// their other tests: the poll (tiers-on-e2e), the email sign-in (signin-email),
// the newsletter (newsletter-e2e) and "Report a problem" (problem-reports-e2e).
// Every request to /api/add is answered here: nothing is added.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { PAST_THE_QUIET_WAIT, PAST_THE_TICK_WAIT, standInCheck } from "./helpers/human-check.mjs";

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

/** Refused without a token, as the live site does, and "already listed" with one. */
const asTheSiteDoes = (route) =>
  route.request().postDataJSON().turnstileToken
    ? route.fulfill({ json: { path: "/p/yourname.dev", already: "listed" } })
    : route.fulfill({ status: 403, json: { error: "turnstile_failed" } });

/** Answers /api/add with each of `answers` in turn, the last one from then on. Returns what was sent: "yourname.dev a-token". */
async function answerAdd(page, ...answers) {
  const sent = [];
  await page.route("**/api/add", (route) => {
    const b = route.request().postDataJSON();
    sent.push(`${b.url} ${b.turnstileToken ?? "without a token"}`);
    return (answers.length > 1 ? answers.shift() : answers[0])(route);
  });
  return sent;
}

const addButton = (page) => page.getByRole("button", { name: "Add my portfolio" });
const address = (page) => page.getByLabel("Your portfolio address");

test("/add: the checks wait for Cloudflare's box, the address can be corrected meanwhile, and leaving the page sends nothing", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const check = await standInCheck(page);
  const sent = await answerAdd(page, asTheSiteDoes);
  await page.goto(`${BASE}/add`);
  await address(page).fill("yourname.dve");
  await check.started();
  await addButton(page).click();
  await page.getByText("Adding your portfolio").waitFor();
  assert.equal(await address(page).isEditable(), false, "the address stays as it is while a check that asks nothing runs");
  await check.ask();
  const line = page.locator("[data-human-tick]");
  await line.getByText("Cloudflare wants a quick check first: tick the box and the checks start.").waitFor();
  assert.equal(await page.getByText("Adding your portfolio").count(), 0, "no progress is shown while nothing runs");
  await page.clock.runFor(PAST_THE_QUIET_WAIT);
  assert.deepEqual(sent, []);
  await address(page).fill("yourname.dev");
  await check.pass("one");
  await page.getByText("That portfolio is already listed.").waitFor();
  assert.deepEqual(sent, ["yourname.dev one"], "what the field says at the tick is what goes out");
  assert.equal(await line.count(), 0);
  assert.equal(await check.resets(), 1, "a token works once, so the form asks for a new one");

  await addButton(page).click();
  await check.ask();
  await line.waitFor();
  await page.getByRole("link", { name: /^Browse/ }).first().click();
  await page.waitForURL(/\/browse/);
  await check.gone();
  await page.clock.runFor(PAST_THE_TICK_WAIT);
  assert.equal(sent.length, 1, "a form nobody looks at any more sends nothing");
  await page.close();
});

test("/add: the seconds count from when the checks start, and somebody who went to another page meanwhile stays there", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const check = await standInCheck(page);
  let finish;
  const running = new Promise((r) => (finish = r));
  const sent = await answerAdd(page, async (route) => {
    await running;
    return route.fulfill({ json: { path: "/p/yourname.dev" } });
  });
  await page.goto(`${BASE}/add`);
  await address(page).fill("yourname.dev");
  await check.started();
  await addButton(page).click();
  await check.ask();
  await page.locator("[data-human-tick]").waitFor();
  await page.clock.runFor(60_000);
  const started = page.waitForRequest("**/api/add");
  await check.pass("one");
  await started;
  const progress = page.getByRole("status").filter({ hasText: "Adding your portfolio" });
  assert.match(await progress.innerText(), /^Adding your portfolio\s+[0-5]s/, "a minute at the box is not a minute of checks");

  await page.getByRole("link", { name: /^Browse/ }).first().click();
  await page.waitForURL(/\/browse/);
  const answered = page.waitForResponse("**/api/add");
  finish();
  await answered;
  await assert.rejects(page.waitForURL(/\/p\//, { timeout: 1500 }), /Timeout/, "the new profile doesn't open over what they went on to");
  assert.deepEqual(sent, ["yourname.dev one"]);
  await page.close();
});

test("/add: a check that fails while the request waits for it is started once more", async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const check = await standInCheck(page);
  const sent = await answerAdd(page, asTheSiteDoes);
  await page.goto(`${BASE}/add`);
  await address(page).fill("yourname.dev");
  await check.started();
  await addButton(page).click();
  await check.fail();
  await check.startedOver(1);
  assert.deepEqual(sent, [], "one failure is not the end of it");
  await check.pass("one");
  await page.getByText("That portfolio is already listed.").waitFor();
  await check.startedOver(2); // That token is spent.

  await addButton(page).click();
  await check.fail();
  await check.startedOver(3);
  await check.fail();
  await page.getByRole("alert").getByText("We couldn't check that you're a person.").waitFor();
  assert.deepEqual(sent, ["yourname.dev one", "yourname.dev without a token"], "after a second one, the server decides");
  await page.close();
});

test("/add: an address the server can't use leaves the token good, and a broken connection asks for a new one", async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const check = await standInCheck(page);
  const sent = await answerAdd(
    page,
    (route) => route.fulfill({ status: 400, json: { error: "bad_request", message: "That address has a port in it." } }),
    (route) => route.abort(),
    asTheSiteDoes
  );
  await page.goto(`${BASE}/add`);
  await address(page).fill("yourname.dev:3000");
  await check.started();
  await check.pass("one");
  await addButton(page).click();
  const alert = page.getByRole("alert");
  await alert.getByText("That address has a port in it.").waitFor();
  assert.equal(await check.resets(), 0);

  await address(page).fill("yourname.dev");
  await addButton(page).click();
  await alert.getByText("We couldn't reach PortfolioRank.").waitFor();
  await check.startedOver(1);
  await check.pass("two");
  await addButton(page).click();
  await page.getByText("That portfolio is already listed.").waitFor();
  assert.deepEqual(sent, ["yourname.dev:3000 one", "yourname.dev one", "yourname.dev two"]);
  await page.close();
});

test("when Cloudflare's script doesn't load, or loads and doesn't start, the next press tries it again", async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const sent = await answerAdd(page, asTheSiteDoes);
  let script = null;
  await page.route("https://challenges.cloudflare.com/**", (route) => (script === null ? route.abort() : route.fulfill({ contentType: "text/javascript", body: script })));
  await page.goto(`${BASE}/add`);
  await address(page).fill("yourname.dev");
  const press = async () => {
    const answered = page.waitForResponse("**/api/add");
    await addButton(page).click();
    await answered;
    // The button is back once the answer has been read.
    await addButton(page).waitFor();
  };
  await press();
  await page.getByRole("alert").getByText("We couldn't check that you're a person.").waitFor();
  script = "";
  await press();
  script = 'window.turnstile = { render(el, opts) { setTimeout(() => opts.callback("late"), 50); return "w1"; }, reset() {}, remove() {} };';
  await press();
  await page.getByText("That portfolio is already listed.").waitFor();
  assert.deepEqual(sent, ["yourname.dev without a token", "yourname.dev without a token", "yourname.dev late"]);
  await page.close();
});
