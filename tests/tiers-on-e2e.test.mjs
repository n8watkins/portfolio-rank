// End to end with the tier ranking on (RANKING_V2 "true"): ranking is code
// only (RANKING.md). The launch switches are build-time values for the
// prerendered pages (/top, /grading, the home page: next.config.ts), so this
// test makes its own build beside the usual one (NEXT_DIST_DIR), on its own
// throwaway database: listed sites measured by code and never graded by
// Gemini, ranked by the real rebuild (lib/tiers-store.mjs refreshTiers).
// Then a visitor's requests: the leaderboard is the ranked board in the
// order of the Code checks points, with letters; the pages say grades and
// letters come from code checks and promise no AI comparison; the API serves
// the same board; the old comparison views are gone; and nothing wrote the
// old comparison tables or asked Gemini (no key is set in a test run).
//
// Runs with the end-to-end tests only (scripts/test-e2e.sh sets E2E_BASE_URL).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createClient } from "@libsql/client";
import { chromium } from "playwright";
import { PAST_THE_QUIET_WAIT, leaveFor, standInCheck } from "./helpers/human-check.mjs";
import { listedSites } from "./helpers/sites.mjs";
import { migrate } from "../lib/schema.mjs";
import { ensureRosterSchema } from "../pipeline/roster.mjs";
import { ensureGamesSchema } from "../lib/games/schema.mjs";
import { ensurePollsSchema } from "../lib/polls/schema.mjs";
import { pollWeek } from "../lib/polls/week.mjs";
import { insertPoll } from "../pipeline/polls.mjs";
import { refreshTiers } from "../lib/tiers-store.mjs";
import { applyFaceoff, readTierMeta, standingOf, topRows } from "../lib/tiers-db.mjs";
import { formatPoints } from "../lib/check-points.mjs";
import { isPublicTier, placingRating, sameStanding, sharedPlaces } from "../lib/tiers.mjs";

const skip = !process.env.E2E_BASE_URL;
const DIST = ".next-tiers";
const NOW = Date.parse("2026-12-08T12:00:00Z");
const CAPTURED = "2026-12-06 10:00:00";

// Twenty listed sites. The first has every basic, the last none of them.
const SITES = listedSites("tiers-on-e2e");
const BEST = SITES[0];
const WORST = SITES[SITES.length - 1];

/** Measured facts as the capture stores them: all six portfolio signals, and `k` of the basics that score. */
const facts = (k) => ({
  v: 2,
  resume: k > 0,
  github: k > 1,
  contact: k > 2,
  own_domain: k > 3,
  footer_year: k > 4 ? 2026 : 2019,
  project_links: k > 5 ? { checked: 3, ok: 3, broken: 0, blocked: 0 } : { checked: 3, ok: 0, broken: 3, blocked: 0 },
  signals: { name: true, projects: true, about: true, contact: true, resume: true, github: true, score: 6 },
  measured_at: "2026-12-06T10:00:00Z",
});
/** Basics that score, by place in SITES: 6 for the first, then fewer, 0 for the last. */
const basicsOf = (i) => (i === 0 ? 6 : i === SITES.length - 1 ? 0 : 1 + (i % 5));

const freePort = () =>
  new Promise((ok, no) => {
    const s = net.createServer();
    s.once("error", no);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });

const run = (args, env) =>
  new Promise((ok, no) => {
    const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("error", no);
    child.on("close", (code) => (code === 0 ? ok(out) : no(new Error(`next ${args.join(" ")} exited ${code}:\n${out.slice(-3000)}`))));
  });

let base;
let db;
let server;
let dir;
let expected;

before(async () => {
  if (skip) return;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "tiers-on-e2e-"));
  const file = path.join(dir, "db.sqlite");
  db = createClient({ url: `file:${file}`, timeout: 10000 });
  await migrate(db);
  await ensureRosterSchema(db);
  await db.batch(
    SITES.map((s, i) => ({
      sql: "INSERT INTO portfolios (url, name, status, shot_key, captured_at, facts, facts_at) VALUES (?, ?, 'live', ?, ?, ?, ?)",
      args: [s.url, s.name, `tiers-on-${i}`, CAPTURED, JSON.stringify(facts(basicsOf(i))), CAPTURED],
    })),
    "write"
  );
  // The real rebuild: points from the saved checks, places from the points, letters from the places.
  const built = await refreshTiers(db, { now: NOW });
  assert.equal(built.library, SITES.length, "every measured site is a library member without a Gemini grade");
  const meta = await readTierMeta(db);
  expected = (await topRows(db, 100)).map((r) => ({ url: r.url, points: r.points, rating: placingRating(r), tier: standingOf(r, meta).tier }));
  // The places under the tie rule: sites with the same points (several here) and no votes share one.
  sharedPlaces(expected, sameStanding).forEach((p, i) => Object.assign(expected[i], p));
  // The owner of the second site hid its grade: it keeps its place, and no page shows its letter.
  await ensureGamesSchema(db);
  await db.execute({ sql: "INSERT INTO portfolio_owner (url, hide_grade, updated_at) VALUES (?, 1, datetime('now'))", args: [expected[1].url] });
  // A practice vote, which is not counted.
  await db.execute({ sql: "INSERT INTO votes (winner, loser, rater_type, rater_id) VALUES (?, ?, 'anon', 'practice')", args: [expected[2].url, expected[0].url] });

  // Ratings for the votes-only board, with two ties: one leader, three equal, two equal.
  await db.batch([1600, 1550, 1550, 1550, 1500, 1500].map((elo, i) => ({ sql: "INSERT INTO ratings (url, elo, votes) VALUES (?, ?, 2)", args: [SITES[i].url, elo] })), "write");
  // This week's poll, built into the home page with no votes.
  await ensurePollsSchema(db);
  await insertPoll(db, { week: pollWeek(new Date()), kind: "text", question: "Dark or light portfolio?", options: [{ label: "Dark" }, { label: "Light" }], source: "code", now: Date.now() });

  const port = await freePort();
  const env = { ...process.env, RANKING_V2: "true", NEXT_DIST_DIR: DIST, LOCAL_DB_FILE: file, PORT: String(port) };
  delete env.GEMINI_API_KEY;
  await run(["build"], env);
  server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(port)], { env, stdio: "ignore", detached: true });
  base = `http://localhost:${port}`;
  for (let i = 0; i < 60; i++) {
    if (await fetch(`${base}/`).then(() => true, () => false)) return;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error("the tiers-on server did not start");
});

after(() => {
  if (server) {
    try {
      process.kill(-server.pid);
    } catch {
      server.kill();
    }
  }
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(path.join(process.cwd(), DIST), { recursive: true, force: true });
});

/** A page as a visitor reads it: React's text separators and HTML entities for quotes taken out. */
const get = async (p) => {
  const res = await fetch(base + p, { redirect: "manual" });
  const html = (await res.text()).replaceAll("<!-- -->", "").replaceAll("&#x27;", "'").replaceAll("&quot;", '"');
  return { status: res.status, html };
};
const mainOf = (html) => html.slice(html.indexOf("<main"), html.indexOf("</main>"));
/** The sites a board lists, in the order shown. */
const listed = (html) => [...mainOf(html).matchAll(/<li[^>]*><a href="\/p\/([^"]+)"/g)].map((m) => decodeURIComponent(m[1]));

/** The ties in the expected order: the place, how many share it and where they start in the list. */
const tiesOf = (rows) => rows.flatMap((e, i) => (e.tied && rows[i - 1]?.place !== e.place ? [{ place: e.place, n: rows.filter((x) => x.place === e.place).length, from: i }] : []));
const ordinal = (n) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;

/** What the old system said; none of it may be on a page any more. */
const OLD_PROMISES = [/AI comparison counts/i, /an AI comparison (a quarter|half)/i, /AI's comparisons/i, /crowd's and an AI's view/i, /Merged/, /Ranked by ELO from face-off votes/, /face-offs set your tier/, /lean on the AI grade/, /No AI model decides anything/, /AI judge (also voted|cast until)/, /still count/];

test("the rebuild ranks measured sites by their Code checks points alone", { skip }, () => {
  assert.equal(expected.length, SITES.length);
  assert.equal(expected[0].url, BEST.url, "every basic: first");
  assert.equal(expected.at(-1).url, WORST.url, "no basics: last");
  for (let i = 1; i < expected.length; i++) assert.ok(expected[i - 1].points >= expected[i].points, `place ${i} has no fewer points than place ${i + 1}`);
  assert.ok(expected[0].points > expected.at(-1).points);
  // Letters by share of the order: A at the top, C at the bottom, no S (it is earned with votes) and no D.
  assert.equal(expected[0].tier[0], "A");
  assert.equal(expected.at(-1).tier[0], "C");
  assert.ok(expected.every((e) => /^[ABC][+-]?$/.test(e.tier)));
  // Ties (owner, 2026-12-13): the same points and no votes share a place and a letter; different points never do.
  assert.ok(expected.some((e) => e.tied), "several sites share their points here");
  for (let i = 1; i < expected.length; i++) {
    const [a, b] = [expected[i - 1], expected[i]];
    if (a.points === b.points) assert.ok(b.place === a.place && b.tier === a.tier && b.rating === a.rating, `${a.url} and ${b.url} tie`);
    else assert.equal(b.place, i + 1, `${b.url} is placed after the ${i} ahead of it`);
  }
});

test("/top is the ranked board in the code checks order, with letters, and says where the order comes from", { skip }, async () => {
  const top = await get("/top");
  assert.equal(top.status, 200);
  const main = mainOf(top.html);
  assert.deepEqual(listed(top.html), expected.map((e) => e.url));
  for (const text of [
    "Code checks set where a portfolio starts. People's face-off votes move it from there.",
    "It is not a verdict on the developer.",
  ]) {
    assert.ok(main.replace(/\s+/g, " ").includes(text), `/top says "${text}"`);
  }
  for (const old of OLD_PROMISES) assert.doesNotMatch(main, old);
  // A public letter on the rows that have one (A and B), but not the one whose owner hid its grade; none on the C rows.
  const shown = expected.filter((e, i) => isPublicTier(e.tier) && i !== 1).length;
  assert.ok(shown > 0 && shown < expected.length);
  assert.equal([...main.matchAll(/role="img" aria-label="Tier [AB]( plus| minus)?"/g)].length, shown);
  assert.equal([...main.matchAll(/aria-label="Tier [CD]/g)].length, 0);
  // The pool, the people's votes counted (not the practice vote) and the date of the last daily run.
  const text = main.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  for (const fact of [`${SITES.length} portfolios ranked`, "0 people's votes counted", "Updated daily, last on Dec 8, 2026"]) assert.ok(text.includes(fact), `/top says "${fact}"`);
  // What places the rows is said once, at the top of the board, not marked on each row, and plainly while no row has enough votes.
  assert.equal([...main.matchAll(/data-provisional-note/g)].length, 1);
  assert.ok(text.includes("Votes haven't moved these yet."), text.slice(0, 900));
  assert.ok(text.includes("A portfolio needs 5 votes before they count towards its place, and none here has them, so this order is the code score alone."));
  assert.doesNotMatch(main, /data-provisional="true"|>Provisional</);
  // A shared place is named once, above the tie, with how many share it; no row repeats it as "=N".
  const ties = tiesOf(expected);
  assert.ok(ties.length > 1 && ties.some((t) => t.n > 2), "the fixture has several ties");
  assert.deepEqual([...main.matchAll(/data-shared-place="(\d+)"/g)].map((m) => Number(m[1])), ties.map((t) => t.place));
  for (const t of ties) assert.ok(text.replace(/\s+,/g, ",").includes(`${ordinal(t.place)} place shared by ${t.n}, in no order`), `the tie at ${t.place}`);
  assert.doesNotMatch(main, />=\d+</);
  // Each row shows what places it, the code score; not "0 votes", nor an ELO no vote has touched. The grade its owner hid shows none.
  assert.equal([...main.matchAll(/>code score</g)].length, expected.length);
  expected.forEach((e, i) => {
    const from = main.indexOf(`href="/p/${encodeURIComponent(e.url)}"`);
    const row = main.slice(from, main.indexOf("</a>", from));
    assert.ok(row.includes(i === 1 ? ">-<" : `>${formatPoints(e.points, 100)}<`), `${e.url} shows its code score`);
  });
  assert.ok(!text.includes("0 votes") && !/\bELO\b/.test(text.slice(text.indexOf("Placed by"))));
  // The vote-only board, linked and at its own address.
  assert.match(main, /<a href="\/top\/votes"[^>]*>Votes only<\/a>/);
  assert.match(top.html, /<meta name="description" content="Developer portfolios ranked from code checks of each page, refined by people(&#x27;|')s face-off votes\."/);
});

test("a ranked site's own page never says it is not ranked, whatever its tier; a hidden grade says who hid it", { skip }, async () => {
  const pageOf = async (url) => {
    const { status, html } = await get(`/p/${encodeURIComponent(url)}`);
    assert.equal(status, 200, url);
    return { html, text: mainOf(html).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ") };
  };
  const placed = "Started here from the code measurements; people's votes move it from here. Provisional: placed by its code checks until 5 people's votes have counted.";
  const unranked = /Not ranked yet|Every site starts at an ELO/;
  // The last site has a C: its place is told in words, and the letter stands beside its code score.
  const last = await pageOf(WORST.url);
  assert.ok(last.text.includes(placed), last.text.slice(0, 1500));
  assert.doesNotMatch(last.text, unranked);
  assert.match(last.html, /data-code-tier="C/);
  // The first has a letter shown everywhere: the same words.
  const first = await pageOf(BEST.url);
  assert.ok(first.text.includes(placed));
  assert.doesNotMatch(first.text, unranked);
  // The one whose owner hid its grade: nothing of where it stands, the ELO included.
  const hidden = await pageOf(expected[1].url);
  assert.ok(hidden.text.includes("Hidden by its owner") && hidden.text.includes("Its owner chose not to show where it stands. It stays listed and in the face-offs."), hidden.text.slice(0, 1500));
  assert.doesNotMatch(hidden.text, unranked);
  assert.doesNotMatch(hidden.html, /data-code-tier=|>ELO</);
});

test("the leaderboard API serves the same ranked board; the old comparison views are gone", { skip }, async () => {
  const res = await fetch(`${base}/api/leaderboard?limit=5`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.board, "ranked");
  assert.equal(body.total, SITES.length);
  assert.deepEqual(body.rows.map((r) => [r.rank, r.tied, r.url]), expected.slice(0, 5).map((e) => [e.place, e.tied, e.url]));
  assert.equal(body.rows[0].tier, expected[0].tier);
  assert.equal(body.rows[1].tier, null, "a grade its owner hid has no letter");
  assert.equal(body.rows[0].votes, 0);
  assert.equal(body.rows[0].provisional, true);
  assert.equal(body.votes, 0, "practice votes are not counted");
  assert.equal(body.updatedAt, new Date(NOW).toISOString());
  // Whatever view a caller asks for, there is one board.
  const old = await (await fetch(`${base}/api/leaderboard?view=ai&limit=5`)).json();
  assert.deepEqual(old, body);
  const all = await (await fetch(`${base}/api/leaderboard`)).json();
  assert.deepEqual(
    all.rows.filter((r) => r.tier == null).map((r) => r.url),
    expected.filter((e, i) => !isPublicTier(e.tier) || i === 1).map((e) => e.url),
    "a C tier is not public, nor a grade its owner hid"
  );
  for (const view of ["ai", "people", "merged"]) assert.equal((await get(`/top/${view}`)).status, 404, `/top/${view}`);
});

test("the board of people's votes alone stays at /top/votes, labelled Votes only, with a way back", { skip }, async () => {
  const votes = await get("/top/votes");
  assert.equal(votes.status, 200);
  const main = mainOf(votes.html).replace(/\s+/g, " ");
  assert.match(main, /<h1[^>]*>Votes only<\/h1>/);
  assert.ok(main.includes("Ranked by ELO from people's face-off votes alone, with no code checks."));
  assert.match(main, /<a href="\/top"[^>]*>/);
  // The same count as /top: the votes that count, not the practice vote in the log.
  const text = main.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replace(/\s+([.,])/g, "$1");
  assert.ok(text.includes("0 people's votes counted."), text.slice(0, 400));
  assert.ok(!text.includes("votes cast."));
  // An equal ELO shares a place, named once above the tie, and only a place one site holds has a trophy.
  assert.deepEqual([...main.matchAll(/data-shared-place="(\d+)"/g)].map((m) => Number(m[1])), [2, 5]);
  assert.ok(text.includes("2nd place shared by 3, in no order") && text.includes("5th place shared by 2, in no order"), text);
  assert.deepEqual([...main.matchAll(/aria-label="(\w+) trophy, rank/g)].map((m) => m[1]), ["Gold"]);
});

test("the home page's poll still shows your vote and the count after a reload", { skip }, async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const card = page.locator("section[aria-labelledby^='poll-']");
    /** Loads the home page and waits for the card's own read, which starts as it scrolls into view. */
    const read = async (load) => {
      const answered = page.waitForResponse((r) => /\/api\/polls\/[\d-]+\/vote$/.test(r.url()) && r.request().method() === "GET");
      await load();
      await card.scrollIntoViewIfNeeded();
      await answered;
    };
    await read(() => page.goto(`${base}/`));
    const height = () => card.evaluate((e) => e.offsetHeight);
    const unvoted = await height();
    await card.getByRole("button", { name: "Dark" }).click();
    await card.getByText("Thanks. 1 vote so far.").waitFor();
    await read(() => page.reload());
    await card.getByText("Thanks. 1 vote so far.").waitFor({ timeout: 10000 });
    assert.match(await card.innerText(), /100%/);
    // The cached card comes unvoted: the results must take the buttons' room, or the page jumps.
    assert.equal(await height(), unvoted);
  } finally {
    await browser.close();
  }
});

test("the poll's human check takes no room until Cloudflare shows its box, then stands clear of the choices and holds the vote for the tick", { skip }, async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const check = await standInCheck(page);
    const sent = [];
    await page.route("**/api/polls/*/vote", (route) => {
      if (route.request().method() === "GET") return route.fulfill({ json: { mine: null, turnstile: true } });
      sent.push(route.request().postDataJSON());
      return route.fulfill({ json: { mine: 0 } });
    });
    await page.goto(`${base}/`);
    const card = page.locator("section[aria-labelledby^='poll-']");
    const height = () => card.evaluate((e) => e.offsetHeight);
    const plain = await height();
    await card.scrollIntoViewIfNeeded();
    await check.started();
    assert.equal(await height(), plain, "a check that asks nothing takes no room");
    assert.equal(await card.locator("[data-human-tick]").count(), 0);

    await check.ask();
    await card.locator("[data-human-tick]").getByText("Cloudflare wants a quick check first: tick the box.").waitFor();
    const last = await card.getByRole("button", { name: "Light" }).boundingBox();
    const box = await card.locator("[data-check-box]").boundingBox();
    assert.ok(box.y - (last.y + last.height) >= 8, `the box stands clear of the choices: ${box.y - (last.y + last.height)} px`);

    await card.getByRole("button", { name: "Dark" }).click();
    await card.locator("[data-human-tick]").getByText("tick the box and your vote counts.").waitFor();
    await page.clock.runFor(PAST_THE_QUIET_WAIT);
    assert.deepEqual(sent, [], "nothing goes out before the tick");
    assert.equal(await card.getByRole("alert").count(), 0);
    assert.equal(await check.resets(), 0, "the box is left alone while it waits");
    await check.pass("ticked-token");
    await card.getByText("Thanks.").waitFor();
    assert.deepEqual(sent, [{ option: 0, turnstileToken: "ticked-token" }]);
    // The box goes with the choices.
    await check.gone();
  } finally {
    await browser.close();
  }
});

test("a vote in the card's first moment waits to hear whether it needs the check, and a refused one can be sent again", { skip }, async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const check = await standInCheck(page);
    let answerFirstRead;
    const held = new Promise((r) => (answerFirstRead = r));
    const sent = [];
    await page.route("**/api/polls/*/vote", async (route) => {
      if (route.request().method() === "GET") {
        await held;
        return route.fulfill({ json: { mine: null, turnstile: true } });
      }
      sent.push(route.request().postDataJSON().turnstileToken ?? null);
      return sent.length === 1 ? route.fulfill({ status: 403, json: { error: "turnstile_failed" } }) : route.fulfill({ json: { mine: 0 } });
    });
    const firstRead = page.waitForRequest((r) => /\/api\/polls\/[\d-]+\/vote$/.test(r.url()));
    await page.goto(`${base}/`);
    const card = page.locator("section[aria-labelledby^='poll-']");
    const dark = card.getByRole("button", { name: "Dark" });
    await card.scrollIntoViewIfNeeded();
    await firstRead;
    await dark.click();
    await page.clock.runFor(2_000);
    assert.deepEqual(sent, [], "it isn't known yet whether the vote needs the check");

    answerFirstRead();
    await check.started();
    await check.pass("first");
    await card.getByRole("alert").getByText("We couldn't check that you're a person.").waitFor();
    assert.equal(await check.resets(), 1, "that token is spent: a new one is asked for");
    await check.pass("second");
    await dark.click();
    await card.getByText("Thanks.").waitFor();
    assert.deepEqual(sent, ["first", "second"]);
  } finally {
    await browser.close();
  }
});

test("a quick vote is not sent for somebody who voted before, once the poll has closed, or after they left, and waits only a few seconds to hear about it", { skip }, async () => {
  const browser = await chromium.launch();
  try {
    /** Presses "Dark" before the card's first read has an answer; `tell` gives it one. */
    const quickVote = async (answerVote) => {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      const check = await standInCheck(page);
      let tell;
      const held = new Promise((r) => (tell = r));
      const sent = [];
      await page.route("**/api/polls/*/vote", async (route) => {
        if (route.request().method() === "GET") return route.fulfill({ json: await held });
        sent.push(route.request().postDataJSON().turnstileToken ?? null);
        return route.fulfill(answerVote ?? { json: { mine: 0 } });
      });
      const asked = page.waitForRequest("**/api/polls/*/vote");
      await page.goto(`${base}/`);
      const card = page.locator("section[aria-labelledby^='poll-']");
      await card.scrollIntoViewIfNeeded();
      await asked;
      await card.getByRole("button", { name: "Dark" }).click();
      return { page, card, check, sent, tell };
    };
    const closedLine = /^This poll just closed, with \d+ votes?\.$/;

    const voted = await quickVote();
    voted.tell({ mine: 1, open: true, turnstile: true });
    await voted.card.getByText("Thanks.").waitFor();
    await voted.page.clock.runFor(PAST_THE_QUIET_WAIT);
    assert.deepEqual(voted.sent, []);
    assert.equal(await voted.check.running(), false, "nor are they asked to show they are a person");

    const closed = await quickVote();
    closed.tell({ mine: null, open: false, turnstile: true });
    await closed.card.getByText(closedLine).waitFor();
    assert.equal(await closed.card.getByRole("button").count(), 0, "the choices give way to the results");
    await closed.page.clock.runFor(PAST_THE_QUIET_WAIT);
    assert.deepEqual(closed.sent, []);
    assert.equal(await closed.check.running(), false);

    const closing = await quickVote({ status: 410, json: { error: "closed" } });
    closing.tell({ mine: null, open: true, turnstile: true });
    await closing.check.started();
    await closing.check.pass("just late");
    await closing.card.getByText(closedLine).waitFor();
    assert.deepEqual(closing.sent, ["just late"]);
    await closing.check.gone();

    const left = await quickVote();
    await leaveFor(left.page, "Top", "/top");
    left.tell({ mine: null, open: true, turnstile: true });
    await left.page.clock.runFor(PAST_THE_QUIET_WAIT);
    assert.deepEqual(left.sent, []);
    assert.equal(await left.check.running(), false);

    const slow = await quickVote();
    await slow.page.clock.runFor(6_000);
    await slow.check.started();
    await slow.check.pass("slow");
    await slow.card.getByText("Thanks.").waitFor();
    assert.deepEqual(slow.sent, ["slow"], "a read that doesn't come holds the vote up for five seconds, no longer");
  } finally {
    await browser.close();
  }
});

test("How grading works and the home page say a tier starts from code checks and people's votes refine it", { skip }, async () => {
  const grading = await get("/grading");
  assert.equal(grading.status, 200);
  const main = mainOf(grading.html);
  for (const text of [
    "Until 5 people's votes have counted, a place is marked Provisional: it comes from the code checks alone.",
    "so one lucky win never puts it in the top 10.",
    "Two portfolios share a place only when they have the same points and the same rating from votes; the leaderboard lists them together under it.",
    "Equal points start level and share a place until votes set them apart; who was measured first never counts.",
    "Your tier starts from code checks of your page, its speed and its share card. People's face-off votes refine it from there.",
    "No AI model grades a page.",
    "Your tier is your place in the ranking",
    "People's face-off votes refine it from there: a signed-in vote moves the two portfolios it compares, the winner up and the loser down.",
    "A practice vote moves nothing.",
    "No AI vote counts and no AI comparison runs: only people",
    "Votes are what move a place after its start.",
    "Points from automated checks",
    "From code checks to a tier",
    "Sets your tier, once a day",
    `Ranked against ${SITES.length} portfolios today.`,
  ]) {
    assert.ok(main.replace(/\s+/g, " ").includes(text), `/grading says "${text}"`);
  }
  for (const old of OLD_PROMISES) assert.doesNotMatch(main, old);
  // Sentences that stopped being true: no page says that wording for a C or D, no page breaks the score down
  // item by item, and nobody can ask for a re-grade by AI any more (the owner checks a page again instead).
  const said = main.replace(/\s+/g, " ");
  for (const gone of [/only the owner sees the letter/, /Graded, below the top tiers/, /own breakdown/, /quickest points to gain/, /worth the most points first/, /share your page so people vote/, /in your own design/, /Re-grade/, /On a grade report/]) {
    assert.doesNotMatch(said, gone);
  }
  for (const text of [
    "A site added through Add your portfolio also waits until a person has looked at it.",
    "Lists and share cards show tiers SSS to B−. A C or D letter is shown only on the portfolio's own page and report, beside its code score.",
    "Your portfolio's page shows its Code checks score out of 100 and what to fix.",
    "Face-offs show listed portfolios in pairs.",
    "claim your page and press “Check again” (at most once an hour)",
    "A portfolio's page and its report card show the same place.",
  ]) {
    assert.ok(said.replaceAll("&ldquo;", "“").replaceAll("&rdquo;", "”").includes(text), `/grading says "${text}"`);
  }

  // The FAQ on Browse: sign-in is not only GitHub, stars need an account, the speed test does not run when a page opens.
  const browse = (await get("/browse")).html.replaceAll("<!-- -->", "");
  for (const text of [
    "sign in with GitHub or a link sent to your email",
    "Signed in, you earn one ⭐ every 5 votes and can keep up to 5.",
    "Why are face-offs screenshots, not the live site?",
    "24 hours later it leaves the list, voting and the leaderboard for good; until then you can cancel.",
    "it gets a rank and joins the face-offs after a person has looked at it.",
  ]) {
    assert.ok(mainOf(browse).includes(text), `the FAQ says "${text}"`);
  }
  assert.doesNotMatch(mainOf(browse), /run live and are cached|is what makes a crowd ranking trustworthy|judge screenshots/);

  const home = await get("/");
  assert.equal(home.status, 200);
  assert.ok(home.html.includes("By code checks, until votes move them"), "the home page's Top 10 names its order");
  assert.ok(home.html.includes("Code checks set where each one starts; your votes in face-offs move it from there."));
  // The Top 10 shows the same letters /top shows: none for the grade its owner hid.
  const from = home.html.indexOf('id="top10"');
  const top10 = home.html.slice(from, home.html.indexOf("</ol>", from));
  assert.equal([...top10.matchAll(/role="img" aria-label="Tier [AB]( plus| minus)?"/g)].length, expected.slice(0, 10).filter((e, i) => isPublicTier(e.tier) && i !== 1).length);
  // The Live card counts what /top counts, and says nothing about AI grading.
  const homeText = mainOf(home.html).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  // Its numbers roll in on the client (an odometer), so read the value the page hands the card.
  assert.match(home.html, new RegExp(`Ranked by code checks[^}]{0,40}value[^}]{0,8}"${SITES.length}\\\\?"`), "the Live card counts the ranked portfolios");
  assert.ok(!homeText.includes("Graded by AI"));
  // Two counts, named: what is ranked (the same number as /top) and what is listed. No other count stands for either.
  const plain = homeText.replaceAll("<!-- -->", "");
  assert.ok(home.html.replaceAll("<!-- -->", "").includes(`${SITES.length} portfolios ranked by code checks and votes`), "the hero names the ranked count");
  assert.match(plain, /[\d,]+ community-curated portfolios listed\./);
  assert.doesNotMatch(plain, /how [\d,]+ portfolios get a grade and a rank/);
  // The only vote in the log is a practice one, so no vote count shows, this week's included.
  assert.ok(!home.html.includes("Votes this week"), "practice votes are not counted as this week's votes");
  // No Gemini label or promise is left on the home page.
  // (The About card sits beside the portfolio of the day, so it shows only when there is one.)
  assert.ok(!homeText.includes("What Gemini judges"));
  if (homeText.includes("About PortfolioRank")) assert.ok(homeText.includes("What the code checks"));
  assert.ok(homeText.includes("Recently measured") && homeText.includes("Code checks"), "the recent card names code checks");
  // Except the grade form's own note (components/grade/FreeTierNote.tsx): the grader does run on Gemini, and it
  // shows only with GRADER_ENABLED, which this harness turns on and production has off.
  const gemini = homeText.replace(/Grades run on Google Gemini\S{1,6}s free tier\.[^.]*your own Gemini key\./, "").search(/\bGemini\b/);
  assert.equal(gemini, -1, `the home page names no AI model: "${homeText.slice(Math.max(0, gemini - 120), gemini + 60)}"`);
  // The Top 10 names a shared place once, as /top does, and says when it lists only part of the tie.
  const inTen = tiesOf(expected).filter((t) => t.from < 10);
  assert.deepEqual([...top10.matchAll(/data-shared-place="(\d+)"/g)].map((m) => Number(m[1])), inTen.map((t) => t.place));
  const top10Text = top10.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replace(/\s+,/g, ",");
  for (const t of inTen) {
    const shown = Math.min(t.n, 10 - t.from);
    assert.ok(top10Text.includes(`shared by ${t.n}, ${shown < t.n ? `${shown} shown, ` : ""}in no order`), `the tie at ${t.place}: ${top10Text}`);
  }
  assert.doesNotMatch(top10, />=\d+</);
  for (const old of OLD_PROMISES) assert.doesNotMatch(mainOf(home.html), old);
});

test("How it works is short and true: four steps, no video promised", { skip }, async () => {
  const how = await get("/how");
  assert.equal(how.status, 200);
  const text = mainOf(how.html).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  for (const step of ["1. A portfolio joins the list", "2. Code checks it", "3. People vote", "4. Its place sets its tier"]) assert.ok(text.includes(step), step);
  assert.ok(text.includes("That score sets where the portfolio starts.") && text.includes("Once a portfolio has 5 votes, they move its place too."));
  assert.doesNotMatch(text, /video|coming soon/i);
  for (const old of OLD_PROMISES) assert.doesNotMatch(text, old);
});

test("showing tiers creates no comparison table and asks no AI", { skip }, async () => {
  const tables = new Set((await db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")).rows.map((r) => String(r.name)));
  // The retired comparison boards' tables and the removed change detection's are not created any more.
  for (const t of ["site_ratings", "rank_history", "ranking_runs", "comparisons", "rating_resets", "site_fingerprints"]) assert.ok(!tables.has(t), `${t} is not created`);
  // Every place came from the points: no face-off counted for anyone.
  const t = (await db.execute("SELECT COUNT(*) AS n, SUM(seeded) AS seeded, SUM(faceoffs) AS faceoffs, SUM(votes) AS votes FROM tier_ratings WHERE member = 1")).rows[0];
  assert.deepEqual([Number(t.n), Number(t.seeded), Number(t.faceoffs), Number(t.votes)], [SITES.length, SITES.length, 0, 0]);
  assert.equal(Number((await db.execute("SELECT COUNT(*) AS n FROM portfolios WHERE ai_rubric IS NOT NULL AND json_extract(ai_rubric, '$.model') IS NOT NULL")).rows[0].n), 0, "no site has a Gemini grade");
});

// Last, because it changes the order: people's votes are what refine a place after its start.
test("one win never lifts a site into the top 10; from its fifth vote, people's votes refine the order", { skip }, async () => {
  const rowsNow = async () => (await (await fetch(`${base}/api/leaderboard`)).json()).rows;
  const place = (rows, url) => rows.find((r) => r.url === url);
  const at = new Date(NOW).toISOString();
  // The last site beats the first: one win, and it is still last (owner, 2026-12-13).
  assert.ok(await applyFaceoff(db, { winner: WORST.url, loser: BEST.url, at }));
  let rows = await rowsNow();
  assert.equal(place(rows, WORST.url).rank, expected.at(-1).place, "one win: the place still comes from the code checks");
  assert.equal(place(rows, BEST.url).rank, 1);
  assert.deepEqual([place(rows, WORST.url).votes, place(rows, BEST.url).votes], [1, 1]);
  assert.equal(place(rows, WORST.url).provisional, true);
  // Four more wins against the top of the board: at its fifth vote all five count, and it climbs.
  for (const e of expected.slice(1, 5)) assert.ok(await applyFaceoff(db, { winner: WORST.url, loser: e.url, at }));
  rows = await rowsNow();
  assert.equal(place(rows, WORST.url).votes, 5);
  assert.equal(place(rows, WORST.url).provisional, false);
  assert.ok(place(rows, WORST.url).rank < expected.at(-1).place, `the winner moved up, to ${place(rows, WORST.url).rank}`);
  assert.equal(place(rows, WORST.url).tied, false, "with its own votes it shares a place with no one");
  // Nobody else's vote count changed.
  assert.equal(rows.filter((r) => r.votes > 0).length, 6);
});
