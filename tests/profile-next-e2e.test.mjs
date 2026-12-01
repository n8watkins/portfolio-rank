// The redesigned profile at /p/<address>/next, end to end against the running
// production build (scripts/test-e2e.sh, which turns PROFILE_NEXT and the
// other switches on): it renders a listed site's real report from its saved
// checks, stored exactly as production stores them (the cache value without a
// time, the time in the row's `at`), says noindex in its metadata and its
// X-Robots-Tag header, is in no sitemap and linked from nowhere (the current
// profile is unchanged), and has its card. The first five seconds card shows
// from the seeded facts.first_five, first and full width, with no sideways
// scroll on a phone or a desktop (PN_SHOTS_DIR saves screenshots of it). The
// Design card shows from the seeded facts.design, at the head of the second
// column on a desktop and in the tiles' order on a phone (screenshots too),
// and the Writing card from the seeded facts.writing, under it.
// Two more servers on the same build:
// production's switches (TOOLS_ENABLED, GAMES_V2 and RANKING_V2 off) with the
// page on, where it says only what is true there; and the page off, where it
// and its card answer 404.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { spawn } from "node:child_process";
import { createClient } from "@libsql/client";
import feed from "../data/feed.json" with { type: "json" };
import { migrate } from "../lib/schema.mjs";
import { makeReading, withReading } from "../pipeline/cookie-check.mjs";
import { chromium } from "playwright";

const cookieFixtures = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "fixtures", "cookie-check", "readings.json"), "utf8"));

const BASE = process.env.E2E_BASE_URL;
const DB_URL = process.env.E2E_DB_URL;
const on = process.env.PROFILE_NEXT === "true";
const skip = !BASE || !DB_URL || !on;
const built = fs.existsSync(path.join(process.cwd(), ".next", "BUILD_ID"));
// Listed sites no other test renders; each server renders its own (they share the build's page cache).
const SITE = feed[1300];
const OFF_SITE = feed[1301];
const PROD_SITE = feed[1302];
const ADDED = "https://profile-next-added.example";
const nextPath = (url) => `/p/${encodeURIComponent(url)}/next`;
// When the checks were saved: the row's `at`, as lib/cache.ts stores it.
const INSPECT_AT = Date.parse("2026-11-20T10:00:00Z");
const PSI_AT = Date.parse("2026-11-23T09:30:00Z");

/** One view of the first five seconds as the capture stores it (pipeline/first-five.mjs). */
const ffView = (at5, intro, applied) => ({ state: "measured", at: "2026-11-22T08:00:00.000Z", applied, at5: { atMs: 5003, ...at5 }, later: null, intro });

async function seed(db, url, { firstFive = false, design = false, writing = false } = {}) {
  const facts = {
    v: 4,
    final_url: url,
    own_domain: true,
    resume: false,
    github: true,
    contact: true,
    footer_year: 2026,
    builder: null,
    project_links: {
      checked: 4,
      ok: 1,
      broken: 2,
      blocked: 1,
      // The links themselves, as the capture stores them (pipeline/facts.mjs checkLinks).
      items: [
        { url: "https://chess.example.dev/", name: "Chess engine", kind: "outbound", verdict: "ok" },
        { url: "https://github.com/someone/gone", name: null, kind: "outbound", verdict: "broken" },
        { url: "https://old.example.dev/demo", name: "Old demo", kind: "outbound", verdict: "broken" },
        { url: "https://shop.example.dev/", name: "Shop", kind: "outbound", verdict: "blocked" },
        // Not counted: never listed, only named in the counts line.
        { url: "https://firstnaukri.example.com/contests/codequezt-contest-sharp-3-with-a-very-long-path-name/leaderboard", name: "View →", kind: "outbound", verdict: "not_counted" },
        // A real name with a long address: the address line under it stays on one line.
        { url: "https://firstnaukri.example.com/contests/codequezt-contest-sharp-3-with-a-very-long-path-name/entries", name: "Contest platform", kind: "outbound", verdict: "ok" },
      ],
    },
    measured_at: "2026-11-22T08:00:00Z",
    // The cookie check's reading as the capture stores it: Google Analytics and Hotjar cookies on arrival, no banner.
    privacy: withReading(null, makeReading({ ...cookieFixtures["no-consent-cookies"], at: new Date("2026-11-22T08:00:00Z") })),
    // The first five seconds: on the phone still a loader at five seconds (no name, no way), on the desktop the site.
    ...(firstFive
      ? {
          first_five: {
            v: 1,
            mobile: ffView({ biggest: "Loading the portfolio 87%", nameHit: null, way: null, wayKind: null, words: 4 }, true, "412x823 at 1.75x; 562.5 ms latency, 1474.56 Kbps down, 675 Kbps up; CPU 4x slower"),
            desktop: ffView({ biggest: "Hi, I build calm interfaces for busy people and their very long headlines", nameHit: "someone", way: "Get in touch", wayKind: "contact", words: 64 }, false, "1440x900 at 1x; no throttling"),
          },
        }
      : {}),
    // The design reading (pipeline/design.mjs) as the capture stores it: a dark page with a light switch, one
    // block short of the contrast minimum, parts that appear as you scroll.
    ...(design
      ? {
          design: {
            v: 1,
            state: "measured",
            at: "2026-11-22T08:00:00.000Z",
            ms: 61,
            colours: [
              { hex: "#141a23", share: 89.4 },
              { hex: "#2c333b", share: 3.2 },
              { hex: "#646b76", share: 3.1 },
              { hex: "#86888a", share: 0.7 },
              { hex: "#e7e6e7", share: 0.7 },
              { hex: "#10b77f", share: 0.7 },
              { hex: "#454b55", share: 0.6 },
            ],
            pageBg: "#0e131b",
            pageBgDark: "#0e131b",
            followsSystem: false,
            toggle: "Switch to light theme",
            contrast: { checked: 48, failed: 1, unknown: 136, unseen: 0, worst: { ratio: 1.98, fg: "#ffffff", bg: "#25d366", text: "WhatsApp", need: 4.5 } },
            motion: { ongoingChangedPct: 0, cssAnimations: ["spin", "shimmer"], cssAnimationCount: 15, transitions: 28, hiddenUntilRevealed: 29, revealedOnScroll: 29, canvases: 0, videos: 0, reducedMotionRules: 4, sheetsUnread: 0 },
          },
        }
      : {}),
    // The writing reading (pipeline/writing.mjs) as the capture stores it: a long home page in small 14 px text, a blog.
    ...(writing
      ? {
          writing: {
            v: 1,
            state: "measured",
            at: "2026-11-22T08:00:00.000Z",
            ms: 140,
            words: 4527,
            paragraphs: 88,
            avgPara: 39,
            bodySize: 14,
            lineHeight: 1.62,
            bodyFrom: "paragraphs",
            charsPerLine: 40,
            smallTextShare: 2.1,
            blog: { href: "https://blog.example.dev/", text: "Blog" },
          },
        }
      : {}),
  };
  await db.execute({
    sql: "INSERT INTO portfolios (url, status, facts) VALUES (?, 'live', ?) ON CONFLICT(url) DO UPDATE SET status = 'live', health = NULL, facts = excluded.facts",
    args: [url, JSON.stringify(facts)],
  });
  // The values as the polish check and Lighthouse save them: no time inside.
  const inspect = { ok: true, finalUrl: url, https: true, customDomain: true, description: "A developer.", ogImage: null, ogImageLoads: false, githubUrl: "https://github.com/someone", hasResume: false, hasContact: true, copyrightYear: 2026 };
  // Lighthouse with its Largest Contentful Paint: one run on the phone, the average of two on the desktop.
  const lcp = (ms) => [{ id: "largest-contentful-paint", label: "Largest Contentful Paint", value: `${(ms / 1000).toFixed(1)} s`, score: 0.5, numeric: ms }];
  const psi = { ok: true, strategy: "mobile", scores: { performance: 71, accessibility: 92, seo: 100, "best-practices": 96 }, metrics: lcp(3400) };
  const psiDesktop = { ok: true, strategy: "desktop", scores: { performance: 98, accessibility: 92, seo: 100, "best-practices": 96 }, metrics: lcp(1100), runs: 2, runsAttempted: 2 };
  for (const [k, v, at] of [[`inspect:${url}`, inspect, INSPECT_AT], [`psi:${url}`, psi, PSI_AT], [`psi-desktop:${url}`, psiDesktop, PSI_AT]]) {
    await db.execute({ sql: "INSERT OR REPLACE INTO cache (k, v, at) VALUES (?, ?, ?)", args: [k, JSON.stringify(v), at] });
  }
}

before(async () => {
  if (skip) return;
  const db = createClient({ url: DB_URL, timeout: 10000 });
  await migrate(db);
  await seed(db, SITE.url, { firstFive: true, design: true, writing: true });
  await seed(db, PROD_SITE.url);
  // A site added through "Add your portfolio" (TOOLS_ENABLED, on in this run): known by its grade job, not listed.
  const now = new Date().toISOString();
  await db.execute({
    sql: "INSERT OR REPLACE INTO grade_jobs (id, url, site_key, status, created_at, updated_at) VALUES ('profileNextAdded000001', ?, ?, 'queued', ?, ?)",
    args: [ADDED, new URL(ADDED).hostname, now, now],
  });
});

test("a site added through the tools and not in the face-offs shows \"?\", as today's profile does", { skip }, async () => {
  const { res, html } = await page(BASE, ADDED);
  assert.equal(res.status, 200);
  const main = mainOf(html);
  assert.ok(main.includes("Not ranked yet"), "not ranked");
  assert.ok(main.includes("It joins the face-offs once it&#x27;s graded."));
  assert.ok(!main.includes("votes so far") && !main.includes(">ELO<"), "no ELO for a site not in the face-offs");
});

// React separates neighbouring text with <!-- --> markers; the text a visitor reads has none.
const page = async (base, url) => {
  const res = await fetch(base + nextPath(url));
  return { res, html: (await res.text()).replaceAll("<!-- -->", "") };
};
const mainOf = (html) => html.slice(html.indexOf("<main"), html.indexOf("</main>"));

test("with the switch on: the report from the saved checks, the actions, the claim card; noindex", { skip }, async () => {
  const { res, html } = await page(BASE, SITE.url);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("x-robots-tag") ?? "", /noindex/);
  assert.match(html, /<meta name="robots" content="noindex, nofollow"\/>/);
  assert.ok(!html.includes("application/ld+json"), "no structured data");
  assert.ok(html.includes(`>${SITE.name}</h1>`), "the name");
  for (const text of [
    "The report",
    // The newest saved check shown, from the rows' `at`.
    "Checked on 23 Nov 2026. No AI.",
    "Google Lighthouse, 0 to 100; 90 and up is good. Run on 23 Nov 2026.",
    // The product's words (pipeline/facts.mjs projectLinksText): the link behind a bot check is out of the total.
    "1 of 3 project links load",
    "1 behind a bot check.",
    // The checked links themselves, each a link that opens in a new tab and passes no ranking credit.
    'href="https://chess.example.dev/" target="_blank" rel="noopener noreferrer nofollow ugc">Chess engine</a>',
    'href="https://github.com/someone/gone" target="_blank" rel="noopener noreferrer nofollow ugc" title="github.com/someone/gone">github.com/someone/gone</a>',
    ' title="firstnaukri.example.com/contests/codequezt-contest-sharp-3-with-a-very-long-path-name/entries">firstnaukri.example.com/contests/codequezt-contest-sharp-3-with-a-very-long-path-name/entries</span>',
    "Does not load",
    "Behind a bot check",
    "Run this test",
    // The cookie check's reading, in Basics: the site's own tracking started before a choice.
    "Tracks before asking",
    "On our visit on 22 Nov 2026 from the United States,",
    "No cookie banner offering a choice was found on the page.",
    "Copy a prompt to fix this",
    "Is this your portfolio? Claim it or share it",
    // TOOLS_ENABLED is on in this run: the newer claim flow.
    "First prove it&#x27;s yours: put a short code we give you on your site. Then you can re-check it, hide its grade or remove it.",
    "press Verify.",
  ]) {
    assert.ok(html.includes(text), `shows "${text}"`);
  }
  for (const r of ["Link your resume from the home page.", "Add a share image", "Fix or remove the 2 project links that do not load.", "Ask before tracking visitors: start ", "Speed up the page on mobile: Lighthouse gives it 71 of 100."]) {
    assert.ok(html.includes(r), `recommends "${r}"`);
  }
  // Each fix is said once, on its card: the list at the bottom is gone, and the prompt stays at the top.
  assert.ok(!html.includes("What we recommend changing") && !html.includes("Copy as a prompt") && !html.includes("pn-recs"), "no list of recommendations at the bottom");
  // Every card lists its fixes in a strip, and its header pill says what its tile says.
  {
    const ids = [...new Set([...html.matchAll(/href="#pn-card-([a-z0-9]+)"/g)].map((m) => m[1]))];
    assert.ok(ids.length >= 5, "the tiles are there");
    const pillOf = (chunk) => (/<span class="(?:[^"]*[\s_])?vd(?:[\s_][^"]*)?">([^<]*)<\/span>/.exec(chunk) ?? [])[1];
    for (const id of ids) {
      const tileAt = html.indexOf(`href="#pn-card-${id}"`);
      const tile = html.slice(tileAt, html.indexOf("</a>", tileAt));
      const card = html.slice(html.indexOf(`id="pn-card-${id}"`));
      const article = card.slice(0, card.indexOf("</article>"));
      const head = article.slice(0, article.indexOf("</h3>") + 400);
      assert.ok(pillOf(tile), `the ${id} tile has a verdict`);
      assert.equal(pillOf(head), pillOf(tile), `the ${id} header says what its tile says`);
      const n = (pillOf(tile).match(/^(\d+) things? to fix$/) ?? [])[1];
      const at = article.indexOf('aria-label="What to fix"');
      assert.equal(at >= 0, Boolean(n), `the ${id} card has a strip exactly when it has fixes`);
      if (n) assert.equal([...article.slice(at, article.indexOf("</ul>", at)).matchAll(/<li>/g)].length, Number(n), `the ${id} strip has ${n} lines`);
    }
  }
  assert.ok(html.includes(`href="https://pagespeed.web.dev/analysis?url=${encodeURIComponent(SITE.url)}&amp;form_factor=mobile"`), "the PageSpeed link");
  assert.ok(html.includes(`href="/claim?url=${encodeURIComponent(SITE.url)}"`), "the claim link");
  // No score, no points, no Gemini card, nothing unmeasured, and no promise about what a shared link shows.
  const main = mainOf(html);
  for (const gone of ["of 100 points", "Code checks score", "Gemini", "Other portfolios in this tier", "Mobile only", "What people see when the link is posted", "this card goes with the link", "Browse filter", "Has a blog"]) {
    assert.ok(!main.includes(gone), `does not show "${gone}"`);
  }
  // The writing, from the capture's facts.writing: a row each, the sample inside the Body text row, its fixes counted on its tile.
  for (const text of [
    ">Writing</h3>",
    'style="font-size:14px;line-height:1.62;max-width:min(100%, 308px)">This is how a paragraph reads on this site: its text size, its spacing and about how wide its lines run.</div>',
    "Words on the home page",
    ">4,527<",
    "Under about 1,000 reads easily.",
    "Average paragraph",
    ">39 words<",
    "Body text",
    ">14 px, small<",
    "Line height 1.62. Comfortable is 16 px or larger with a line height of 1.4 to 1.8.",
    "Line length on mobile",
    ">40 characters<",
    "30 to 50 characters a line is comfortable on mobile.",
    'href="https://blog.example.dev/" target="_blank" rel="noopener noreferrer nofollow ugc">Open the blog',
    "Raise the body text size: the most common size is 14 px.",
    "Shorten the home page: it has 4,527 words.",
  ]) {
    assert.ok(main.includes(text), `the writing card shows "${text}"`);
  }
  const writingTile = main.slice(main.indexOf('href="#pn-card-writing"'), main.indexOf("</a>", main.indexOf('href="#pn-card-writing"')));
  assert.ok(writingTile.includes("Writing") && writingTile.includes("2 things to fix"), `the writing tile counts its fixes: ${writingTile}`);
  // The fix strip at the top of the card lists the same sentences.
  const strip = (id) => {
    const card = main.slice(main.indexOf(`id="pn-card-${id}"`));
    const at = card.indexOf('aria-label="What to fix"');
    return at < 0 || at > card.indexOf("</article>") ? [] : [...card.slice(at, card.indexOf("</ul>", at)).matchAll(/<span>([^<]*)<\/span>/g)].map((m) => m[1]);
  };
  assert.deepEqual(strip("writing"), ["Shorten the home page: it has 4,527 words.", "Raise the body text size: the most common size is 14 px."]);
  assert.ok(strip("basics").includes("Link your resume from the home page."), "Basics lists its fixes in a strip too");
  // The sample opens inside the Body text row, after its text.
  const body = main.slice(main.indexOf('data-fact="body"'), main.indexOf('data-fact="line"'));
  assert.ok(body.indexOf("Comfortable is 16 px") > 0 && body.indexOf("This is how a paragraph reads") > body.indexOf("Comfortable is 16 px"), "the sample is in the Body text detail");
  // Its recommendations come after text contrast, before the Lighthouse scores.
  const order = ["Fix text contrast:", "Shorten the home page:", "Raise the body text size:", "Speed up the page on mobile:"].map((t) => main.indexOf(t));
  assert.deepEqual([...order].sort((a, b) => a - b), order, `in order: ${order}`);
  // The design, from the capture's facts.design: the main colours as a slim strip, then a row each, its fix counted on its tile.
  for (const text of [
    ">Design</h3>",
    'aria-label="Main colours: #141a23 89%, #2c333b 3%, #646b76 3%, #86888a under 1%, #e7e6e7 under 1%, #10b77f under 1%, #454b55 under 1%"',
    'title="#141a23, 89%"',
    'title="#10b77f, under 1%"',
    "<b>89%</b>",
    "<b>&lt;1%</b>",
    "Text contrast",
    "1 of 48 blocks fall short",
    "Worst: “WhatsApp” ",
    'style="color:#ffffff;background:#25d366" role="img" aria-label="text colour #ffffff on #25d366">Aa</span>',
    " 1.98 to 1, where 4.5 to 1 is the minimum. 136 more sit on a picture or gradient and were not checked.",
    "Light or dark",
    "Dark, with a light switch",
    "Animation",
    "Parts appear as you scroll, a spinning effect, a shimmer effect. Calms down for visitors who ask for less motion.",
    "Fix text contrast: 1 of the 48 text blocks falls below the minimum.",
  ]) {
    assert.ok(main.includes(text), `the design card shows "${text}"`);
  }
  const designTile = main.slice(main.indexOf('href="#pn-card-design"'), main.indexOf("</a>", main.indexOf('href="#pn-card-design"')));
  assert.ok(designTile.includes("Design") && designTile.includes("1 thing to fix"), `the design tile counts its fix: ${designTile}`);
  assert.deepEqual(strip("design"), ["Fix text contrast: 1 of the 48 text blocks falls below the minimum."]);
  assert.ok(!main.includes("<small>#141a23</small>"), "the hex is not drawn on the swatch");
  assert.ok(!main.includes("How clearly text stands out from its background."), "no def under Text contrast");
  // The first five seconds, from the capture's facts.first_five and the stored Lighthouse results: the first card.
  assert.ok(main.indexOf(">First five seconds</h3>") > 0 && main.indexOf(">First five seconds</h3>") < main.indexOf(">Basics</h3>"), "the first card");
  for (const text of [
    "The first screen at five seconds, no scrolling. Mobile on a slow connection, Desktop on a fast one.",
    ">Mobile</span>",
    ">Desktop</span>",
    "The first screen says</th>",
    "“Loading the portfolio 87%”",
    "“Hi, I build calm interfaces for busy people and their very long headlines”",
    "Your name is visible",
    "A way to reach you or see your work is visible",
    "Still on an intro or loading",
    "Main content appears after<small>Under 2.5 s is good.</small>",
    "3.4 s",
    "1.1 s",
    "Show your name on the first screen on mobile.",
    "Shorten or remove the intro: on mobile the first screen is still loading after five seconds.",
  ]) {
    assert.ok(main.includes(text), `the first five seconds shows "${text}"`);
  }
  // Counted like the others: its tile carries the verdict, and its fix strip lists the two fixes.
  const tile = main.slice(main.indexOf('href="#pn-card-first5"'), main.indexOf("</a>", main.indexOf('href="#pn-card-first5"')));
  assert.ok(tile.includes("First five seconds") && tile.includes("2 things to fix"), `the tile counts its fixes: ${tile}`);
  assert.deepEqual(strip("first5"), ["Show your name on the first screen on mobile.", "Shorten or remove the intro: on mobile the first screen is still loading after five seconds."]);
  // The Mobile card: no table, the ring and the scores listed beside it, one note.
  const mobileCard = main.slice(main.indexOf('id="pn-card-mobile"'));
  assert.ok(!mobileCard.slice(0, mobileCard.indexOf("</article>")).includes("<table"), "no table in the Mobile card");
  assert.ok(mobileCard.includes('aria-label="Other scores"') && mobileCard.includes("Best practices") && !mobileCard.includes("Safe, current web code."));
  const card = await fetch(`${BASE}${nextPath(SITE.url)}/card`);
  assert.equal(card.status, 200);
  assert.equal(card.headers.get("content-type"), "image/png");
  assert.ok((await card.arrayBuffer()).byteLength > 5000);
});

test("the first five seconds card on a phone and a desktop: no sideways scroll, every row in its place", { skip }, async () => {
  const browser = await chromium.launch({ args: ["--mute-audio"] });
  try {
    for (const width of [390, 1280]) {
      const ctx = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 2, reducedMotion: "reduce" });
      const p = await ctx.newPage();
      await p.goto(BASE + nextPath(SITE.url), { waitUntil: "load" });
      const card = p.locator("#pn-card-first5");
      await card.scrollIntoViewIfNeeded();
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0, `no sideways scroll at ${width}`);
      // The card fits its column: no cell sticks out of it.
      const over = await card.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return [...el.querySelectorAll("th, td, p")].filter((c) => c.getBoundingClientRect().right > r.right + 0.5).length;
      });
      assert.equal(over, 0, `nothing sticks out of the card at ${width}`);
      assert.deepEqual(await card.locator("tbody th").evaluateAll((ths) => ths.map((t) => t.firstChild.textContent)), [
        "The first screen says",
        "Your name is visible",
        "A way to reach you or see your work is visible",
        "Still on an intro or loading",
        "Main content appears after",
      ]);
      // On a wide screen the card runs the full width of the report, above the two columns.
      if (width >= 760) {
        const [cw, rw] = await p.evaluate(() => [document.getElementById("pn-card-first5").getBoundingClientRect().width, document.getElementById("pn-card-basics").parentElement.parentElement.getBoundingClientRect().width]);
        assert.ok(Math.abs(cw - rw) < 1, `full width: ${cw} of ${rw}`);
      }
      // Screenshots for a person to look at, when asked for (PN_SHOTS_DIR).
      if (process.env.PN_SHOTS_DIR) {
        fs.mkdirSync(process.env.PN_SHOTS_DIR, { recursive: true });
        // A tall window with the card well below the header, so neither fixed bar covers it.
        await p.setViewportSize({ width, height: 2400 });
        await p.evaluate(() => window.scrollTo(0, document.getElementById("pn-card-first5").getBoundingClientRect().top + window.scrollY - 300));
        await card.screenshot({ path: path.join(process.env.PN_SHOTS_DIR, `first5-card-${width}.png`) });
        await p.screenshot({ path: path.join(process.env.PN_SHOTS_DIR, `first5-page-${width}.png`), fullPage: true });
      }
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
});

/** On a wide screen the cards sit in two columns that end close together (lib/profile-next/columns.mjs), the first five seconds above them, and every card keeps the order Basics, Design, Writing, Projects, Mobile within its column. */
async function levelColumns(p) {
  const cards = await p.evaluate(() =>
    [...document.querySelectorAll("article[id^='pn-card-']")].map((a) => {
      const r = a.getBoundingClientRect();
      return { id: a.id.replace("pn-card-", ""), left: Math.round(r.left), top: r.top + window.scrollY, bottom: r.bottom + window.scrollY };
    }),
  );
  const first5 = cards.find((c) => c.id === "first5");
  const rest = cards.filter((c) => c.id !== "first5");
  assert.ok(rest.every((c) => c.top > first5.bottom - 1), "the first five seconds is on top");
  const lefts = [...new Set(rest.map((c) => c.left))].sort((a, b) => a - b);
  assert.equal(lefts.length, 2, "two columns");
  const order = ["basics", "design", "writing", "projects", "mobile"];
  const ends = lefts.map((x) => {
    const col = rest.filter((c) => c.left === x).sort((a, b) => a.top - b.top);
    assert.deepEqual(col.map((c) => c.id), order.filter((id) => col.some((c) => c.id === id)), "a column keeps the card order");
    return col.at(-1).bottom;
  });
  assert.ok(Math.abs(ends[0] - ends[1]) < 80, `the columns end close together: ${ends.map(Math.round)}`);
}

test("the design card on a phone and a desktop: in the level columns, keeps the tiles' order on a phone, opens in place", { skip }, async () => {
  const browser = await chromium.launch({ args: ["--mute-audio"] });
  try {
    for (const width of [390, 1280]) {
      const ctx = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 2, reducedMotion: "reduce" });
      const p = await ctx.newPage();
      await p.goto(BASE + nextPath(SITE.url), { waitUntil: "load" });
      const card = p.locator("#pn-card-design");
      await card.scrollIntoViewIfNeeded();
      if (width >= 760) await levelColumns(p);
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0, `no sideways scroll at ${width}`);
      assert.deepEqual(await card.locator("[data-fact]").evaluateAll((rows) => rows.map((r) => r.getAttribute("data-fact"))), ["contrast", "theme", "anim"]);
      // Every row's detail opens in place; the light or dark row has none.
      for (const s of await card.locator("summary").all()) await s.click();
      assert.equal(await card.locator("details[open]").count(), 2);
      const over = await card.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return [...el.querySelectorAll("span, p, b, small, i")].filter((c) => c.getBoundingClientRect().right > r.right + 0.5).length;
      });
      assert.equal(over, 0, `nothing sticks out of the card at ${width}`);
      const top = (id) => p.evaluate((i) => document.getElementById(i).getBoundingClientRect().top, id);
      if (width < 760) {
        // On a phone the cards keep the tiles' order: Design comes after Basics and before Writing.
        assert.ok((await top("pn-card-design")) > (await top("pn-card-basics")), "after the Basics card");
        assert.ok((await top("pn-card-design")) < (await top("pn-card-writing")), "before the Writing card");
      }
      if (process.env.PN_SHOTS_DIR) {
        fs.mkdirSync(process.env.PN_SHOTS_DIR, { recursive: true });
        await p.setViewportSize({ width, height: 2400 });
        await p.evaluate(() => window.scrollTo(0, document.getElementById("pn-card-design").getBoundingClientRect().top + window.scrollY - 300));
        await card.screenshot({ path: path.join(process.env.PN_SHOTS_DIR, `design-card-${width}.png`) });
        await p.screenshot({ path: path.join(process.env.PN_SHOTS_DIR, `design-page-${width}.png`), fullPage: true });
      }
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
});

test("projects card lists no 'Not counted' row, and the floating bar shows the role alone on a phone", { skip }, async () => {
  const browser = await chromium.launch({ args: ["--mute-audio"] });
  try {
    for (const width of [390, 1280]) {
      const ctx = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 2, reducedMotion: "reduce" });
      const p = await ctx.newPage();
      await p.goto(BASE + nextPath(SITE.url), { waitUntil: "load" });
      const card = p.locator("#pn-card-projects");
      await card.scrollIntoViewIfNeeded();
      const list = await card.locator("ul li").allInnerTexts();
      assert.ok(list.length >= 4, `the checked links are listed at ${width}`);
      assert.ok(!list.join("\n").includes("Not counted"), `no Not counted row at ${width}`);
      assert.match(await card.innerText(), /1 other link on the page was not counted\./);
      // The bar the hero folds into: the second line is the role alone on a phone, role and address on a desktop.
      await p.evaluate(() => window.scrollTo(0, 1500));
      await p.waitForFunction(() => document.querySelector("[data-bar='on']"));
      const second = await p.locator("[data-bar='on'] small").first().evaluate((el) => el.innerText.replace(/\s+/g, " ").trim());
      assert.equal(second, width < 760 ? SITE.tagline : `${SITE.tagline} · ${new URL(SITE.url).hostname.replace(/^www\./, "")}`, `the bar's second line at ${width}`);
      if (process.env.PN_SHOTS_DIR) {
        fs.mkdirSync(process.env.PN_SHOTS_DIR, { recursive: true });
        await card.screenshot({ path: path.join(process.env.PN_SHOTS_DIR, `projects-card-${width}.png`) });
        await p.screenshot({ path: path.join(process.env.PN_SHOTS_DIR, `bar-${width}.png`), clip: { x: 0, y: 0, width, height: 220 } });
      }
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
});

test("the writing card on a phone and a desktop: in the level columns, keeps the tiles' order on a phone, the sample at the site's size, the blog opens in a new tab", { skip }, async () => {
  const browser = await chromium.launch({ args: ["--mute-audio"] });
  try {
    for (const width of [390, 1280]) {
      const ctx = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 2, reducedMotion: "reduce" });
      const p = await ctx.newPage();
      await p.goto(BASE + nextPath(SITE.url), { waitUntil: "load" });
      const card = p.locator("#pn-card-writing");
      await card.scrollIntoViewIfNeeded();
      if (width >= 760) await levelColumns(p);
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0, `no sideways scroll at ${width}`);
      assert.deepEqual(await card.locator("[data-fact]").evaluateAll((rows) => rows.map((r) => r.getAttribute("data-fact"))), ["words", "para", "body", "line", "blog"]);
      // The sample is drawn at the site's measured size and line height.
      const sample = await card.locator("div[style*='font-size']").evaluate((el) => [getComputedStyle(el).fontSize, getComputedStyle(el).lineHeight]);
      assert.deepEqual(sample, ["14px", `${14 * 1.62}px`]);
      // Every row's detail opens in place; the blog's holds its link, which opens a new tab.
      for (const s of await card.locator("summary").all()) await s.click();
      assert.equal(await card.locator("details[open]").count(), 5);
      const blog = card.locator('[data-fact="blog"] a');
      assert.deepEqual([await blog.getAttribute("href"), await blog.getAttribute("target")], ["https://blog.example.dev/", "_blank"]);
      const over = await card.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return [...el.querySelectorAll("div, span, p, a")].filter((c) => c.getBoundingClientRect().right > r.right + 0.5).length;
      });
      assert.equal(over, 0, `nothing sticks out of the card at ${width}`);
      const top = (id) => p.evaluate((i) => document.getElementById(i).getBoundingClientRect().top, id);
      if (width < 760) {
        // On a phone the cards keep the tiles' order: Design, Writing, Projects, then Mobile.
        assert.ok((await top("pn-card-writing")) > (await top("pn-card-design")), "after the Design card");
        assert.ok((await top("pn-card-projects")) > (await top("pn-card-writing")), "Projects after Writing");
        assert.ok((await top("pn-card-mobile")) > (await top("pn-card-projects")), "Mobile last");
      }
      if (process.env.PN_SHOTS_DIR) {
        fs.mkdirSync(process.env.PN_SHOTS_DIR, { recursive: true });
        await p.setViewportSize({ width, height: 2400 });
        await p.evaluate(() => window.scrollTo(0, document.getElementById("pn-card-writing").getBoundingClientRect().top + window.scrollY - 300));
        await card.screenshot({ path: path.join(process.env.PN_SHOTS_DIR, `writing-card-${width}.png`) });
        await p.screenshot({ path: path.join(process.env.PN_SHOTS_DIR, `writing-page-${width}.png`), fullPage: true });
      }
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
});

test("in no sitemap and linked from nowhere: the current profile is unchanged", { skip }, async () => {
  const current = await fetch(`${BASE}/p/${encodeURIComponent(SITE.url)}`);
  assert.equal(current.status, 200);
  assert.ok(!(await current.text()).includes("/next"), "the current profile does not link the new one");
  // The sitemap's profiles are profilePath(url) (lib/sitemap-entries.ts), never the /next page. Read from the
  // source, not fetched: a fetch here would fill the sitemap's day-long cache before tests/sitemap-pages.test.mjs seeds it.
  const entries = fs.readFileSync(path.join(process.cwd(), "lib", "sitemap-entries.ts"), "utf8");
  assert.match(entries, /url: `\$\{BASE\}\$\{profilePath\(url\)\}`/);
  assert.ok(!entries.includes("/next"));
  assert.match(fs.readFileSync(path.join(process.cwd(), "lib", "profile.ts"), "utf8"), /export const profilePath = \(url: string\) => `\/p\/\$\{encodeURIComponent\(url\)\}`;/);
  // An address PortfolioRank does not know is a 404 here too.
  assert.equal((await fetch(BASE + nextPath("https://not-listed.example"))).status, 404);
});

// ---------------------------------------------------------------- more servers on the same build

const freePort = () =>
  new Promise((ok, no) => {
    const s = net.createServer();
    s.once("error", no);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });

const servers = [];
after(() => {
  for (const s of servers) {
    try {
      process.kill(-s.pid);
    } catch {
      s.kill();
    }
  }
});

/** A `next start` on the same build and database with these switches; its base address once it answers. */
async function startServer(env) {
  const port = await freePort();
  const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(port)], {
    env: { ...process.env, ...env, PORT: String(port) },
    stdio: "ignore",
    detached: true,
  });
  servers.push(child);
  const base = `http://localhost:${port}`;
  for (let i = 0; i < 60; i++) {
    if (await fetch(`${base}/`).then(() => true, () => false)) return base;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error("the server did not start");
}

test("production's switches with the page on: the claim card offers the older flow, the tier card shows the ELO", { skip: skip || !built }, async () => {
  const base = await startServer({ PROFILE_NEXT: "true", TOOLS_ENABLED: "false", GAMES_V2: "false", RANKING_V2: "false", FULLPAGE_PREVIEW_ENABLED: "false", IMAGES_BASE_URL: "" });
  const { res, html } = await page(base, PROD_SITE.url);
  assert.equal(res.status, 200);
  const main = mainOf(html);
  for (const text of [
    // /claim's own introduction for the older flow: hiding and removing need the code.
    "First prove it&#x27;s yours: a link to your GitHub profile on the site, or a short code you add to the page. Then, with the code, you can hide its grade or remove it.",
    "To claim: sign in with GitHub, then prove it on the claim page.",
    // Today's profile in this configuration: the ELO printed as it prints it (no separator) and its votes, no letter.
    ">ELO<",
    ">1200<",
    "<b>0</b><span>votes so far</span>",
    "Every site starts at an ELO of 1200; it moves as people vote in face-offs.",
    "Google Lighthouse, 0 to 100; 90 and up is good. Run on 23 Nov 2026.",
  ]) {
    assert.ok(main.includes(text), `shows "${text}"`);
  }
  // A site whose facts have no first five seconds reading has no such card (never a placeholder).
  for (const gone of ["re-check", "small file", "GitHub Pages", "press Verify", "re-grade", "verified at once", "1,200", "Not placed in a tier", 'aria-label="Tier', ">Tier<", "Play the screenshots", "First five seconds", ">Design<", ">Writing<"]) {
    assert.ok(!main.includes(gone), `does not show "${gone}"`);
  }
});

test("with the switch off (production): the page and its card answer 404", { skip: skip || !built }, async () => {
  const base = await startServer({ PROFILE_NEXT: "false" });
  assert.equal((await fetch(base + nextPath(OFF_SITE.url))).status, 404);
  assert.equal((await fetch(`${base}${nextPath(OFF_SITE.url)}/card`)).status, 404);
  // The current profile is there either way.
  assert.equal((await fetch(`${base}/p/${encodeURIComponent(OFF_SITE.url)}`)).status, 200);
});
