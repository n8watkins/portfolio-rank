// The profile at /p/<address> (components/profile-next, round seven of the
// owner's preview; the profile since 2026-12-08), end to end against the
// running production build (scripts/test-e2e.sh, which turns the switches
// on): it renders a listed site's real report from its saved checks, stored
// exactly as production stores them (the cache value without a time, the time
// in the row's `at`), carries what search engines read (its canonical
// address, its description, its structured data, and noindex only where
// lib/profile-seo.ts says so), has its card, and the address it was tried out
// at, /p/<address>/next, redirects to it for good.
//
// The report: "Ways to improve" at the top, each recommendation said once,
// with a tick box, copied as a prompt of the ticked ones; then First five
// seconds, Basics, Projects, Speed and Design, failures first; then the two
// share cards and Claim. The long explanations (what the cookie check saw,
// what to do about a Lighthouse finding) are folded under one line each. The
// code score sits under the ELO, with the stored tier and the band its place
// is in ("Top half", "Bottom 25%"). A plain table of contents with each
// section's icon on a wide screen, a third of the way down the window, the
// section buttons on a phone, the maker's card beside the report on a very
// wide screen and at the end of the page below that, and no sideways scroll
// anywhere (PN_SHOTS_DIR saves screenshots, of a site like juliacodes.com too).
// Two more servers on the same build: production's switches (TOOLS_ENABLED,
// CLAIMS_ENABLED, GAMES_V2 and RANKING_V2 off), where it says only what is true there and a
// site that is not listed has no page; and an images address set, where the
// first five seconds' pictures show.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { spawn } from "node:child_process";
import { createClient } from "@libsql/client";
import { listedSites } from "./helpers/sites.mjs";
import { migrate } from "../lib/schema.mjs";
import { bucketOf, ensureTierSchema, readTierMeta, writeTierMeta } from "../lib/tiers-db.mjs";
import { cautious } from "../lib/tiers.mjs";
import { makeReading, withReading } from "../pipeline/cookie-check.mjs";
import { addFound, addPending, seenId } from "../lib/discovery/sites.mjs";
import { markAdded, queueAddedReviews } from "../pipeline/added.mjs";
import { chromium } from "playwright";

const cookieFixtures = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "fixtures", "cookie-check", "readings.json"), "utf8"));

const BASE = process.env.E2E_BASE_URL;
const DB_URL = process.env.E2E_DB_URL;
const skip = !BASE || !DB_URL;
const built = fs.existsSync(path.join(process.cwd(), ".next", "BUILD_ID"));
const SHOTS = process.env.PN_SHOTS_DIR;
// Listed sites no other test renders; each server renders its own (they share the build's page cache).
// WEAK_SITE: in the library, placed in the bottom quarter of the ranked list.
// JULIA: a site like juliacodes.com, everything on the first screen, no resume, no project links, slow on a phone.
// PICS: its capture stored the first five seconds' pictures.
const [SITE, WEAK_SITE, PROD_SITE, JULIA, PICS] = listedSites("profile-next-e2e");
const ADDED = "https://profile-next-added.example";
// Another, which only the server with production's switches is asked for (the servers share the build's page cache).
const ADDED_PROD = "https://profile-next-added-prod.example";
// Added through /add with its checks saved, not captured yet: an estimated code score.
const ADDED_EST = "https://profile-next-added-est.example";
// Added, captured by the nightly run (pipeline/added.mjs) and waiting for the owner's OK.
const ADDED_MEASURED = "https://profile-next-added-measured.example";
// Added, captured and OKed by the owner: it joins with the next daily list update.
const ADDED_APPROVED = "https://profile-next-added-approved.example";
// Discovery has them and nobody added them: only found; found, and its maker's removal waits out its day; confirmed by
// the owner; ruled out by the owner.
const FOUND = "https://profile-next-found.example";
const REMOVING = "https://profile-next-removing.example";
const JOINING = "https://profile-next-joining.example";
const LEFT_OFF = "https://profile-next-left-off.example";
// The same with results saved: found, with checks; found, with a capture alone; ruled out, with checks. And one PortfolioRank
// took off its lists (the last of its kind in data/excluded.json: tests/ownership-e2e.test.mjs checks the first).
const FOUND_CHECKED = "https://profile-next-found-checked.example";
const FOUND_CAPTURED = "https://profile-next-found-captured.example";
const LEFT_OFF_CHECKED = "https://profile-next-left-off-checked.example";
const TAKEN_OFF = JSON.parse(fs.readFileSync("data/excluded.json", "utf8")).findLast((e) => e.kind === "dead").url;
const profilePath = (url) => `/p/${encodeURIComponent(url)}`;
const hostOf = (url) => new URL(url).hostname.replace(/^www\./, "");
// When the checks were saved: the row's `at`, as lib/cache.ts stores it.
const INSPECT_AT = Date.parse("2026-11-20T10:00:00Z");
const PSI_AT = Date.parse("2026-11-23T09:30:00Z");

const MOBILE_APPLIED = "412x823 at 1.75x; 562.5 ms latency, 1474.56 Kbps down, 675 Kbps up; CPU 4x slower";
const DESKTOP_APPLIED = "1440x900 at 1x; no throttling";
/** One view of the first five seconds as the capture stores it (pipeline/first-five.mjs). */
const ffView = (at5, intro, applied, more = {}) => ({ state: "measured", at: "2026-11-22T08:00:00.000Z", applied, at5: { atMs: 5003, ...at5 }, later: null, intro, ...more });

/** Lighthouse's five timings as a stored result keeps them (lib/psi-core.mjs readPsi), each with Lighthouse's own score of it. */
const timings = (lcp, fcp, tbt, cls, si, scores) =>
  [
    ["largest-contentful-paint", "Largest Contentful Paint", `${(lcp / 1000).toFixed(1)} s`, lcp],
    ["first-contentful-paint", "First Contentful Paint", `${(fcp / 1000).toFixed(1)} s`, fcp],
    ["total-blocking-time", "Total Blocking Time", `${tbt} ms`, tbt],
    ["cumulative-layout-shift", "Cumulative Layout Shift", String(cls), cls],
    ["speed-index", "Speed Index", `${(si / 1000).toFixed(1)} s`, si],
  ].map(([id, label, value, numeric], i) => ({ id, label, value, score: scores[i], numeric }));
/** A failing audit as stored (lib/psi-core.mjs pickFixes): the page shows its own short name for the ones it shows. */
const audit = (id, savings) => ({ id, title: `Stored title of ${id}`, tip: `What to do about ${id}.`, category: "performance", ...(savings ? { savings } : {}) });

/** The design reading (pipeline/design.mjs) as the capture stores it: a dark page with a light switch, one block short of the contrast minimum, parts that appear as you scroll. */
const DARK_DESIGN = {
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
};

/** A site's saved checks: the capture's facts, the polish check and Lighthouse on both devices. `over` replaces whole parts. */
async function seed(db, url, over = {}) {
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
      checked: 5,
      ok: 2,
      broken: 2,
      blocked: 1,
      // The links themselves, as the capture stores them (pipeline/facts.mjs checkLinks).
      items: [
        { url: "https://chess.example.dev/", name: "Chess engine", kind: "outbound", verdict: "ok" },
        { url: "https://github.com/someone/gone", name: null, kind: "outbound", verdict: "broken" },
        { url: "https://old.example.dev/demo", name: "Old demo", kind: "outbound", verdict: "broken" },
        { url: "https://shop.example.dev/", name: "Shop", kind: "outbound", verdict: "blocked" },
        // Not counted: never listed, only named in a note.
        { url: "https://firstnaukri.example.com/contests/codequezt-contest-sharp-3-with-a-very-long-path-name/leaderboard", name: "View →", kind: "outbound", verdict: "not_counted" },
        // A real name with a long address: the address line under it stays on one line.
        { url: "https://firstnaukri.example.com/contests/codequezt-contest-sharp-3-with-a-very-long-path-name/entries", name: "Contest platform", kind: "outbound", verdict: "ok" },
      ],
    },
    measured_at: "2026-11-22T08:00:00Z",
    // The cookie check's reading as the capture stores it: Google Analytics and Hotjar cookies on arrival, no banner.
    privacy: withReading(null, makeReading({ ...cookieFixtures["no-consent-cookies"], at: new Date("2026-11-22T08:00:00Z") })),
    ...over.facts,
  };
  await db.execute({
    sql: "INSERT INTO portfolios (url, status, facts, shot_key) VALUES (?, 'live', ?, ?) ON CONFLICT(url) DO UPDATE SET status = 'live', health = NULL, facts = excluded.facts, shot_key = excluded.shot_key",
    args: [url, JSON.stringify(facts), over.shotKey ?? null],
  });
  // The values as the polish check and Lighthouse save them: no time inside.
  const inspect = { ok: true, finalUrl: url, https: true, customDomain: true, description: "A developer.", ogImage: null, ogImageLoads: false, githubUrl: "https://github.com/someone", hasResume: false, hasContact: true, copyrightYear: 2026, ...over.inspect };
  // Lighthouse: one run on the phone (its day is the row's), the average of two on the desktop (its day is its own).
  const psi = over.psi ?? {
    ok: true,
    strategy: "mobile",
    scores: { performance: 71, accessibility: 92, seo: 100, "best-practices": 96 },
    metrics: timings(3400, 1900, 310, 0.02, 4100, [0.6, 0.85, 0.75, 1, 0.8]),
    // Stored, some shown under their short names, some never shown (old-browser JavaScript, heading order, the page's language).
    fixes: [audit("image-delivery-insight", "Est savings of 1,200 KiB"), audit("legacy-javascript-insight"), audit("render-blocking-insight"), audit("image-alt"), audit("heading-order"), audit("html-has-lang")],
    weight: { bytes: 4_200_000, requests: 132 },
  };
  const psiDesktop = over.psiDesktop ?? {
    ok: true,
    strategy: "desktop",
    scores: { performance: 98, accessibility: 92, seo: 100, "best-practices": 96 },
    metrics: timings(1100, 600, 20, 0, 900, [0.95, 0.98, 1, 1, 0.97]),
    fixes: [audit("image-alt")],
    weight: { bytes: 4_200_000, requests: 132 },
    runs: 2,
    runsAttempted: 2,
    runScores: [97, 99],
    ranAt: "2026-11-23T03:00:00.000Z",
  };
  for (const [k, v, at] of [[`inspect:${url}`, inspect, INSPECT_AT], [`psi:${url}`, psi, PSI_AT], [`psi-desktop:${url}`, psiDesktop, PSI_AT]]) {
    await db.execute({ sql: "INSERT OR REPLACE INTO cache (k, v, at) VALUES (?, ?, ?)", args: [k, JSON.stringify(v), at] });
  }
}

const JULIA_SAYS = "I'm Julia — a Technical Product Designer crafting elegant, scalable design.";
const JULIA_OG = "https://juliacodes.example/og.png";

before(async () => {
  if (skip) return;
  const db = createClient({ url: DB_URL, timeout: 10000 });
  await migrate(db);
  // On the phone still a loader at five seconds (no name, no way), on the desktop the site.
  await seed(db, SITE.url, {
    facts: {
      first_five: {
        v: 1,
        mobile: ffView({ biggest: "Loading the portfolio 87%", nameHit: null, way: null, wayKind: null, words: 4 }, true, MOBILE_APPLIED),
        desktop: ffView({ biggest: "Hi, I build calm interfaces for busy people and their very long headlines", nameHit: "someone", way: "Get in touch", wayKind: "contact", words: 64 }, false, DESKTOP_APPLIED),
      },
      design: DARK_DESIGN,
      // Still stored by the capture; the page no longer shows it.
      writing: { v: 1, state: "measured", at: "2026-11-22T08:00:00.000Z", words: 4527, paragraphs: 88, avgPara: 39, bodySize: 14, lineHeight: 1.62, charsPerLine: 40, smallTextShare: 2.1, blog: { href: "https://blog.example.dev/", text: "Blog" } },
    },
  });
  await seed(db, PROD_SITE.url);
  const julia = { biggest: JULIA_SAYS, nameHit: "julia", way: "Work", wayKind: "work", words: 22 };
  const ga = cookieFixtures["no-consent-cookies"];
  await seed(db, JULIA.url, {
    facts: {
      footer_year: null,
      project_links: { checked: 0, ok: 0, broken: 0, blocked: 0 },
      // Google Analytics alone, its cookie set on arrival, no banner.
      privacy: withReading(null, makeReading({ ...ga, cookies: ga.cookies.filter((c) => !c.name.startsWith("_hj")), requests: ga.requests.filter((r) => !r.includes("hotjar")), at: new Date("2026-11-30T08:00:00Z") })),
      first_five: { v: 1, mobile: { ...ffView(julia, false, MOBILE_APPLIED), at: "2026-11-30T08:00:00.000Z" }, desktop: { ...ffView(julia, false, DESKTOP_APPLIED), at: "2026-11-30T08:00:00.000Z" } },
      design: {
        ...DARK_DESIGN,
        at: "2026-11-30T08:00:00.000Z",
        colours: [{ hex: "#ffffff", share: 89 }, { hex: "#000000", share: 3 }, { hex: "#222222", share: 3 }, { hex: "#eeeeee", share: 2 }, { hex: "#8b7cf6", share: 1.4 }, { hex: "#777777", share: 1 }, { hex: "#0a4d0a", share: 0.6 }],
        pageBg: "#ffffff",
        pageBgDark: "#0b0b0c",
        followsSystem: true,
        toggle: null,
        contrast: { checked: 10, failed: 4, unknown: 0, unseen: 0, worst: { ratio: 2.16, fg: "#b0b0b0", bg: "#ffffff", text: "2024 - now", need: 4.5 } },
        motion: { ...DARK_DESIGN.motion, ongoingChangedPct: 14, videos: 1, reducedMotionRules: 0 },
      },
    },
    inspect: { title: "Julia Johnson", ogImage: JULIA_OG, ogImageLoads: true, copyrightYear: null },
    psi: {
      ok: true,
      strategy: "mobile",
      scores: { performance: 61, accessibility: 75, "best-practices": 81, seo: 92 },
      metrics: timings(10500, 2900, 260, 0, 5400, [0.01, 0.55, 0.83, 1, 0.56]),
      fixes: [audit("image-delivery-insight", "Est savings of 2,480 KiB"), audit("render-blocking-insight", "Est savings of 450 ms"), audit("third-parties-insight"), audit("image-alt"), audit("link-name")],
      weight: { bytes: 2_100_000, requests: 48 },
      runs: 2,
      runsAttempted: 2,
      runScores: [59, 63],
      ranAt: "2026-11-30T03:00:00.000Z",
    },
    psiDesktop: {
      ok: true,
      strategy: "desktop",
      scores: { performance: 96, accessibility: 75, "best-practices": 81, seo: 92 },
      metrics: timings(1300, 700, 0, 0, 1100, [0.93, 0.97, 1, 1, 0.95]),
      fixes: [audit("image-alt"), audit("link-name")],
      weight: { bytes: 2_100_000, requests: 48 },
      runs: 2,
      runsAttempted: 2,
      runScores: [95, 97],
      ranAt: "2026-11-30T03:00:00.000Z",
    },
  });
  // The pictures the capture stores with the first five seconds, under the site's key in the images bucket.
  const pic = (name, atMs) => ({ file: `v9/five-${name}.avif`, atMs, bytes: 9000 });
  const hi = { biggest: "Hi, I'm Neev", nameHit: "neev", way: "Projects", wayKind: "work", words: 30 };
  await seed(db, PICS.url, {
    shotKey: "pics-key-0001",
    facts: {
      first_five: {
        v: 1,
        mobile: ffView({ ...hi, picture: pic("mobile-5s", 5003) }, false, MOBILE_APPLIED, { main: { lcpMs: 2140, picture: pic("mobile-main", 2140) } }),
        // The desktop's screen was still blank at five seconds: its picture is stored all the same, and marked.
        desktop: ffView({ ...hi, picture: { ...pic("desktop-5s", 5001), blank: true } }, false, DESKTOP_APPLIED, { main: { lcpMs: 6200 } }),
      },
    },
  });
  // Not listed, known by its grade job.
  const now = new Date().toISOString();
  await db.execute({
    sql: "INSERT OR REPLACE INTO grade_jobs (id, url, site_key, status, created_at, updated_at) VALUES ('profileNextAdded000002', ?, ?, 'queued', ?, ?)",
    args: [ADDED_PROD, new URL(ADDED_PROD).hostname, now, now],
  });
  // Added through "Add your portfolio" (TOOLS_ENABLED, on in this run): the seen-set row, the checks it ran while the
  // visitor waited, and for one the nightly capture and its review row.
  for (const url of [ADDED, ADDED_EST, ADDED_MEASURED]) await addPending(db, { url, source: "tools" });
  await seed(db, ADDED_EST);
  await db.execute({ sql: "DELETE FROM portfolios WHERE url = ?", args: [ADDED_EST] });
  await seed(db, ADDED_MEASURED, { shotKey: "profile-next-added-measured" });
  await markAdded(db, [ADDED_MEASURED], { listed: new Set() });
  await queueAddedReviews(db);
  await addPending(db, { url: ADDED_APPROVED, source: "tools" });
  await seed(db, ADDED_APPROVED, { shotKey: "profile-next-added-approved" });
  await markAdded(db, [ADDED_APPROVED], { listed: new Set() });
  await queueAddedReviews(db);
  await db.execute({ sql: "UPDATE status_reviews SET status = 'confirmed' WHERE url = ?", args: [ADDED_APPROVED] });
  await addFound(db, [FOUND, REMOVING, JOINING, LEFT_OFF, FOUND_CHECKED, FOUND_CAPTURED, LEFT_OFF_CHECKED, TAKEN_OFF].map((url) => ({ url, source: "github" })));
  for (const url of [FOUND_CHECKED, LEFT_OFF_CHECKED]) {
    await seed(db, url);
    await db.execute({ sql: "DELETE FROM portfolios WHERE url = ?", args: [url] });
  }
  await db.execute({ sql: "INSERT OR REPLACE INTO portfolios (url, name, status, shot_key, facts, delisted_at) VALUES (?, 'Dana Reyes', 'live', 'profile-next-found-captured', '{}', ?)", args: [FOUND_CAPTURED, now] });
  await db.execute({
    sql: "INSERT OR REPLACE INTO portfolio_owner (url, remove_after, removed_by, updated_at) VALUES (?, ?, 'gh:1', ?)",
    args: [REMOVING, new Date(Date.now() + 86400000).toISOString(), now],
  });
  await db.execute({ sql: "UPDATE discovery_sites SET status = 'approved', decided_by = 'admin:owner' WHERE id = ?", args: [seenId(JOINING)] });
  for (const url of [LEFT_OFF, LEFT_OFF_CHECKED]) {
    await db.execute({ sql: "UPDATE discovery_sites SET status = 'dropped', decided_by = 'admin:owner' WHERE id = ?", args: [seenId(url)] });
    await db.execute({
      sql: "INSERT OR REPLACE INTO status_reviews (batch, url, grp, current, proposed, agreed, verdicts, status, created_at) VALUES ('discovery', ?, 'discovery_unsure', 'unlisted', 'relist', 0, '{}', 'rejected', ?)",
      args: [url, now],
    });
  }
  // The tier the ranking system stored for SITE (a library member), and its place in the daily meta: 79 sites above,
  // 21 in its bucket, so place 80 of 200 (a bucket shares its first place), in the top half. WEAK_SITE is a member too,
  // a rating point lower: 50 sites between them and 50 in its bucket, so place 151 of 200, in the bottom 25%.
  // The other sites have no tier row (not in the library).
  await seed(db, WEAK_SITE.url);
  await ensureTierSchema(db);
  await db.execute({ sql: "DELETE FROM tier_ratings WHERE url IN (?, ?, ?)", args: [PROD_SITE.url, JULIA.url, PICS.url] });
  for (const [url, r, tier] of [[SITE.url, SITE_RATING, "B+"], [WEAK_SITE.url, WEAK_RATING, "C"]]) {
    await db.execute({
      sql: "INSERT OR REPLACE INTO tier_ratings (url, mu, sigma, rating, bucket, member, seeded, points, tier) VALUES (?, ?, ?, ?, ?, 1, 1, 61.5, ?)",
      args: [url, r.mu, r.sigma, cautious(r), bucketOf(cautious(r)), tier],
    });
  }
  // Keep what other tests' meta holds (the code checks' medians); only the library's size and histogram are set.
  const meta = (await readTierMeta(db)) ?? {};
  await writeTierMeta(db, { ...meta, n: 200, hist: [[SITE_BUCKET + 1, 79], [SITE_BUCKET, 21], [bucketOf(cautious(WEAK_RATING)) + 2, 50], [bucketOf(cautious(WEAK_RATING)), 50]], perPoint: 4 });
});

/** SITE's stored rating (lib/tiers-db.mjs tier_ratings) and its bucket in the histogram; WEAK_SITE's, a point lower. */
const SITE_RATING = { mu: 30, sigma: 2 };
const SITE_BUCKET = bucketOf(cautious(SITE_RATING));
const WEAK_RATING = { mu: 29, sigma: 2 };

// React separates neighbouring text with <!-- --> markers; the text a visitor reads has none.
const page = async (base, url) => {
  const res = await fetch(base + profilePath(url));
  return { res, html: (await res.text()).replaceAll("<!-- -->", "") };
};
const mainOf = (html) => html.slice(html.indexOf("<main"), html.indexOf("</main>"));
/** The page without its dialogs (the prompt's own text repeats every recommendation, as it should). */
const withoutDialogs = (html) => html.replace(/<dialog[\s\S]*?<\/dialog>/g, "");
/** One section of the report, by its id. */
const sectionOf = (html, id) => {
  const at = html.indexOf(`data-section="${id}"`);
  assert.ok(at >= 0, `the ${id} section is there`);
  return html.slice(at, html.indexOf("</section>", at));
};
const count = (text, part) => text.split(part).length - 1;

test("a site added through the tools and not in the face-offs shows \"?\", as today's profile does", { skip }, async () => {
  const { res, html } = await page(BASE, ADDED);
  assert.equal(res.status, 200);
  const main = mainOf(html);
  assert.ok(main.includes("Not ranked yet"), "not ranked");
  assert.ok(main.includes("Its code score comes with its first measure; a person then looks at it before it gets a rank."));
  // Its steps: checked, then tonight's capture, then the face-offs; and who can see the page.
  assert.ok(main.includes('data-added-stage="waiting"') && main.includes("Waiting to be measured"), "its capture is waiting");
  assert.ok(main.includes("Its first checks ran when it was added."), "no result of them is saved, so none is named");
  assert.ok(main.includes("anyone with the link can open it"), "unlisted, not private");
  assert.ok(!main.includes("votes so far") && !main.includes(">ELO<"), "no ELO for a site not in the face-offs");
  // Nothing measured: no report and no table of contents, but the share cards and Claim.
  assert.ok(main.includes("No measurements of this site are saved yet.") && !main.includes("ways to improve") && !main.includes('aria-label="On this page"'));
  assert.ok(!main.includes("Code score"), "no code score for a site with nothing measured");
  assert.ok(main.includes("Share this profile") && main.includes("Is this your portfolio?"));
});

test("an added site with its checks saved and no capture yet shows its code score as an estimate", { skip }, async () => {
  const { res, html } = await page(BASE, ADDED_EST);
  assert.equal(res.status, 200);
  const main = mainOf(html);
  assert.ok(main.includes('data-added-stage="waiting"'));
  assert.ok(main.includes("Speed on a phone and a laptop, last on 23 Nov 2026."), "the checks that have a result, and no other");
  assert.ok(main.includes("data-code-estimate") && main.includes("Estimated code score"), "labelled an estimate");
  assert.ok(main.includes("An estimate: the checks that need the browser visit count at the typical value"));
  assert.ok(main.includes("It gets a rank only after a person has looked at it, starting where its code score puts it."));
});

test("an added site the nightly run captured waits for the owner's OK, its code score no longer an estimate", { skip }, async () => {
  const { res, html } = await page(BASE, ADDED_MEASURED);
  assert.equal(res.status, 200);
  const main = mainOf(html);
  assert.ok(main.includes('data-added-stage="measured"') && main.includes('data-added-review="waiting"'));
  assert.ok(main.includes(">Measured") && main.includes("Waiting for a person to look"));
  assert.ok(main.includes("Code score") && !main.includes("data-code-estimate") && !main.includes("Estimated code score"));
  assert.ok(main.includes("Not ranked yet"), "not in the face-offs until it is listed");
});

test("an added site the owner OKed says a person has looked, not that one still will", { skip }, async () => {
  const { res, html } = await page(BASE, ADDED_APPROVED);
  assert.equal(res.status, 200);
  const main = mainOf(html);
  assert.ok(main.includes('data-added-review="approved"'));
  assert.ok(main.includes("A person has looked at it. It joins the face-offs with the next daily list update"));
  assert.ok(!main.includes("only after a person has looked at it"), "not said again as still to come");
});

test("a site nobody added says so and links to /add; one on its way to the list, or ruled out, says that; none promises a visit", { skip }, async () => {
  for (const [url, stage, says] of [
    [FOUND, "not_added", ["Not added yet", "This site has not been added to PortfolioRank or measured.", `href="/add?url=${encodeURIComponent(FOUND)}"`, "Added it just now? This page can take about an hour to say so.", "It is not in the face-offs."]],
    [REMOVING, "not_added", ["Not added yet", "This site has not been added to PortfolioRank or measured.", "It is not in the face-offs."]],
    [JOINING, "joining", ["Joining the face-offs", "It joins with the next daily list update, and a browser then measures it.", "It joins the face-offs with the next daily list update."]],
    [LEFT_OFF, "left_off", ["Not in the face-offs", "It was not added to the lists, so it stays unlisted. This page stays here.", "It is not in the face-offs."]],
  ]) {
    const { res, html } = await page(BASE, url);
    assert.equal(res.status, 200, url);
    const main = mainOf(html);
    assert.ok(main.includes(`data-added-stage="${stage}"`), stage);
    for (const text of ["Not ranked yet", "anyone with the link can open it", ...says]) assert.ok(main.includes(text), `${stage} says "${text}"`);
    for (const text of ["Added on", "Waiting to be measured", "Tonight a browser", ">Checked<", "last checks ran"]) assert.ok(!main.includes(text), `${stage} does not say "${text}"`);
    assert.equal(main.includes('href="/add?url='), url === FOUND, `${url}: the way to add it, unless /add would refuse it`);
  }
});

test("a site nobody added, with results saved or taken off the lists: what it says of them, and that only one on its way is unlisted until it joins", { skip }, async () => {
  const none = "No measurements of this site are saved.";
  const off = "Unlisted: it is not on";
  const onItsWay = ["No measurements of this site are saved yet. They are taken when the site is captured.", "Unlisted until it joins the face-offs"];
  for (const [url, stage, says, not] of [
    [FOUND, "not_added", [none, off], []],
    [JOINING, "joining", onItsWay, [none, off]],
    [FOUND_CHECKED, "not_added", ["This site has not been added to PortfolioRank. Its last checks ran on 23 Nov 2026.", off], ["or measured", none]],
    [FOUND_CAPTURED, "not_added", ["This site has not been added to PortfolioRank. <a href=", off], ["or measured", "last checks ran"]],
    [LEFT_OFF_CHECKED, "left_off", ["so it stays unlisted. Its checks and this page stay here.", off], [none, 'href="/add?url=']],
    [TAKEN_OFF, "taken_off", ["It was taken off PortfolioRank&#x27;s lists.", "It is not in the face-offs.", none, off], ['href="/add?url=', "Tonight a browser"]],
  ]) {
    const main = mainOf((await page(BASE, url)).html);
    assert.ok(main.includes(`data-added-stage="${stage}"`), `${url}: ${stage}`);
    for (const text of says) assert.ok(main.includes(text), `${url} says "${text}"`);
    for (const text of [...not, ...(stage === "joining" ? [] : onItsWay)]) assert.ok(!main.includes(text), `${url} does not say "${text}"`);
  }
});

test("the profile: ways to improve said once, the five sections from the saved checks, share and claim; what search engines read", { skip }, async () => {
  const { res, html } = await page(BASE, SITE.url);
  assert.equal(res.status, 200);
  // What search engines read, as the profile before it gave it: no header decides, the page's own metadata does.
  assert.equal(res.headers.get("x-robots-tag"), null, "no noindex header on a profile");
  // The site's public address is the build's own (lib/site.ts SITE_URL), not this server's.
  const canonical = `${html.match(/<link rel="canonical" href="(https?:\/\/[^/"]+)\//)?.[1]}${profilePath(SITE.url)}`;
  assert.ok(html.includes(`<link rel="canonical" href="${canonical}"/>`), "its canonical address is /p/<address>");
  assert.ok(html.includes(`<meta property="og:url" content="${canonical}"/>`) && html.includes('<meta property="og:type" content="profile"/>'));
  // Its share image is its own card, under /p/<address>.
  assert.ok(html.includes(`<meta property="og:image" content="${canonical}/card"/>`) && html.includes(`<meta name="twitter:image" content="${canonical}/card"/>`), "the card is its share image");
  // This site has no capture or grade on record, so it is not a real profile by the search rule (lib/profile-seo.ts
  // indexable): noindex, links still followed, the short description and no structured data. An indexable profile's
  // description and its ProfilePage are tests/profile-pages.test.mjs.
  assert.ok(html.includes('<meta name="robots" content="noindex, follow"/>'), "not indexable: noindex, follow");
  assert.ok(html.includes(` · ${hostOf(SITE.url)}"/>`), "the short description");
  assert.ok(!html.includes("application/ld+json"), "no structured data for a profile that is not indexed");
  assert.ok(!html.includes("/next"), "nothing links the address it was tried out at");
  assert.ok(html.includes(`>${SITE.name}</h1>`), "the name");
  const main = mainOf(html);
  const read = withoutDialogs(main);

  // Kept from the page as it was: the hero's tier block with its link, the actions, Report a problem.
  for (const text of ['aria-label="How ranking works"', 'aria-label="Visit portfolio"', `aria-label="Bookmark ${SITE.name} in a list"`, 'aria-label="Share"', "Report a problem"]) {
    assert.ok(main.includes(text), `keeps "${text}"`);
  }
  // The code score under the ELO: the checks' points out of 100, as today's profile prints them (one decimal at most).
  const hero = main.slice(main.indexOf('id="pn-hero"'), main.indexOf('id="pn-top"'));
  const score = hero.match(/data-code-score="(\d{1,3}(?:\.\d)?)"/)?.[1];
  assert.ok(score && Number(score) > 0 && Number(score) <= 100, `the code score is a number of points: ${score}`);
  assert.ok(hero.includes(`>Code score</p>`) && hero.includes(`>${score}<small> / 100</small></p>`), "the code score, out of 100");
  assert.ok(hero.indexOf("votes so far") < hero.indexOf("Code score"), "under the ELO and its votes");
  // Beside it, with RANKING_V2 off, the tier the ranking system stored for this library member and its place.
  const code = hero.slice(hero.indexOf("data-code-score="));
  assert.ok(code.includes('data-code-tier="B+"') && code.includes('aria-label="Tier B plus"'), "the stored tier's badge");
  assert.match(code, />Tier<\/p><p class="[^"]*"><span class="[^"]*" data-rank-band="topHalf">Top half<\/span><small> of 200<\/small><\/p>/, "its place in the ranked list, as a band");
  assert.ok(!/\d%/.test(code), "no percentage beside the tier");
  assert.ok(code.includes("Points and tier from the automated checks, the same for every site; people&#x27;s votes will refine the tier."), "what they are");
  assert.equal(count(hero, 'aria-label="Tier'), 1, "one letter in the hero");

  // Ways to improve, at the top.
  for (const text of [
    ">7 ways to improve</h2>",
    // The newest saved check shown, from the rows' `at`.
    "Checked 23 Nov 2026 by code, the same checks for every site.",
    'href="/grading">How we check</a>',
    // Not the owner: "Check again" goes to the claim, on this page with CLAIMS_ENABLED (production's switches below: /claim).
    `href="#pn-claim" title="The site&#x27;s owner can check it again after claiming it">Check again</a>`,
    "Tick the ones to work on, then copy them.",
    "Copy 7 as a prompt",
  ]) {
    assert.ok(main.includes(text), `shows "${text}"`);
  }
  // One card per recommendation, in the sections' order: a command with no full stop, then a full sentence.
  const WAYS = [
    ["first5", "Slow first five seconds on mobile", "At five seconds your name, a contact or work link and the real page were not on screen yet; it was still loading or on an intro."],
    ["basics", "Link your resume from the home page", "No link to a resume or CV was found on the home page."],
    ["basics", "Add a share image", "Without one, a posted link shows no picture in chat and social apps."],
    ["basics", "Ask before tracking visitors", "Start Google Analytics and Hotjar only after the visitor agrees, or use analytics that set no cookies (such as Plausible or Cloudflare Web Analytics)."],
    ["projects", "Fix or remove the 2 project links that do not load", "2 of the 4 project links checked did not load."],
    ["speed", "Raise your Lighthouse scores on mobile", "90 and up is good."],
    ["design", "Fix text contrast", "1 of the 48 text blocks falls below the minimum."],
  ];
  const cards = [...read.matchAll(/<li class="[^"]*" data-way="([^"]+)">([\s\S]*?)<\/li>/g)];
  assert.equal(cards.length, WAYS.length, "a card per recommendation");
  WAYS.forEach(([section, title, detail], i) => {
    const card = cards[i][2];
    assert.ok(card.includes(`<b>${title}</b>`) && card.includes(`<small>${detail}</small>`), `card ${i + 1} reads "${title}" then "${detail}": ${card}`);
    assert.ok(card.includes('type="checkbox" checked=""'), `card ${i + 1} is ticked`);
    assert.ok(card.includes(`href="#pn-${section}"`), `card ${i + 1} goes to its section`);
    // Said once: neither line is anywhere else on the page.
    assert.equal(count(read, title), 1, `"${title}" is said once`);
    assert.equal(count(read, detail), 1, `"${detail}" is said once`);
  });
  // Lighthouse's low scores are folded into one card, with the scores under its title.
  assert.ok(cards[5][2].includes("Speed <b>71</b>") && !cards[5][2].includes("Accessibility"), `the scores under 90: ${cards[5][2]}`);

  // The sections, in order, each with its pill. Writing is gone.
  const order = [...main.matchAll(/data-section="([a-z0-9]+)"/g)].map((m) => m[1]);
  assert.deepEqual(order, ["first5", "basics", "projects", "speed", "design"]);
  const pill = (id) => sectionOf(main, id).match(/<\/h2><span class="[^"]*">([^<]*)<\/span>/)?.[1];
  assert.deepEqual(order.map(pill), ["1 to fix", "3 to fix", "1 to fix", "1 to fix", "1 to fix"]);
  // Phones' section buttons carry the same counts (hidden on a wide screen), the table of contents names only.
  const jump = main.slice(main.indexOf('aria-label="Sections"'), main.indexOf("</nav>", main.indexOf('aria-label="Sections"')));
  assert.deepEqual([...jump.matchAll(/<b>([^<]+)<\/b>/g)].map((m) => m[1]), ["First five seconds", "Basics", "Projects", "Speed", "Design"]);
  const toc = main.slice(main.indexOf('aria-label="On this page"'), main.indexOf("</nav>", main.indexOf('aria-label="On this page"')));
  const tocLinks = [...toc.matchAll(/<a href="#(pn-[a-z0-9]+)"[^>]*>([\s\S]*?)<\/a>/g)];
  assert.deepEqual(tocLinks.map((m) => [m[1], m[2].replace(/<span[\s\S]*<\/span>/, "")]), [
    ["pn-top", "Ways to improve"],
    ["pn-first5", "First five seconds"],
    ["pn-basics", "Basics"],
    ["pn-projects", "Projects"],
    ["pn-speed", "Speed"],
    ["pn-design", "Design"],
    ["pn-share", "Share"],
  ]);
  // No counts; one icon each, the one its section's heading has (the section buttons carry the same ones).
  assert.ok(!/>[^<]*\d[^<]*</.test(toc), "the table of contents has no counts");
  const iconOf = (html) => html.match(/<svg[^>]*class="([^"]*)"/)?.[1].match(/lucide-[a-z0-9-]+/g)?.at(-1);
  const tocIcons = tocLinks.map((m) => (count(m[2], "<svg") === 1 ? iconOf(m[2]) : null));
  assert.ok(tocIcons.every(Boolean) && new Set(tocIcons).size === 7, `an icon of its own for each entry: ${tocIcons}`);
  assert.deepEqual(tocIcons.slice(1, 6), order.map((id) => iconOf(sectionOf(main, id))), "each section's entry has its heading's icon");

  // First five seconds: a Mobile card and a Desktop card, the connection as chips, four checks.
  const first5 = sectionOf(main, "first5");
  for (const text of [
    "What a visitor sees before they decide to stay",
    "412 × 823",
    "Slow 4G at 1.5 Mbps with 563 ms latency",
    "CPU 4× slower",
    "1440 × 900",
    "Full speed",
    "“Loading the portfolio 87%”",
    "“Hi, I build calm interfaces for busy people and their very long headlines”",
    "Name on screen",
    "Contact or work link on screen",
    "Real page showing (not a loader or intro)",
    "Main content loaded by 5 s",
    "<b>3.4 s</b>",
    "<b>1.1 s</b>",
    "The main content time is Lighthouse&#x27;s, for now.",
  ]) {
    assert.ok(first5.includes(text), `the first five seconds shows "${text}"`);
  }
  assert.ok(!first5.includes("<img"), "no pictures when the capture stored none");
  // On the phone the three failing checks come first, then the one that passes.
  const mobileChecks = first5.slice(first5.indexOf('data-device="mobile"'), first5.indexOf('data-device="desktop"'));
  assert.deepEqual([...mobileChecks.matchAll(/data-check="([a-z]+)"/g)].map((m) => m[1]), ["name", "way", "real", "main"]);
  assert.deepEqual([...mobileChecks.matchAll(/aria-label="(Passes|Fails)"/g)].map((m) => m[1]), ["Fails", "Fails", "Fails", "Passes"]);

  // Basics: tiles, failures first; the share image as one card; exactly what the cookie check saw.
  const basics = sectionOf(main, "basics");
  assert.deepEqual([...basics.matchAll(/data-tile="([a-z]+)"/g)].map((m) => m[1]), ["share", "resume", "tracking", "contact", "desc", "domain", "year"]);
  for (const text of [
    "Share image",
    "None set.",
    "Tracks before asking",
    "Sets tracking cookies before asking permission",
    "<dt>Google Analytics</dt><dd>Set the cookie _ga and sent data to www.google-analytics.com.</dd>",
    "<dt>Hotjar</dt><dd>Set the cookie _hjSessionUser_6380611 and sent data to metrics.hotjar.io.</dd>",
    "<dt>When</dt><dd>As the page loaded, before any click.</dd>",
    "<dt>Our visit</dt><dd>22 Nov 2026, from the United States.</dd>",
    "<dt>Cookie banner</dt><dd>None offering a choice was found.</dd>",
    "Footer 2026",
    "Search text",
    "Own domain",
  ]) {
    assert.ok(basics.includes(text), `basics shows "${text}"`);
  }
  assert.ok(!/language|lang=/i.test(basics), "the page's language is not checked");
  // What the cookie check saw is folded under its one line: closed to begin with, the title as the summary.
  const cookie = basics.slice(basics.indexOf('data-detail="tracking"') - 200, basics.indexOf("</details>", basics.indexOf('data-detail="tracking"')));
  assert.match(cookie, /<details class="[^"]*" data-detail="tracking"><summary><b>Sets tracking cookies before asking permission<\/b>/, "a folded line with its title");
  assert.ok(!/<details[^>]* open/.test(cookie) && cookie.indexOf("</summary>") < cookie.indexOf("<dt>Google Analytics</dt>"), "closed, with the rows inside");

  // Projects: the bar of how many load, a card per link with failures first, the notes.
  const projects = sectionOf(main, "projects");
  for (const text of [
    "<b>2 of 4 load</b>",
    "Two that load is the bar.",
    // The checked links themselves, each a link that opens in a new tab and passes no ranking credit.
    'href="https://chess.example.dev/" target="_blank" rel="noopener noreferrer nofollow ugc"',
    'href="https://github.com/someone/gone" target="_blank" rel="noopener noreferrer nofollow ugc"',
    '<b title="github.com/someone/gone">github.com/someone/gone</b>',
    '<small title="firstnaukri.example.com/contests/codequezt-contest-sharp-3-with-a-very-long-path-name/entries">firstnaukri.example.com/contests/codequezt-contest-sharp-3-with-a-very-long-path-name/entries</small>',
    // The product's notes (pipeline/facts.mjs projectLinksText): the link behind a bot check is out of the total.
    "1 behind a bot check.",
    "1 other link on the page was not counted.",
  ]) {
    assert.ok(projects.includes(text), `projects shows "${text}"`);
  }
  assert.deepEqual([...projects.matchAll(/<\/span>(Does not load|Behind a bot check|Loads|Not counted)<\/span>/g)].map((m) => m[1]), ["Does not load", "Does not load", "Behind a bot check", "Loads", "Loads"]);
  assert.ok(!projects.includes("leaderboard"), "a link that was not counted is not listed");

  // Speed: both devices, four rings and five timings each, how it was measured, then what Lighthouse found.
  const speed = sectionOf(main, "speed");
  for (const text of [
    "Google Lighthouse",
    'aria-label="Performance 71 of 100"',
    'aria-label="Accessibility 92 of 100"',
    'aria-label="Best practices 96 of 100"',
    'aria-label="SEO 100 of 100"',
    'aria-label="Performance 98 of 100"',
    "<dt>Largest Contentful Paint</dt><dd>3.4 s</dd>",
    "<dt>First Contentful Paint</dt><dd>1.9 s</dd>",
    "<dt>Total Blocking Time</dt><dd>310 ms</dd>",
    "<dt>Cumulative Layout Shift</dt><dd>0.02</dd>",
    "<dt>Speed Index</dt><dd>4.1 s</dd>",
    "A Moto G Power on slow 4G, with the CPU 4× slower. One Lighthouse run on 23 Nov 2026.",
    "A desktop on a fast connection, at full speed. Two Lighthouse runs on 23 Nov 2026, averaged.",
    "What slows it down",
    "Images bigger than needed<span>Est savings of 1,200 KiB</span>",
    "What to do about image-delivery-insight.",
    "Heavy page<span>4.2 MB over 132 requests</span>",
    "Stylesheets and scripts hold up the first paint",
    "Accessibility and search",
    "Images without alt text",
    `href="https://pagespeed.web.dev/analysis?url=${encodeURIComponent(SITE.url)}&amp;form_factor=mobile"`,
    `href="https://pagespeed.web.dev/analysis?url=${encodeURIComponent(SITE.url)}&amp;form_factor=desktop"`,
  ]) {
    assert.ok(speed.includes(text), `speed shows "${text}"`);
  }
  // In the order given: images, then the heavy page, then what holds up the first paint.
  const mobilePanel = speed.slice(speed.indexOf('data-device="mobile"'), speed.indexOf('data-device="desktop"'));
  assert.deepEqual([...mobilePanel.matchAll(/data-finding="([a-z-]+)"/g)].map((m) => m[1]), ["image-delivery-insight", "heavy", "render-blocking-insight", "image-alt"]);
  // Each finding is one line (its title and what it would save), with what to do about it folded under it, closed.
  const finding = mobilePanel.slice(mobilePanel.indexOf('data-finding="image-delivery-insight"'), mobilePanel.indexOf('data-finding="heavy"'));
  assert.match(finding, /<details class="[^"]*"><summary>.*<b>Images bigger than needed<span>Est savings of 1,200 KiB<\/span><\/b>.*<\/summary><p class="[^"]*">What to do about image-delivery-insight\.<\/p><\/details>/s);
  assert.equal(count(mobilePanel, "<details"), 4, "a folded line per finding");
  assert.ok(!/<details[^>]* open/.test(speed), "all closed to begin with");
  // Stored, not shown.
  for (const hidden of ["legacy-javascript-insight", "heading-order", "html-has-lang", "Stored title of"]) assert.ok(!speed.includes(hidden), `does not show ${hidden}`);

  // Design: the colour strip, text contrast with its worst pair and details, light or dark, motion.
  const design = sectionOf(main, "design");
  for (const text of [
    'aria-label="Main colours: #141a23 89%, #2c333b 3%, #646b76 3%, #86888a under 1%, #e7e6e7 under 1%, #10b77f under 1%, #454b55 under 1%"',
    'title="#141a23, 89%"',
    'title="#10b77f, under 1%"',
    'role="img" aria-label="text colour #ffffff on #25d366">Aa</span>',
    "<b>1 of 48 text blocks fail</b>",
    "Worst 1.98 to 1, needs 4.5 to 1.",
    "“WhatsApp”, #ffffff on #25d366.",
    "136 more sit on a picture or gradient and were not checked.",
    "Light or dark",
    "Has a light switch.",
    "<b>Animated</b>",
    "Parts appear as you scroll, a spinning effect, a shimmer effect. Calms down for visitors who ask for less motion.",
  ]) {
    assert.ok(design.includes(text), `design shows "${text}"`);
  }
  assert.deepEqual([...design.matchAll(/data-fact="([a-z]+)"/g)].map((m) => m[1]), ["contrast", "theme", "motion"]);

  // The bottom: PortfolioRank's card and the site's own, side by side, and Claim under them.
  const share = main.slice(main.indexOf('id="pn-share"'));
  for (const text of [
    `${SITE.name} on PortfolioRank`,
    "Share this profile",
    "Share profile",
    "Share the portfolio",
    "Their own site, with their own card.",
    "Share portfolio",
    // This site has no share image of its own.
    "No share image",
    "Is this your portfolio?",
    // TOOLS_ENABLED and CLAIMS_ENABLED are on in this run: the newer claim flow, run right here (ClaimPanel.tsx).
    "First prove it&#x27;s yours: put a short code we give you on your site. Then you can re-check it, hide its grade or remove it.",
    "Sign in with GitHub to claim it right here.",
    "press Verify.",
    'id="pn-claim"',
  ]) {
    assert.ok(share.includes(text), `the bottom shows "${text}"`);
  }
  assert.ok(share.indexOf("Share this profile") < share.indexOf("Share the portfolio") && share.indexOf("Share the portfolio") < share.indexOf("Is this your portfolio?"), "Claim is under the share cards");
  assert.ok(share.includes(`src="${profilePath(SITE.url)}/card"`), "PortfolioRank's own card");

  // The maker's card, after the report: who builds PortfolioRank, with a link out. The newsletter's sign-up is never in
  // the HTML (the page is cached at the edge for a day): it asks for the switch in the browser, tested below.
  const rail = main.slice(main.indexOf('aria-label="More from the maker"'));
  assert.ok(main.indexOf('id="pn-share"') < main.indexOf('aria-label="More from the maker"'), "after everything else");
  assert.ok(rail.includes("PortfolioRank is built by n8builds.") && rail.includes('href="https://n8builds.dev" target="_blank" rel="noopener"') && rail.includes("See what else I build"));
  assert.ok(!rail.includes("data-newsletter") && !rail.includes("New posts by email"), "no newsletter card in the cached HTML");

  // No points breakdown, no Gemini, no Writing, nothing from the old layout, and no promise about what a shared link shows.
  for (const gone of ["of 100 points", "Code checks score", "Gemini", "Other portfolios in this tier", "What people see when the link is posted", "this card goes with the link", "Browse filter", "Writing", "Words on the home page", "Body text", "4,527", "blog.example.dev", "What we recommend changing", "things to fix", "Nothing to fix", "Explain", "Claim it or share it", ">The report<"]) {
    assert.ok(!main.includes(gone), `does not show "${gone}"`);
  }
  const card = await fetch(`${BASE}${profilePath(SITE.url)}/card`);
  assert.equal(card.status, 200);
  assert.equal(card.headers.get("content-type"), "image/png");
  assert.ok((await card.arrayBuffer()).byteLength > 5000);
});

// ---------------------------------------------------------------- in a browser

let cardPng = null;
/**
 * A browser window of `width` that never leaves this machine: a picture asked of any other host (the screenshot
 * service, a site's own share image, the images bucket) is answered with PortfolioRank's card, anything else refused.
 */
async function windowOf(browser, width, base = BASE) {
  cardPng ??= Buffer.from(await (await fetch(`${BASE}${profilePath(SITE.url)}/card`)).arrayBuffer());
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 2, reducedMotion: "reduce" });
  await ctx.route(
    (u) => u.origin !== new URL(base).origin,
    (route) => (route.request().resourceType() === "image" ? route.fulfill({ status: 200, contentType: "image/png", body: cardPng }) : route.abort()),
  );
  return ctx;
}
const sideways = (p) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
/** How many visible parts of each section reach past its right edge. */
const stickingOut = (p) =>
  p.evaluate(() =>
    [...document.querySelectorAll("#pn-top, [data-section], #pn-share")].flatMap((sec) => {
      const edge = sec.getBoundingClientRect().right + 0.5;
      const n = [...sec.querySelectorAll("*")].filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.right > edge && !el.closest("dialog") && getComputedStyle(el).position !== "absolute";
      }).length;
      return n ? [`${sec.id}: ${n}`] : [];
    }),
  );
/** A screenshot for a person to look at, when asked for (PN_SHOTS_DIR): of the page, or of one part of it (a locator). */
const shot = async (p, name, options = {}) => {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await p.screenshot({ path: path.join(SHOTS, name), ...options });
};
/** The whole page in one picture: the window is made as tall as the page, so the site's fixed bars sit at its ends, not over the middle. */
async function wholePage(p, name, width) {
  if (!SHOTS) return;
  const height = await p.evaluate(() => document.documentElement.scrollHeight);
  await p.setViewportSize({ width, height });
  await p.evaluate(() => window.scrollTo(0, 0));
  await shot(p, name);
}
/**
 * Every picture on the page loaded, the lazy ones too, before anything is measured. A lazy picture starts only once
 * the browser draws a frame with it near the window; this used to scroll through the page 30 ms a step, and on a busy
 * CI runner no frame was drawn at the last steps, so the share cards and the maker's icon at the bottom never started
 * and the wait for them never ended (the test's 300 s, then the browser kept the run alive until the job's time
 * limit). Each lazy picture is now asked for at once, and the wait is bounded: one that does not answer fails by name.
 */
async function settle(p) {
  const left = await p.evaluate(async () => {
    const pending = [...document.images].filter((img) => !img.complete);
    const done = pending.map((img) => new Promise((r) => (img.addEventListener("load", r, { once: true }), img.addEventListener("error", r, { once: true }))));
    for (const img of pending) img.loading = "eager";
    await Promise.race([Promise.all(done), new Promise((r) => setTimeout(r, 20_000))]);
    return [...document.images].filter((img) => !img.complete).map((img) => img.src);
  });
  assert.deepEqual(left, [], "every picture on the page loaded within 20 s");
}

test("the layout on a phone and a desktop: the table of contents on its own side a third of the way down and the hero as wide as the report on wide screens, nothing on a phone, the maker's card beside the report only on a very wide screen, no sideways scroll", { skip }, async () => {
  const browser = await chromium.launch({ args: ["--mute-audio"] });
  try {
    for (const width of [390, 1100, 1280, 1440]) {
      const ctx = await windowOf(browser, width);
      const p = await ctx.newPage();
      await p.goto(BASE + profilePath(SITE.url), { waitUntil: "load" });
      await settle(p);
      assert.equal(await sideways(p), 0, `no sideways scroll at ${width}`);
      assert.deepEqual(await stickingOut(p), [], `nothing sticks out of a section at ${width}`);
      // The stored tier beside the code score stays inside the tier block, its place on one line.
      const codeTier = await p.evaluate(() => {
        const block = document.querySelector("[data-code-tier]");
        const box = block.parentElement.getBoundingClientRect();
        const r = block.getBoundingClientRect();
        const band = block.querySelector("[data-rank-band]");
        const place = band.closest("p").getBoundingClientRect();
        return { inside: r.left >= box.left - 0.5 && r.right <= box.right + 0.5, oneLine: place.height < 30, band: band.textContent, colour: getComputedStyle(band).color };
      });
      // "Top half" is the middle band: the page's own amber (--warn).
      assert.deepEqual(codeTier, { inside: true, oneLine: true, band: "Top half", colour: "rgb(251, 191, 36)" }, `the stored tier fits at ${width}`);
      if (SHOTS) await p.locator("#pn-hero").screenshot({ path: path.join(SHOTS, `hero-tier-${width}.png`) });
      await shot(p, `rich-${width}-full.png`, { fullPage: true });
      // The parts in order, top to bottom.
      const tops = await p.evaluate(() => ["pn-hero", "pn-top", "pn-first5", "pn-basics", "pn-projects", "pn-speed", "pn-design", "pn-share"].map((id) => document.getElementById(id).getBoundingClientRect().top));
      assert.deepEqual([...tops].sort((a, b) => a - b), tops, `in order at ${width}`);
      const toc = p.locator('nav[aria-label="On this page"]');
      const jump = p.locator('nav[aria-label="Sections"]');
      if (width >= 1100) {
        assert.ok(await toc.isVisible(), "the table of contents shows on a wide screen");
        assert.ok(!(await jump.isVisible()), "the section buttons do not");
        assert.equal((await toc.innerText()).replace(/\s*\n\s*/g, " | "), "Ways to improve | First five seconds | Basics | Projects | Speed | Design | Share");
        // Plain: no box or card around it, quiet text, sticky, to the left of the hero and the report, a third of the way down the window.
        const look = await toc.evaluate((el) => {
          const cs = getComputedStyle(el);
          const hero = document.getElementById("pn-hero").getBoundingClientRect();
          const top = document.getElementById("pn-top").getBoundingClientRect();
          const r = el.getBoundingClientRect();
          return { bg: cs.backgroundColor, border: cs.borderTopWidth, shadow: cs.boxShadow, position: cs.position, left: r.right <= hero.left && r.right <= top.left, third: Math.abs(r.top - window.innerHeight * 0.33) < 2, sameWidth: Math.abs(hero.left - top.left) < 1 && Math.abs(hero.right - top.right) < 1 };
        });
        assert.deepEqual(look, { bg: "rgba(0, 0, 0, 0)", border: "0px", shadow: "none", position: "sticky", left: true, third: true, sameWidth: true });
        // An icon before each name, and every name on one line.
        const rows = await toc.locator("a").evaluateAll((els) => els.map((el) => ({ icon: el.querySelector("svg")?.getBoundingClientRect().width ?? 0, h: el.getBoundingClientRect().height })));
        assert.ok(rows.length === 7 && rows.every((x) => x.icon >= 14 && x.h < 36), `an icon and one line each at ${width}: ${JSON.stringify(rows)}`);
        assert.equal(await toc.locator("a[aria-current]").innerText(), "Ways to improve");
        // Quiet: every name in the muted colour but the one in view.
        // (Waited for: the colours ease from one to the other.)
        await assert.doesNotReject(
          p.waitForFunction(() => {
            const inks = [...document.querySelectorAll('nav[aria-label="On this page"] a')].map((el) => getComputedStyle(el).color);
            return inks.slice(1).every((c) => c === "rgb(141, 141, 150)") && inks[0] === "rgb(236, 236, 239)";
          }),
          "the names are muted, the one in view is not",
        );
        // It marks the section in view, and stays on screen while the report scrolls.
        for (const [id, label] of [["pn-basics", "Basics"], ["pn-speed", "Speed"], ["pn-design", "Design"]]) {
          await p.evaluate((i) => window.scrollTo(0, document.getElementById(i).getBoundingClientRect().top + window.scrollY - 150), id);
          await p.waitForFunction((l) => document.querySelector('nav[aria-label="On this page"] a[aria-current]')?.textContent === l, label);
          assert.equal(await toc.locator("a[aria-current]").count(), 1);
          const box = await toc.boundingBox();
          assert.ok(box.y >= 64 && box.y + box.height <= 900, `the table of contents stays in view at ${label}: ${JSON.stringify(box)}`);
          assert.ok(Math.abs(box.y - 297) < 2, `and rests a third of the way down at ${label}: ${box.y}`);
        }
        await shot(p, "rich-1280-toc.png");
        // A name in it goes to its section.
        await toc.getByText("Projects").click();
        await p.waitForFunction(() => Math.abs(document.getElementById("pn-projects").getBoundingClientRect().top) < 200);
      } else {
        assert.ok(!(await toc.isVisible()), "no table of contents on a phone");
        assert.ok(await jump.isVisible(), "the section buttons show on a phone");
        assert.deepEqual(await jump.locator("a b").allInnerTexts(), ["First five seconds", "Basics", "Projects", "Speed", "Design"]);
        // A button goes to its section.
        await jump.getByText("Speed").click();
        await p.waitForFunction(() => Math.abs(document.getElementById("pn-speed").getBoundingClientRect().top) < 200);
      }
      // The maker's card: a column of its own to the right of the report on a very wide screen, where the report is as
      // wide as without it (954 px); below that, the last thing on the page, as wide as the report.
      // (Back at the top with the hero unfolded: the bar's progress, --p, moves the card with it.)
      await p.evaluate(() => window.scrollTo(0, 0));
      await p.waitForFunction(() => window.scrollY === 0 && Number(getComputedStyle(document.getElementById("pn-root")).getPropertyValue("--p") || 0) === 0);
      const rail = await p.locator('aside[aria-label="More from the maker"]').evaluate((el) => {
        const r = el.getBoundingClientRect();
        const hero = document.getElementById("pn-hero").getBoundingClientRect();
        const share = document.getElementById("pn-share").getBoundingClientRect();
        return { beside: r.left >= hero.right && Math.abs(r.top - hero.top) < 4, after: r.top >= share.bottom, sameWidth: Math.abs(r.left - share.left) < 1 && Math.abs(r.right - share.right) < 1, report: Math.round(hero.width), link: el.querySelector("a")?.href };
      });
      assert.equal(rail.link, "https://n8builds.dev/");
      if (width >= 1440) assert.deepEqual([rail.beside, rail.after, rail.report], [true, false, 954], `beside the report at ${width}: ${JSON.stringify(rail)}`);
      else assert.deepEqual([rail.beside, rail.after, rail.sameWidth], [false, true, true], `at the end of the page at ${width}: ${JSON.stringify(rail)}`);
      // The bar the hero folds into: Like, Bookmark, Share and Visit, and nothing cut off.
      await p.evaluate(() => window.scrollTo(0, 1500));
      await p.waitForFunction(() => document.querySelector("[data-bar='on']"));
      const bar = p.locator("[data-bar='on'] > div").first();
      const acts = await bar.locator('[role="group"] button, [role="group"] a').evaluateAll((els, w) => els.map((el) => ({ label: el.getAttribute("aria-label") ?? el.getAttribute("title") ?? el.textContent.trim(), inside: el.getBoundingClientRect().left >= 0 && el.getBoundingClientRect().right <= w, shown: el.getBoundingClientRect().width > 0 })), width);
      assert.equal(acts.length, 4, `four actions in the bar at ${width}: ${JSON.stringify(acts)}`);
      assert.ok(/like/i.test(acts[0].label), `Like first: ${acts[0].label}`);
      assert.deepEqual(acts.slice(1).map((a) => a.label), [`Bookmark ${SITE.name} in a list`, "Share", "Visit portfolio"]);
      assert.ok(acts.every((a) => a.inside && a.shown), `every action is on screen at ${width}: ${JSON.stringify(acts)}`);
      const second = await p.locator("[data-bar='on'] small").first().evaluate((el) => el.innerText.replace(/\s+/g, " ").trim());
      const line = width < 760 ? SITE.tagline : `${SITE.tagline} · ${hostOf(SITE.url)}`;
      assert.equal(second, line, `the bar's second line at ${width}`);
      assert.equal(await sideways(p), 0, `no sideways scroll at ${width} with the bar out`);
      await shot(p, `rich-${width}-bar.png`, { clip: { x: 0, y: 0, width, height: 240 } });
      await p.evaluate(() => window.scrollTo(0, 0));
      await wholePage(p, `rich-${width}.png`, width);
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
});

test("the newsletter's card: in the rail beside the report on a very wide screen and above the maker's card at the end of the page below that, exactly while the blog's sign-up shows", { skip }, async () => {
  const { setSwitch } = await import("../lib/newsletter/switch.mjs");
  const db = createClient({ url: DB_URL, timeout: 10000 });
  const browser = await chromium.launch({ args: ["--mute-audio"] });
  const card = async (width) => {
    const ctx = await windowOf(browser, width);
    const p = await ctx.newPage();
    const status = p.waitForResponse((r) => r.url().endsWith("/api/newsletter/status"));
    await p.goto(BASE + profilePath(SITE.url), { waitUntil: "load" });
    const on = (await (await status).json()).on;
    await p.waitForTimeout(300);
    const news = p.locator('aside[aria-label="More from the maker"] [data-newsletter="sidebar"]');
    const n = await news.count();
    const box = n
      ? await news.evaluate((el) => {
          const r = el.getBoundingClientRect();
          const aside = el.closest("aside").getBoundingClientRect();
          const maker = document.querySelector('[data-rail="n8builds"]').getBoundingClientRect();
          const hero = document.getElementById("pn-hero").getBoundingClientRect();
          const out = [...el.querySelectorAll("*")].filter((x) => {
            const b = x.getBoundingClientRect();
            return b.width > 0 && b.height > 0 && (b.right > r.right + 0.5 || b.left < r.left - 0.5);
          }).length;
          // Text lined up with the maker's card's, and no second sign-up in the site's footer.
          const inner = (x) => x.getBoundingClientRect().left;
          const aligned = Math.abs(inner(el.querySelector("p")) - inner(document.querySelector('[data-rail="n8builds"] p'))) < 1;
          const footer = document.querySelectorAll('[data-newsletter="footer"]').length;
          return { width: Math.round(r.width), inRail: Math.abs(r.left - aside.left) < 1 && Math.abs(r.right - aside.right) < 1, aboveMaker: r.bottom <= maker.top, besideHero: r.left >= hero.right, out, aligned, footer };
        })
      : null;
    const scroll = await sideways(p);
    if (n) await shot(p, `newsletter-rail-${width}.png`, { fullPage: width < 1440 });
    await ctx.close();
    return { on, n, box, scroll };
  };
  try {
    await setSwitch(db, false, { by: "e2e" });
    for (const width of [390, 1440]) assert.deepEqual(await card(width), { on: false, n: 0, box: null, scroll: 0 }, `off: no card at ${width}`);

    await setSwitch(db, true, { by: "e2e" });
    const wide = await card(1440);
    assert.deepEqual(wide, { on: true, n: 1, box: { width: 210, inRail: true, aboveMaker: true, besideHero: true, out: 0, aligned: true, footer: 0 }, scroll: 0 }, `beside the report at 1440: ${JSON.stringify(wide)}`);
    const phone = await card(390);
    assert.equal(phone.on, true);
    assert.equal(phone.n, 1);
    assert.deepEqual([phone.box.inRail, phone.box.aboveMaker, phone.box.besideHero, phone.box.out, phone.box.aligned, phone.box.footer, phone.scroll], [true, true, false, 0, true, 0, 0],`at the end of the page at 390: ${JSON.stringify(phone)}`);
  } finally {
    await setSwitch(db, false, { by: "e2e" });
    await browser.close();
  }
});

test("ticking and copying: the button counts the ticked ones and its prompt holds only those", { skip }, async () => {
  const browser = await chromium.launch({ args: ["--mute-audio"] });
  try {
    for (const width of [390, 1280]) {
      const ctx = await windowOf(browser, width);
      const p = await ctx.newPage();
      await p.goto(BASE + profilePath(SITE.url), { waitUntil: "load" });
      const top = p.locator("#pn-top");
      const button = top.locator('button[aria-haspopup="dialog"]');
      const boxes = top.locator('li[data-way] input[type="checkbox"]');
      await assert.doesNotReject(button.getByText("Copy 7 as a prompt").waitFor());
      assert.equal(await boxes.count(), 7);
      const promptItems = async () => {
        await button.click();
        const text = await top.locator("dialog textarea").inputValue();
        await top.locator('dialog button[aria-label="Close"]').click();
        return text.split("\n\n").slice(1);
      };
      const all = await promptItems();
      assert.equal(all.length, 7);
      assert.match(all[0], /^1\. Speed up the first five seconds on mobile\..*Put my name near the top of the hero.*no link or button to reach me.*still on an intro or still loading/);
      assert.match(all[5], /^6\. Raise my Lighthouse scores on mobile\. Speed is 71 of 100; 90 and up is good\. Lighthouse found: images bigger than needed \(Est savings of 1,200 KiB\); heavy page \(4\.2 MB over 132 requests\); stylesheets and scripts hold up the first paint; images without alt text\./);
      // Untick the first and the resume: five left, renumbered, without those two.
      await boxes.nth(0).uncheck();
      await boxes.nth(1).uncheck();
      await assert.doesNotReject(button.getByText("Copy 5 as a prompt").waitFor());
      const some = await promptItems();
      assert.equal(some.length, 5);
      assert.match(some[0], /^1\. Add a share image/);
      assert.ok(!some.join("\n").includes("Put my name") && !some.join("\n").includes("Link my resume"), "the unticked ones are left out");
      // An unticked card dims; its text stays readable.
      await assert.doesNotReject(p.waitForFunction(() => getComputedStyle(document.querySelector("#pn-top li[data-way]")).opacity === "0.55" && getComputedStyle(document.querySelectorAll("#pn-top li[data-way]")[2]).opacity === "1"));
      await shot(top, `rich-${width}-unticked.png`);
      // None ticked: nothing to copy.
      for (const i of [2, 3, 4, 5, 6]) await boxes.nth(i).uncheck();
      await assert.doesNotReject(button.getByText("Tick one to copy").waitFor());
      assert.ok(await button.isDisabled());
      await boxes.nth(6).check();
      await assert.doesNotReject(button.getByText("Copy 1 as a prompt").waitFor());
      assert.match((await promptItems())[0], /^1\. Fix text contrast\./);
      // A card's section name goes to that section.
      await top.locator("li[data-way]").nth(4).getByRole("link").click();
      await p.waitForFunction(() => Math.abs(document.getElementById("pn-projects").getBoundingClientRect().top) < 200);
      assert.equal(await sideways(p), 0);
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
});

test("the folded lines: what the cookie check saw and what to do about a finding open on a click or a key, one at a time, and close again", { skip }, async () => {
  const browser = await chromium.launch({ args: ["--mute-audio"] });
  try {
    for (const width of [390, 1280]) {
      const ctx = await windowOf(browser, width);
      const p = await ctx.newPage();
      await p.goto(BASE + profilePath(SITE.url), { waitUntil: "load" });
      // Basics: the cookie check's line, closed; its rows show once it is opened.
      const cookie = p.locator('#pn-basics details[data-detail="tracking"]');
      await cookie.scrollIntoViewIfNeeded();
      const summary = cookie.locator("summary");
      assert.equal((await summary.innerText()).replace(/\s+/g, " ").trim(), "Sets tracking cookies before asking permission Details");
      const row = cookie.getByText("As the page loaded, before any click.");
      assert.ok(!(await row.isVisible()), "closed to begin with");
      const closed = (await cookie.boundingBox()).height;
      assert.ok(closed < (width < 760 ? 80 : 60), `one line when closed at ${width}: ${closed}`);
      await summary.click();
      assert.ok((await row.isVisible()) && (await cookie.getByText("Google Analytics", { exact: true }).isVisible()), "opened on a click");
      assert.equal(await sideways(p), 0, `no sideways scroll with it open at ${width}`);
      assert.deepEqual(await stickingOut(p), [], `nothing sticks out with it open at ${width}`);
      await shot(cookie, `rich-${width}-cookie-open.png`);
      // The keyboard: the summary takes focus and Enter closes it again.
      await summary.focus();
      await p.keyboard.press("Enter");
      assert.ok(!(await row.isVisible()), "closed again with Enter");

      // Speed: a finding is its title and what it would save; what to do shows once it is opened, and only for that one.
      const finds = p.locator('#pn-speed [data-device="mobile"] [data-finding]');
      const first = finds.nth(0);
      await first.scrollIntoViewIfNeeded();
      assert.equal((await first.locator("summary").innerText()).replace(/\s+/g, " ").trim(), "Images bigger than needed Est savings of 1,200 KiB Details");
      // (A closed <details> keeps its contents' boxes and hides them: checkVisibility says what a visitor sees.)
      const tips = () => finds.locator("p").evaluateAll((els) => els.map((el) => el.checkVisibility()));
      assert.deepEqual(await tips(), [false, false, false, false], "every finding closed to begin with");
      const before = (await finds.nth(1).boundingBox()).height;
      await first.locator("summary").click();
      assert.deepEqual(await tips(), [true, false, false, false], "the one clicked opens");
      assert.ok(await first.getByText("What to do about image-delivery-insight.").isVisible());
      assert.equal((await finds.nth(1).boundingBox()).height, before, "the one beside it keeps its height");
      assert.equal(await sideways(p), 0);
      await shot(p.locator("#pn-speed"), `rich-${width}-finding-open.png`);
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
});

test("speed's tabs: Mobile first, Desktop on a click or an arrow key, one panel at a time", { skip }, async () => {
  const browser = await chromium.launch({ args: ["--mute-audio"] });
  try {
    for (const width of [390, 1280]) {
      const ctx = await windowOf(browser, width);
      const p = await ctx.newPage();
      await p.goto(BASE + profilePath(SITE.url), { waitUntil: "load" });
      const speed = p.locator("#pn-speed");
      await speed.scrollIntoViewIfNeeded();
      const tabs = speed.getByRole("tab");
      assert.deepEqual(await tabs.allInnerTexts(), ["Mobile", "Desktop"]);
      const state = () => speed.locator('[role="tabpanel"]').evaluateAll((els) => els.map((el) => [el.dataset.device, el.getBoundingClientRect().height > 0]));
      await assert.doesNotReject(p.waitForFunction(() => document.querySelector('#pn-speed [role="tab"]')?.tabIndex === 0));
      assert.deepEqual(await state(), [["mobile", true], ["desktop", false]]);
      assert.deepEqual(await tabs.evaluateAll((els) => els.map((el) => el.getAttribute("aria-selected"))), ["true", "false"]);
      // The rings and the timings sit in rows that fit: four rings in a row on a wide screen, two by two on a phone.
      const ringTops = await speed.locator('[data-device="mobile"] svg[role="img"]').evaluateAll((els) => [...new Set(els.map((el) => Math.round(el.getBoundingClientRect().top)))].length);
      assert.equal(ringTops, width >= 620 ? 1 : 2, `the rings at ${width}`);
      // Each timing carries the colour of its Lighthouse score on its left edge: all need work but the layout shift, which is good.
      const edges = await speed.locator('[data-device="mobile"] dl > div').evaluateAll((els) => els.map((el) => getComputedStyle(el).borderLeftColor));
      assert.equal(edges.length, 5);
      assert.deepEqual([new Set([edges[0], edges[1], edges[2], edges[4]]).size, edges[3] !== edges[0]], [1, true], `the timings' colours: ${edges}`);
      await shot(speed, `rich-${width}-speed-mobile.png`);
      await tabs.nth(1).click();
      assert.deepEqual(await state(), [["mobile", false], ["desktop", true]]);
      assert.ok(await speed.getByText("Two Lighthouse runs on 23 Nov 2026, averaged.").isVisible());
      await p.keyboard.press("ArrowLeft");
      assert.deepEqual(await state(), [["mobile", true], ["desktop", false]]);
      assert.ok(await speed.getByText("One Lighthouse run on 23 Nov 2026.").isVisible());
      assert.equal(await sideways(p), 0);
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
});

test("a site like juliacodes.com on a phone and a desktop: no project links is a failure card, the scores folded into one way, its own share image shown", { skip }, async () => {
  const { res, html } = await page(BASE, JULIA.url);
  assert.equal(res.status, 200);
  const main = mainOf(html);
  const read = withoutDialogs(main);
  // Not in the library (no stored tier): the code score alone, as before.
  const hero = main.slice(main.indexOf('id="pn-hero"'), main.indexOf('id="pn-top"'));
  assert.ok(hero.includes(">Code score</p>") && hero.includes("Points from the automated checks, the same for every site."), "the code score");
  assert.ok(!hero.includes("data-code-tier") && !hero.includes('aria-label="Tier') && !hero.includes(">Tier<") && !hero.includes("data-rank-band"), "no tier letter or place");
  for (const text of [
    ">6 ways to improve</h2>",
    "Checked 30 Nov 2026 by code, the same checks for every site.",
    "Copy 6 as a prompt",
    // The restored check: the main content came after five seconds on the phone.
    "<b>Slow first five seconds on mobile</b>",
    "<small>At five seconds the main content was not on screen yet; it appeared after 10.5 s.</small>",
    "<b>Link your resume from the home page</b>",
    "<b>Ask before tracking visitors</b>",
    "<small>Start Google Analytics only after the visitor agrees, or use analytics that set no cookies (such as Plausible or Cloudflare Web Analytics).</small>",
    // Two is the bar now.
    "<b>Link at least 2 projects</b>",
    "<b>Raise your Lighthouse scores on mobile</b>",
    "Speed <b>61</b>",
    "Accessibility <b>75</b>",
    "Best practices <b>81</b>",
    "<b>Fix text contrast</b>",
    "<small>4 of the 10 text blocks fall below the minimum.</small>",
  ]) {
    assert.ok(read.includes(text), `shows "${text}"`);
  }
  const pill = (id) => sectionOf(main, id).match(/<\/h2><span class="[^"]*">([^<]*)<\/span>/)?.[1];
  assert.deepEqual(["first5", "basics", "projects", "speed", "design"].map(pill), ["1 to fix", "2 to fix", "1 to fix", "3 to fix", "1 to fix"]);
  const first5 = sectionOf(main, "first5");
  assert.equal(count(first5, `“${JULIA_SAYS.replace("'", "&#x27;")}”`), 2, "what both first screens say");
  assert.ok(first5.includes("<b>10.5 s</b>") && first5.includes("<b>1.3 s</b>"));
  const basics = sectionOf(main, "basics");
  assert.deepEqual([...basics.matchAll(/data-tile="([a-z]+)"/g)].map((m) => m[1]), ["resume", "tracking", "year", "contact", "desc", "domain", "share"]);
  assert.ok(basics.includes("Footer year not shown") && basics.includes(`src="${JULIA_OG}"`) && basics.includes(`What chat and social apps show when someone posts ${hostOf(JULIA.url)}.`));
  assert.ok(basics.includes("<dt>Google Analytics</dt><dd>Set the cookie _ga and sent data to www.google-analytics.com.</dd>") && !basics.includes("Hotjar"));
  const projects = sectionOf(main, "projects");
  assert.ok(projects.includes("<b>No project links</b>") && projects.includes("Nothing on the home page or a projects page links to a project. Two that load is the bar."));
  assert.ok(!projects.includes(" load</b>") && !projects.includes("<ul"), "no bar and no cards without links");
  const speed = sectionOf(main, "speed");
  assert.ok(speed.includes("Two Lighthouse runs on 30 Nov 2026, averaged.") && speed.includes("<dt>Largest Contentful Paint</dt><dd>10.5 s</dd>") && speed.includes("Third-party scripts") && speed.includes("Links without names"));
  assert.ok(!speed.includes("Heavy page"), "2.1 MB over 48 requests is not a heavy page");
  const design = sectionOf(main, "design");
  for (const text of ["<b>4 of 10 text blocks fail</b>", "Worst 2.16 to 1, needs 4.5 to 1.", "“2024 - now”, #b0b0b0 on #ffffff.", "Follows the device&#x27;s setting. Contrast checked in light only, for now.", "No setting found for visitors who ask for less motion."]) {
    assert.ok(design.includes(text), `design shows "${text}"`);
  }
  const share = main.slice(main.indexOf('id="pn-share"'));
  assert.ok(share.includes(`src="${JULIA_OG}"`) && share.includes("<b>Julia Johnson</b>") && !share.includes("No share image"), "their own card, with their own share image and title");

  const browser = await chromium.launch({ args: ["--mute-audio"] });
  try {
    for (const width of [390, 1280]) {
      const ctx = await windowOf(browser, width);
      const p = await ctx.newPage();
      await p.goto(BASE + profilePath(JULIA.url), { waitUntil: "load" });
      await settle(p);
      assert.equal(await sideways(p), 0, `no sideways scroll at ${width}`);
      assert.deepEqual(await stickingOut(p), [], `nothing sticks out of a section at ${width}`);
      // The two share cards sit side by side on a wide screen, one under the other on a phone, Claim under both.
      const [a, b, claim] = await p.evaluate(() => {
        const figs = [...document.querySelectorAll("#pn-share figure")].map((f) => f.getBoundingClientRect());
        const c = [...document.querySelectorAll("#pn-share h2")].at(-1).getBoundingClientRect();
        return [...figs.map((r) => ({ top: Math.round(r.top), left: Math.round(r.left), bottom: Math.round(r.bottom) })), { top: Math.round(c.top) }];
      });
      if (width >= 760) assert.ok(a.top === b.top && b.left > a.left, `side by side at ${width}`);
      else assert.ok(b.top > a.bottom && a.left === b.left, `stacked at ${width}`);
      assert.ok(claim.top > Math.max(a.bottom, b.bottom), "Claim under them");
      // Basics' share image is big enough to read: 400 px wide beside its line on a wide screen, the card's width on a phone,
      // in the picture's own shape (the stand-in is 1200 by 630), never cropped.
      const og = await p.locator('#pn-basics [data-tile="share"]').evaluate((el) => {
        const i = el.querySelector("img");
        const img = i.getBoundingClientRect();
        const card = el.getBoundingClientRect();
        return { w: Math.round(img.width), own: Math.abs(img.width / img.height - i.naturalWidth / i.naturalHeight) < 0.02, fit: getComputedStyle(i).objectFit, fills: card.width - img.width };
      });
      assert.deepEqual([og.own, og.fit], [true, "contain"], `the share image keeps its shape at ${width}: ${JSON.stringify(og)}`);
      if (width >= 760) assert.equal(og.w, 400, `the share image at ${width}: ${JSON.stringify(og)}`);
      else assert.ok(og.w >= 290 && og.fills < 32, `the share image at ${width}: ${JSON.stringify(og)}`);
      // The colour strip is as wide as its section's body, and the light and dark samples show both looks.
      assert.deepEqual(await p.locator('#pn-design [data-fact="theme"] div span').allInnerTexts(), ["Light", "Dark"]);
      await shot(p, `julia-${width}-top.png`);
      await wholePage(p, `julia-${width}.png`, width);
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
});

test("a weak site reads as weak: place 151 of 200 is \"Bottom 25%\" in red, on one line on a phone and a desktop", { skip }, async () => {
  const { res, html } = await page(BASE, WEAK_SITE.url);
  assert.equal(res.status, 200);
  const main = mainOf(html);
  const code = main.slice(main.indexOf("data-code-score="), main.indexOf('id="pn-top"'));
  assert.ok(code.includes('data-code-tier="C"') && code.includes('aria-label="Tier C"'), "the tier letter's badge stays");
  assert.match(code, /data-rank-band="bottom25">Bottom 25%<\/span><small> of 200<\/small>/);
  assert.ok(!code.includes("Top ") && !/\d%</.test(code.replace("Bottom 25%<", "")), "never a \"Top N%\" for a weak site");
  const browser = await chromium.launch({ args: ["--mute-audio"] });
  try {
    for (const width of [390, 1440]) {
      const ctx = await windowOf(browser, width);
      const p = await ctx.newPage();
      await p.goto(BASE + profilePath(WEAK_SITE.url), { waitUntil: "load" });
      await settle(p);
      assert.equal(await sideways(p), 0, `no sideways scroll at ${width}`);
      const band = await p.evaluate(() => {
        const el = document.querySelector("[data-rank-band]");
        const line = el.closest("p");
        const block = el.closest("[data-code-tier]");
        const box = block.parentElement.getBoundingClientRect();
        const r = block.getBoundingClientRect();
        return { text: line.textContent, colour: getComputedStyle(el).color, oneLine: line.getBoundingClientRect().height < 30, inside: r.left >= box.left - 0.5 && r.right <= box.right + 0.5 };
      });
      // The weakest band is the page's own red (--color-down).
      assert.deepEqual(band, { text: "Bottom 25% of 200", colour: "rgb(248, 113, 113)", oneLine: true, inside: true }, `at ${width}`);
      if (SHOTS) await p.locator("#pn-hero").screenshot({ path: path.join(SHOTS, `hero-weak-${width}.png`) });
      await shot(p, `weak-${width}-full.png`, { fullPage: true });
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
});

test("the address it was tried out at redirects for good, the sitemap lists /p/<address>, and an unknown address is not found", { skip }, async () => {
  for (const [from, to] of [
    [`${profilePath(SITE.url)}/next`, profilePath(SITE.url)],
    [`${profilePath(SITE.url)}/next/card`, `${profilePath(SITE.url)}/card`],
    // Whatever the address: the redirect does not look the site up.
    [`${profilePath("https://not-listed.example")}/next`, profilePath("https://not-listed.example")],
  ]) {
    const res = await fetch(BASE + from, { redirect: "manual" });
    assert.equal(res.status, 308, `${from} is a permanent redirect`);
    assert.equal(new URL(res.headers.get("location"), BASE).pathname, to, `${from} goes to ${to}, its address still encoded`);
    assert.equal(res.headers.get("x-robots-tag"), null);
  }
  // Followed, it is the profile.
  const followed = await fetch(`${BASE}${profilePath(SITE.url)}/next`);
  assert.equal(followed.status, 200);
  assert.ok(followed.url.endsWith(profilePath(SITE.url)) && (await followed.text()).includes(`>${SITE.name}</h1>`));
  // The sitemap's profiles are profilePath(url) (lib/sitemap-entries.ts). Read from the source, not fetched: a fetch
  // here would fill the sitemap's day-long cache before tests/sitemap-pages.test.mjs seeds it.
  const entries = fs.readFileSync(path.join(process.cwd(), "lib", "sitemap-entries.ts"), "utf8");
  assert.match(entries, /url: `\$\{BASE\}\$\{profilePath\(url\)\}`/);
  assert.match(fs.readFileSync(path.join(process.cwd(), "lib", "profile.ts"), "utf8"), /export const profilePath = \(url: string\) => `\/p\/\$\{encodeURIComponent\(url\)\}`;/);
  // An address PortfolioRank does not know is a 404, and so is its card.
  assert.equal((await fetch(BASE + profilePath("https://not-listed.example"))).status, 404);
  assert.equal((await fetch(`${BASE}${profilePath("https://not-listed.example")}/card`)).status, 404);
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

test("every launch switch off: the older claim flow, the ELO in the tier block, Check again as a link, no page for a site that is not listed", { skip: skip || !built }, async () => {
  const base = await startServer({ TOOLS_ENABLED: "false", CLAIMS_ENABLED: "false", GAMES_V2: "false", RANKING_V2: "false", FULLPAGE_PREVIEW_ENABLED: "false", IMAGES_BASE_URL: "" });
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
    // The code score shows with tiers off too.
    ">Code score</p>",
    "<small> / 100</small>",
    "One Lighthouse run on 23 Nov 2026.",
    ">Check again</a>",
  ]) {
    assert.ok(main.includes(text), `shows "${text}"`);
  }
  // A site whose facts have no first five seconds or design reading has no such section (never a placeholder).
  assert.deepEqual([...main.matchAll(/data-section="([a-z0-9]+)"/g)].map((m) => m[1]), ["basics", "projects", "speed"]);
  for (const gone of ["re-check", "small file", "GitHub Pages", "press Verify", "re-grade", "verified at once", ">1,200<", "Not placed in a tier", 'aria-label="Tier', ">Tier<", "Play the screenshots", "First five seconds", ">Design<", "Writing"]) {
    assert.ok(!main.includes(gone), `does not show "${gone}"`);
  }
  // Until "Add your portfolio" is launched, a site that is not on the list has no page and no card (lib/profile-next/public.ts).
  assert.equal((await fetch(base + profilePath(ADDED_PROD))).status, 404);
  assert.equal((await fetch(`${base}${profilePath(ADDED_PROD)}/card`)).status, 404);
});

test("with an images address: the first five seconds shows the pictures the capture stored, at 5 s and when the main content appeared", { skip: skip || !built }, async () => {
  const base = await startServer({ FULLPAGE_PREVIEW_ENABLED: "false", IMAGES_BASE_URL: "https://images.example/" });
  const { res, html } = await page(base, PICS.url);
  assert.equal(res.status, 200);
  const first5 = sectionOf(mainOf(html), "first5");
  assert.deepEqual([...first5.matchAll(/<figcaption>([^<]*)<\/figcaption><img src="([^"]+)"/g)].map((m) => [m[1], m[2]]), [
    ["At 5 s", "https://images.example/pics-key-0001/v9/five-mobile-5s.avif"],
    ["Main content, at 2.1 s", "https://images.example/pics-key-0001/v9/five-mobile-main.avif"],
    ["At 5 s: blank screen", "https://images.example/pics-key-0001/v9/five-desktop-5s.avif"],
  ]);
  // The capture's own main content time: in time on the phone, late on the desktop, and nothing said about Lighthouse where it is the capture's.
  assert.ok(first5.includes("<b>2.1 s</b>") && first5.includes("<b>6.2 s</b>"));
  assert.ok(!first5.includes("Lighthouse"), "both times are the capture's own");
  assert.ok(html.replace(/<dialog[\s\S]*?<\/dialog>/g, "").includes("<b>Slow first five seconds on desktop</b>"));
  const browser = await chromium.launch({ args: ["--mute-audio"] });
  try {
    for (const width of [390, 1280]) {
      const ctx = await windowOf(browser, width, base);
      const p = await ctx.newPage();
      await p.goto(base + profilePath(PICS.url), { waitUntil: "load" });
      await settle(p);
      assert.equal(await sideways(p), 0, `no sideways scroll at ${width}`);
      assert.deepEqual(await stickingOut(p), [], `nothing sticks out of a section at ${width}`);
      const sizes = await p.locator("#pn-first5 figure img").evaluateAll((els) => els.map((el) => [el.naturalWidth > 0, Math.round(el.getBoundingClientRect().width) > 60]));
      assert.deepEqual(sizes, [[true, true], [true, true], [true, true]], `the three pictures show at ${width}`);
      const sec = p.locator("#pn-first5");
      await sec.scrollIntoViewIfNeeded();
      await shot(sec, `pictures-${width}.png`);
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
});
