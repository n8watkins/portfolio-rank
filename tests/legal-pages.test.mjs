// The policy pages (app/privacy, app/terms, app/removal, from docs/legal),
// end to end against the production build scripts/test-e2e.sh starts: each
// answers with its title and canonical, the promises the
// strategy approved are on them, every page's footer links all three, and
// they fit a phone without sideways scrolling.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { startWithProfileOn } from "./helpers/presence-server.mjs";

const LEGAL = fs.readFileSync(new URL("../components/legal/Legal.tsx", import.meta.url), "utf8");
const dateOf = (name) => LEGAL.match(new RegExp(`const ${name} = "([^"]+)"`))[1];
const LEGAL_UPDATED = dateOf("LEGAL_UPDATED");
const LEGAL_UPDATED_WITH_PROFILE = dateOf("LEGAL_UPDATED_WITH_PROFILE");

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:7691";
const PAGES = [
  { path: "/privacy", h1: "Privacy" },
  { path: "/terms", h1: "Terms" },
  { path: "/removal", h1: "Remove or don't name me" },
];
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

const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&apos;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");

test("each policy page answers 200 with its canonical and the policy links", async () => {
  for (const p of PAGES) {
    const res = await fetch(BASE + p.path);
    assert.equal(res.status, 200, p.path);
    const html = await res.text();
    assert.ok(html.includes(`<link rel="canonical" href="https://portfoliorank.dev${p.path}"`), `${p.path} canonical`);
    for (const href of ["/privacy", "/terms", "/removal"]) assert.ok(html.includes(`href="${href}"`), `${p.path} links ${href}`);
    assert.ok(!html.includes("—"), `${p.path} has no em dash`);
  }
});

test("the promises: checking adds a site, removal any time, backups expire in 35 days", async () => {
  const privacy = text(await (await fetch(BASE + "/privacy")).text());
  assert.ok(privacy.includes("Checking a site adds it to PortfolioRank; you can ask for removal at any time."));
  assert.ok(privacy.includes("Nightly database backups 35 days"));
  assert.ok(privacy.includes("complete within 35 days"));
  // The newsletter (docs/legal/privacy.md): Kit keeps the list, this site keeps no address.
  assert.ok(privacy.includes("Your address goes to Kit (kit.com), the service that keeps the list and sends the emails. This site keeps no copy of it."));
  assert.ok(privacy.includes("Kit sends one confirm email, and nothing else comes until you confirm."));
  assert.ok(privacy.includes("Every email has an Unsubscribe link that works in one click."));
  assert.ok(privacy.includes("Kit The newsletter: keeps the list of addresses and sends the emails"));
  const removal = text(await (await fetch(BASE + "/removal")).text());
  assert.ok(removal.includes("including while it's still waiting for me to look at it"));
  assert.ok(removal.includes("nate@n8builds.dev"));
  const terms = text(await (await fetch(BASE + "/terms")).text());
  // Run by n8builds (owner decision 2026-11-13), with an X contact on every policy page.
  for (const [name, body] of [["privacy", privacy], ["removal", removal], ["terms", terms]]) assert.ok(!/Nathan Watkins/.test(body), `${name} names n8builds, not a person`);
  assert.ok(privacy.includes("run by n8builds") && terms.includes("run by n8builds"));
  for (const path of ["/privacy", "/terms", "/removal"]) assert.ok((await (await fetch(BASE + path)).text()).includes('href="https://x.com/n8watkins"'), `${path} links the X contact`);
  assert.ok(terms.includes("Checking a site adds it to PortfolioRank; you can ask for removal at any time"));
});

test("email sign-in has its own section, and the page no longer says an account's age decides votes", async () => {
  const privacy = seen(await (await fetch(BASE + "/privacy")).text());
  assert.ok(privacy.includes("If you sign in with an email link"));
  for (const line of source("privacy.md", "If you sign in with an email link")) assert.ok(privacy.includes(line), line);
  assert.ok(privacy.includes("only after you sign in with GitHub or an email link"));
  assert.ok(privacy.includes("your GitHub username (or your email address, for an email account)"));
  // app/api/rank/route.ts: a new GitHub account's votes count from the first day; lib/rater.ts gates claims and owner actions only.
  assert.doesNotMatch(privacy, /whether a vote counts/);
  assert.ok(privacy.includes("when a minimum account age is set. It doesn't affect your votes."));
  // The times the page states are the code's.
  const { TOKEN_TTL_MS } = await import("../lib/signin/store.mjs");
  const { EMAIL_SENDS_DAYS } = await import("../pipeline/retention.mjs");
  assert.ok(privacy.includes(`The link works once, for ${TOKEN_TTL_MS / 60000} minutes.`));
  assert.ok(privacy.includes(`email counts after ${EMAIL_SENDS_DAYS} days.`));
});

test("adding a site is described as /add does it today, and no counter is promised gone sooner than the clean-up runs", async () => {
  const privacy = seen(await (await fetch(BASE + "/privacy")).text());
  for (const line of source("privacy.md", "If you check or add a site")) assert.ok(privacy.includes(line), line);
  // The amount of text the page states is the code's.
  const { PAGE_TEXT_MAX } = await import("../pipeline/rubric.mjs");
  assert.ok(privacy.includes(`up to ${PAGE_TEXT_MAX.toLocaleString("en-US")} characters of its visible text`));
  // /add is open and nothing is graded there; the counters go with the nightly clean-up (lib/polls/store.mjs prunePolls), not after a day to the minute.
  for (const old of [/opening soon/, /waiting to be graded/, /at most a day/i, /within a day/, /re-grade/]) assert.doesNotMatch(privacy, old);
  assert.ok(privacy.includes("Hashed network counters (rate limits) Deleted by the nightly clean-up once they're a day old"));
});

test("the footer on every page links the three policies; the pages fit a phone", async () => {
  const context = await browser.newContext({ viewport: { width: 375, height: 800 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(BASE + "/top");
  const policies = page.getByRole("contentinfo").getByRole("navigation", { name: "Policies" });
  assert.deepEqual(await policies.getByRole("link").allTextContents(), ["Privacy", "Terms", "Remove or don't name me"]);
  for (const p of PAGES) {
    await page.goto(BASE + p.path);
    assert.equal(await page.getByRole("heading", { level: 1 }).textContent(), p.h1);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.equal(overflow, 0, `${p.path} scrolls sideways by ${overflow}px`);
  }
  assert.deepEqual(errors, []);
  await context.close();
});

// ---------------------------------------------------------------------------
// Profiles and audits: on the pages only while PRESENCE_PROFILE_ENABLED is on
// ---------------------------------------------------------------------------

/** A page's readable text, as a visitor sees it: no gaps where React marks its own text. */
const seen = (html) => text(html.replace(/<script[\s\S]*?<\/script>/g, " ").replace(/<!-- -->/g, "").replace(/<\/?(?:strong|a)\b[^>]*>/g, "").replace(/&quot;/g, '"'));

/** The sentences of one "## " section of a page's Markdown source, without its marks. */
function source(file, title) {
  const md = fs.readFileSync(new URL(`../docs/legal/${file}`, import.meta.url), "utf8");
  const body = md.split(`\n## ${title}\n`)[1]?.split("\n## ")[0];
  assert.ok(body, `${file} has "${title}"`);
  return body.split("\n").map((l) => l.replace(/^(?:- |### |\s+)/, "").replaceAll("**", "").trim()).filter(Boolean);
}

const ROWS = [
  "Anthropic Claude, the AI that writes the audits",
  "Also stores your uploads and audit screenshots, privately",
  "Also stores your profile, the text of your uploads and your audit results",
  "Also runs the browser that takes the screenshots of your site",
  "Your profile and uploads Until you remove them or delete your account",
  "Audit screenshots For your 2 newest audits",
  "Full audit results For your 20 newest audits",
  "Audit scores Until you delete your account",
  "An email address for an audit Until the email is sent or the audit ends. A one-way hash of it is kept for 35 days, to count emails",
  "What each audit cost to run (no name or account) As long as the site runs",
];
/** [with the profile on, with it off]: sentences that would be untrue in the other state. */
const CORRECTED = [
  ["the auto-open setting, whether the face-off shows scores and which audit fixes you ticked as done.", "the auto-open setting and whether the face-off shows scores."],
  ["how many pairs you can draw or audits you can run. A profile and its audits are keyed the same way", "how many pairs you can draw."],
  ["or your GitHub email addresses as they are. A profile stores your GitHub username", "or your GitHub email addresses as they are."],
  ["whether you can manage a portfolio or run an audit, when a minimum account age is set.", "whether you can manage a portfolio, when a minimum account age is set."],
  ["For its rankings and posts, PortfolioRank only works with portfolios", "PortfolioRank only works with portfolios"],
  ["complete within 35 days, apart from what Anthropic keeps", "complete within 35 days."],
  ["With a profile, the file also has your profile, the text read out of your uploads, your audits and your invitation", "while you were signed in."],
  ["claims, profile, uploads, audits, the grades you asked for", "claims, the grades you asked for"],
  ["anonymous counts, what each audit cost to run, and a portfolio's own state", "anonymous counts, and a portfolio's own state"],
];

test("with the profile on, the approved wording is on both pages; with it off, nothing mentions it", { timeout: 240000 }, async (t) => {
  const { base, stop } = await startWithProfileOn();
  t.after(stop);
  const get = async (from, p) => {
    const res = await fetch(from + p);
    assert.equal(res.status, 200);
    // Rendered on every request, so the page can never show the switch as an earlier build or request had it.
    assert.match(res.headers.get("cache-control") ?? "", /no-store/, `${p} is not kept by any cache`);
    return seen(await res.text());
  };
  const on = { privacy: await get(base, "/privacy"), terms: await get(base, "/terms") };
  const off = { privacy: await get(BASE, "/privacy"), terms: await get(BASE, "/terms") };

  for (const [page, title] of [["privacy", "If you make a profile or run an audit"], ["terms", "Profiles and audits"]]) {
    assert.ok(on[page].includes(title), title);
    for (const line of source(`${page}.md`, title)) assert.ok(on[page].includes(line), `${page}, on: ${line}`);
  }
  // The promises that matter most, spelled out: changing one takes the owner's word.
  for (const line of [
    "Your messages and connections are never read or stored. Phone numbers and email addresses are taken out before anything is stored, though one written in an unusual way can slip through. If you upload the PDF of your profile instead, the whole PDF is kept, including any contact details in it.",
    "Your audits: the results, the scores, the screenshots and a copy of the page taken from your site, with any pictures of a person found on it.",
    "It's sent your name, one line, goal and roles, the text and links in your resume, the text of your LinkedIn, your photos,",
    "Email addresses and phone numbers in that text are swapped for placeholders before it's sent. One written in an unusual way can slip through.",
    "Anthropic may not train its models on what I send. It deletes it within 30 days, unless",
    "Your uploads are never sent to Google Gemini, never used to rank portfolios and never used in a blog post.",
    "Deleting your account deletes your profile, uploads and audits together.",
    "erased once the email is sent or the audit ends without one.",
  ]) assert.ok(on.privacy.includes(line), line);
  assert.ok(on.terms.includes("If I end them, I'll tell you first so you can download what's yours."));
  for (const row of ROWS) {
    assert.ok(on.privacy.includes(row), `on: ${row}`);
    assert.ok(!off.privacy.includes(row), `off: ${row}`);
  }
  for (const [with_, without] of CORRECTED) {
    assert.ok(on.privacy.includes(with_), `on: ${with_}`);
    assert.ok(!off.privacy.includes(with_), `off: ${with_}`);
    assert.ok(off.privacy.includes(without), `off: ${without}`);
  }
  for (const [page, body] of Object.entries(off)) assert.doesNotMatch(body, /\baudits?\b(?! log)|Anthropic|Claude|by invitation|LinkedIn|your profile\b/i, `${page} says nothing of profiles or audits while they are off`);
  // What an emailed report link leaves behind (EMAIL_SENDS_DAYS in pipeline/retention.mjs), in both states.
  for (const { privacy } of [on, off]) {
    assert.ok(privacy.includes("only a one-way hash of it is kept, for 35 days, to count emails."));
    assert.ok(privacy.includes("An email address for a report Not stored: used once to send the email. A one-way hash of it is kept for 35 days, to count emails"));
  }
  // The site is still free, in both states.
  for (const { terms } of [on, off]) assert.ok(terms.includes("It's free, has no paid plan, and can change or stop at any time"));
  // The date moves with what the page says.
  for (const p of ["privacy", "terms"]) {
    assert.ok(on[p].includes(`Last updated ${LEGAL_UPDATED_WITH_PROFILE}`), `${p}, on`);
    assert.ok(off[p].includes(`Last updated ${LEGAL_UPDATED}`), `${p}, off`);
  }

  for (const [state, from] of [["on", base], ["off", BASE]]) {
    for (const width of [390, 1280]) {
      const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
      const page = await context.newPage();
      for (const p of ["/privacy", "/terms"]) {
        await page.goto(from + p);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0, `${p} at ${width}, ${state}`);
        if (process.env.PRESENCE_SHOTS_DIR) {
          fs.mkdirSync(process.env.PRESENCE_SHOTS_DIR, { recursive: true });
          await page.screenshot({ path: path.join(process.env.PRESENCE_SHOTS_DIR, `${p.slice(1)}-${state}-${width}.png`), fullPage: true });
        }
      }
      await context.close();
    }
  }
});
