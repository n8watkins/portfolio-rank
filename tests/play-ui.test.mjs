// Browser tests for the leaderboard (/top) and Play (/play): the face-off on
// real votes with its keyboard play, undo and announcements, and Guess the
// percentile (GAMES_V2, on in scripts/test-e2e.sh) from the first guess to
// the end card, with no percentile on the page before its guess. Against
// the production build scripts/test-e2e.sh starts; RANKING_V2 is off there,
// so /top is today's ELO board and the AI and People views don't exist.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createClient } from "@libsql/client";
import { listedSites } from "./helpers/sites.mjs";

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:7691";
const DB_URL = process.env.E2E_DB_URL ?? `file:${process.cwd()}/data/portfoliorank.db`;
const db = createClient({ url: DB_URL, timeout: 10000 });
// Ten graded sites, so the quiz has a pool (lib/games/pool.mjs: the graded sites, best grade first).
const SITES = listedSites("play-ui").map((p) => p.url);
const gradesBefore = new Map();
let browser;

before(async () => {
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(BASE + "/api/rank")).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  const marks = SITES.map(() => "?").join(",");
  for (const r of (await db.execute({ sql: `SELECT url, ai_rubric FROM portfolios WHERE url IN (${marks})`, args: SITES })).rows) gradesBefore.set(String(r.url), r.ai_rubric);
  const stmts = [];
  SITES.forEach((url, i) => {
    stmts.push({
      sql: "INSERT INTO portfolios (url, status, ai_rubric) VALUES (?, 'live', ?) ON CONFLICT(url) DO UPDATE SET ai_rubric = excluded.ai_rubric",
      args: [url, JSON.stringify({ tier: "C", quality_score: 2.9 - 0.02 * i, is_portfolio: true, rubric_version: 2, model: "gemini-3.5-flash-lite", judged_at: new Date().toISOString() })],
    });
    // On today's board, so /top has rows.
    stmts.push({ sql: "INSERT OR REPLACE INTO ratings (url, elo, votes) VALUES (?, ?, 3)", args: [url, 1700 - i * 10] });
  });
  stmts.push(
    { sql: "DELETE FROM cache WHERE k = 'games:pool'", args: [] },
    { sql: "DELETE FROM rate_limits WHERE k LIKE 'quiz-%'", args: [] }
  );
  await db.batch(stmts, "write");
  browser = await chromium.launch();
});

after(async () => {
  // The ten sites get back the grade they had (none, for a site this file added).
  await db.batch(
    SITES.map((url) =>
      gradesBefore.has(url) ? { sql: "UPDATE portfolios SET ai_rubric = ? WHERE url = ?", args: [gradesBefore.get(url), url] } : { sql: "DELETE FROM portfolios WHERE url = ?", args: [url] }
    ),
    "write"
  );
  await db.execute("DELETE FROM cache WHERE k = 'games:pool'");
  await browser?.close();
});

async function freshPage(width = 1440, height = 900) {
  const context = await browser.newContext({ viewport: { width, height } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
  return { page, context, errors };
}

// /top is rendered at build time and kept for 5 minutes (ISR), and the
// build sees the empty test database: what the e2e run can see is the empty
// board, which must still lead somewhere. The rows are checked by hand
// against seeded data (the PR's screenshots).
test("leaderboard: the empty board leads to Play, and the old comparison views are gone", async () => {
  const { page, context, errors } = await freshPage();
  await page.goto(BASE + "/top");
  await page.getByRole("heading", { level: 1, name: "Leaderboard" }).waitFor();
  const rows = await page.getByRole("main").locator("ol li a").count();
  if (rows === 0) {
    await page.getByText("No portfolios on this board yet.").waitFor();
    assert.equal(await page.getByRole("link", { name: "Cast the first votes" }).getAttribute("href"), "/play");
  } else {
    assert.equal(await page.getByRole("img", { name: /^(Gold|Silver|Bronze) trophy/ }).count(), Math.min(3, rows));
    assert.match(await page.getByRole("main").locator("ol li a").first().getAttribute("href"), /^\/p\//);
  }
  assert.equal(await page.getByRole("navigation", { name: "Leaderboard view" }).count(), 0);
  for (const view of ["ai", "people"]) assert.equal((await fetch(`${BASE}/top/${view}`)).status, 404);
  assert.deepEqual(errors, []);
  await context.close();
});

test("face-off: pick with a key, the crowd's lean is announced, Undo takes it back on a fresh pair", async () => {
  const { page, context, errors } = await freshPage();
  await page.goto(BASE + "/play");
  const picks = page.getByRole("button", { name: /^Pick / });
  await picks.first().waitFor();
  const left = (await picks.first().getAttribute("aria-label")).replace(/^Pick /, "");
  await page.keyboard.press("ArrowLeft");
  await page.getByRole("status").filter({ hasText: `You picked ${left}.` }).waitFor();
  // The percentage is worked out from the vote ratings, and says so: it is not a count of people.
  assert.match(await page.getByRole("status").filter({ hasText: "You picked" }).textContent(), /\d+% chance of being picked, based on past votes\. (With the crowd|You picked the underdog|A dead heat for the crowd)\./);
  // The share shows on the cards; the next step has focus.
  assert.equal(await page.getByRole("main").getByText("chance of being picked, based on past votes", { exact: true }).count(), 2);
  // Each card says its rating in words, or that no one has voted on it yet.
  assert.equal(await page.getByRole("main").getByText(/(Vote rating \d+|No votes yet)$/).filter({ visible: true }).count() >= 2, true);
  assert.equal(await page.getByRole("main").getByText(/\bELO\b/).count(), 0);
  await page.waitForFunction(() => document.activeElement?.textContent?.trim() === "Next pair");
  assert.match(await page.getByText(/^\d+ \/ 10$/).textContent(), /^1 \/ 10$/);
  // Exact: a name in the pair can contain "undo" (Facundo), and a role name matches substrings otherwise.
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await page.getByText("Undid your last vote. Here's a fresh pair.").first().waitFor();
  await picks.first().waitFor();
  assert.match(await page.getByText(/^\d+ \/ 10$/).textContent(), /^0 \/ 10$/);
  assert.deepEqual(errors, []);
  await context.close();
});

/** The boxes of what `locator` matches, once the cards have landed. */
async function boxes(page, locator) {
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => {}))));
  return locator.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON()));
}

test("face-off fits a laptop: both sites, their names and every button without scrolling", async () => {
  for (const [width, height] of [[1280, 800], [1366, 768]]) {
    const { page, context } = await freshPage(width, height);
    await page.goto(BASE + "/play");
    const picks = page.getByRole("button", { name: /^Pick / });
    await picks.first().waitFor();
    // As a first visitor sees it, the practice note included: the screenshots, the name rows and Skip.
    const cards = await boxes(page, picks.locator(".."));
    assert.equal(cards.length, 2);
    for (const c of cards) assert.ok(c.bottom <= height, `${width}x${height}: a card ends at ${c.bottom}`);
    for (const s of await boxes(page, picks)) assert.ok(s.height >= 200, `${width}x${height}: a screenshot is ${s.height} tall`);
    const [skip] = await boxes(page, page.getByRole("button", { name: "Skip" }));
    assert.ok(skip.bottom <= height, `${width}x${height}: Skip ends at ${skip.bottom}`);
    // After a pick: Next pair is there too, so focusing it scrolls nothing.
    await picks.first().click();
    const next = page.getByRole("button", { name: "Next pair" });
    await next.waitFor();
    const [n] = await boxes(page, next);
    assert.ok(n.bottom <= height, `${width}x${height}: Next pair ends at ${n.bottom}`);
    assert.equal(await page.evaluate(() => scrollY), 0);
    await context.close();
  }
});

test("on a phone the new badge pop-up covers neither the header, the pick buttons nor Next pair", async () => {
  for (const height of [844, 740]) {
    const { page, context } = await freshPage(390, height);
    await page.goto(BASE + "/play");
    const picks = page.getByRole("button", { name: /^Pick / });
    await picks.first().waitFor();
    await boxes(page, picks);
    await picks.first().click();
    const toast = page.getByRole("status").filter({ hasText: "Badge earned" });
    await toast.waitFor();
    const [t] = await boxes(page, toast);
    const under = [...(await boxes(page, page.locator("header").first())), ...(await boxes(page, picks)), ...(await boxes(page, page.getByRole("button", { name: "Next pair" })))];
    // The pick buttons' own heading counts too: the pop-up used to sit on it.
    under.push(...(await boxes(page, page.getByRole("heading", { name: "Which one would you hire from?" }))));
    for (const b of under) assert.ok(t.bottom <= b.top || t.top >= b.bottom, `390x${height}: the pop-up (${t.top} to ${t.bottom}) covers ${b.top} to ${b.bottom}`);
    await context.close();
  }
});

test("the Badges card shows badge drawings, not an empty box", async () => {
  const { page, context } = await freshPage();
  await page.goto(BASE + "/play");
  const drawings = page.getByRole("navigation", { name: "Game mode" }).getByRole("link", { name: /Badges/ }).locator("svg[viewBox='0 0 64 64']");
  assert.equal(await drawings.count(), 3);
  for (const d of await drawings.all()) assert.ok(await d.isVisible());
  await context.close();
});

test("face-off cards fit side by side on a 320px phone", async () => {
  const { page, context } = await freshPage(320, 640);
  await page.goto(BASE + "/play");
  await page.getByRole("button", { name: /^Pick / }).first().waitFor();
  // The cards are dealt in one after the other: measure once they've landed.
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => {}))));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  const [a, b] = await page.getByRole("button", { name: /^Pick / }).evaluateAll((els) => els.map((e) => e.getBoundingClientRect().top));
  assert.equal(Math.round(a), Math.round(b));
  // Each card's actions stay on one row inside the card.
  for (const save of await page.getByRole("button", { name: /^Save .* to a list$/ }).all()) {
    const box = await save.boundingBox();
    assert.ok(box.x + box.width <= 320, JSON.stringify(box));
  }
  await context.close();
});

test("guess the percentile: no percentile before the guess, five rounds, the end card and its challenge link", async () => {
  const { page, context, errors } = await freshPage();
  await page.goto(BASE + "/play?mode=guess");
  assert.equal(await page.getByRole("navigation", { name: "Game mode" }).getByRole("link", { name: /Guess the percentile/ }).getAttribute("aria-current"), "page");
  const created = page.waitForResponse((r) => r.url().endsWith("/api/games/quiz") && r.request().method() === "POST");
  await page.getByRole("button", { name: "Random quiz" }).click();
  const quiz = (await (await created).json()).quiz;
  assert.equal(new URL(page.url()).search, `?mode=guess&quiz=${quiz.id}`);
  assert.equal(quiz.rounds.length, 5);
  for (let k = 0; k < 5; k++) {
    await page.getByRole("button", { name: /^Lock in top \d+%$/ }).waitFor();
    // Nothing on the page tells the answer yet: no Merged/AI/People, no report link.
    assert.equal(await page.getByRole("main").getByText(/^(Merged|AI|People)$/).count(), 0);
    assert.equal(await page.getByRole("link", { name: /^Details for / }).count(), 0);
    await page.getByRole("slider", { name: /Your guess/ }).focus();
    await page.keyboard.press("End");
    assert.equal(await page.getByRole("slider", { name: /Your guess/ }).getAttribute("aria-valuetext"), "Top 100 percent");
    await page.getByRole("group", { name: "Quick picks" }).getByRole("button", { name: k % 2 ? "Bottom" : "Top 10%" }).click();
    // Enter on the slider locks the guess in, as the button does.
    if (k === 0) {
      await page.getByRole("slider", { name: /Your guess/ }).focus();
      await page.keyboard.press("Enter");
    } else await page.getByRole("button", { name: /^Lock in/ }).click();
    const status = page.getByRole("status").filter({ hasText: "points" });
    await status.waitFor();
    assert.match(await status.textContent(), /You said top (10|75)%/);
    // The answer shows the code-check rank and People's, never the retired AI or a merged view.
    const result = page.getByRole("region", { name: "Result" });
    await result.getByText("Code checks", { exact: true }).waitFor();
    await result.getByText("People", { exact: true }).waitFor();
    assert.equal(await result.getByText(/^(Merged|AI)$/).count(), 0);
    await page.getByRole("link", { name: /^Details for / }).waitFor();
    // The last round leads to the result; every other one to the next portfolio.
    const last = k === quiz.rounds.length - 1;
    await page.getByRole("button", { name: last ? "See your result" : "Next portfolio" }).click();
    if (last) break;
  }
  const head = page.getByRole("heading", { name: /^(\d of 5 within 15 points|Perfect: 5 of 5!)$/ });
  await head.waitFor();
  assert.match(await page.getByText(/^Score \d+ of 500$/).textContent(), /Score \d+ of 500/);
  assert.equal(await page.getByRole("list", { name: "Each guess" }).getByRole("listitem").count(), 5);
  await page.getByRole("heading", { name: "Your eye" }).waitFor();
  await page.getByText("Agree with the crowd").waitFor();
  assert.equal(await page.getByText(/Agree with the AI/).count(), 0);
  // A replay of the same link shows the same end card: each round counts once.
  await page.goto(BASE + quiz.challenge);
  await head.waitFor();
  assert.deepEqual(errors, []);
  await context.close();
});

test("a broken quiz link says so and offers today's Daily 5", async () => {
  const { page, context } = await freshPage(390, 844);
  await page.goto(BASE + "/play?mode=guess&quiz=r-AAAAAAAAAA");
  await page.getByText("That quiz link doesn't work.").waitFor();
  await page.getByRole("button", { name: "Play today's Daily 5" }).click();
  await page.getByRole("button", { name: /^Lock in/ }).waitFor();
  assert.equal(new URL(page.url()).search, "?mode=guess");
  await context.close();
});

test("badges tab: any player, signed out too, sees every badge and what it takes", async () => {
  for (const [w, h] of [[390, 844], [1280, 800]]) {
    const { page, context, errors } = await freshPage(w, h);
    await page.goto(BASE + "/play?mode=badges");
    const nav = page.getByRole("navigation", { name: "Game mode" });
    assert.equal(await nav.getByRole("link", { name: /Badges/ }).getAttribute("aria-current"), "page");
    await page.getByRole("heading", { name: "Badges" }).waitFor();
    // All of them at once on this tab, earned or not, each with how to earn it.
    assert.equal(await page.locator("section[aria-labelledby=badges] li").count(), 18);
    await page.getByText("Vote in a face-off.").waitFor();
    await page.getByText("Saved in this browser. Sign in to keep your badges.").waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), w);
    assert.deepEqual(errors, []);
    await context.close();
  }
});
