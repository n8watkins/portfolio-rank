// Calibrates lib/profile-next/columns.mjs: seeds a throwaway database with a variety of sites, renders each
// profile's /next report with Playwright at 1280 px and records every two-column card's real height next to
// the card's data. Used by hand; its output is tests/fixtures/profile-next/card-heights.json, which the unit
// test (tests/profile-next-columns.test.mjs) holds the estimate to.
//
//   LOCAL_DB_FILE=/tmp/cal.db node scripts/profile-next-calibrate.mjs seed
//   (start the app on the same file: LOCAL_DB_FILE=/tmp/cal.db PROFILE_NEXT=true next dev -p 3460)
//   LOCAL_DB_FILE=/tmp/cal.db node scripts/profile-next-calibrate.mjs measure http://localhost:3460 out.json
import fs from "node:fs";
import { createClient } from "@libsql/client";
import { chromium } from "playwright";
import feed from "../data/feed.json" with { type: "json" };
import { migrate } from "../lib/schema.mjs";
import { profileReport } from "../lib/profile-next/report.mjs";
import { estimateCardHeight } from "../lib/profile-next/columns.mjs";
import { makeReading, withReading } from "../pipeline/cookie-check.mjs";

const cookieFixtures = JSON.parse(fs.readFileSync(new URL("../tests/fixtures/cookie-check/readings.json", import.meta.url), "utf8"));
const DB = process.env.LOCAL_DB_FILE;
if (!DB) throw new Error("set LOCAL_DB_FILE");
const AT = "2026-11-22T08:00:00.000Z";
const INSPECT_AT = Date.parse("2026-11-20T10:00:00Z");
const PSI_AT = Date.parse("2026-11-23T09:30:00Z");

function rng(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NAMES = ["Chess engine", "Weather app", "Shop", "Realtime chat with a much longer project name that wraps", "Portfolio v1", "Kanban board", "View →", "Live", "Open source CLI", "Blog engine", "Trading bot", "Recipe finder"];
const HOSTS = ["chess.example.dev", "weather.example.app", "github.com/someone/repo", "firstnaukri.example.com/contests/codequezt-contest-sharp-3-with-a-very-long-path-name/entries", "shop.vercel.app", "kanban.netlify.app/boards", "old.example.dev/demo"];
const COOKIES = ["none-plain", "no-consent-cookies", "youtube-embed", "after-consent-tool", "region-only-tool-tracks", "calendly-embed-only", "ad-cookies-no-ad-served", null];
const COLOURS = ["#141a23", "#2c333b", "#646b76", "#86888a", "#e7e6e7", "#10b77f", "#454b55", "#ffffff", "#f5c542"];
const TEXT = ["WhatsApp", "Get in touch", "", "Download my resume today"];

// CAL_OFFSET picks another set of sites (a hold-out the numbers were not fitted on).
const OFFSET = Number(process.env.CAL_OFFSET ?? 0);

function makeSite(i) {
  const r = rng(1000 + (i + OFFSET) * 7919);
  const pick = (a) => a[Math.floor(r() * a.length)];
  const chance = (p) => r() < p;
  const int = (lo, hi) => lo + Math.floor(r() * (hi - lo + 1));
  const url = feed[2000 + OFFSET + i].url;
  const hasInspect = chance(0.8);
  const inspect = hasInspect
    ? {
        ok: true,
        finalUrl: url,
        https: chance(0.9),
        customDomain: chance(0.8),
        description: chance(0.7) ? "A developer." : "",
        ogImage: chance(0.5) ? "https://x.example/og.png" : null,
        ogImageLoads: chance(0.5),
        githubUrl: chance(0.7) ? "https://github.com/someone" : null,
        hasResume: chance(0.5),
        hasContact: chance(0.8),
        copyrightYear: pick([2026, 2026, 2023, null, 2019]),
      }
    : null;
  const nItems = int(0, 9);
  const items = Array.from({ length: nItems }, () => {
    const verdict = pick(["ok", "ok", "ok", "broken", "blocked", "not_counted", "own_unverified"]);
    return { url: `https://${pick(HOSTS)}`, name: chance(0.2) ? null : pick(NAMES), kind: "outbound", verdict };
  });
  const counted = items.filter((x) => x.verdict !== "not_counted");
  const hasLinks = chance(0.9);
  const facts = {
    v: pick([3, 4, 4]),
    final_url: url,
    own_domain: chance(0.8),
    resume: chance(0.5),
    github: chance(0.7),
    contact: chance(0.8),
    footer_year: pick([2026, 2022, null]),
    builder: chance(0.3) ? pick(["Webflow", "Framer", "Wix"]) : null,
    ...(hasLinks
      ? {
          project_links: {
            checked: counted.length,
            ok: counted.filter((x) => x.verdict === "ok").length,
            broken: counted.filter((x) => x.verdict === "broken").length,
            blocked: counted.filter((x) => x.verdict === "blocked").length,
            not_counted: items.length - counted.length,
            items: chance(0.85) ? items : undefined,
          },
        }
      : {}),
    measured_at: AT,
  };
  const cookie = pick(COOKIES);
  if (cookie) facts.privacy = withReading(null, makeReading({ ...cookieFixtures[cookie], at: new Date(AT) }));
  if (chance(0.85)) {
    const view = (name) => ({ state: "measured", at: AT, applied: "x", at5: { atMs: 5003, biggest: name ? "Hi there" : "Loading", nameHit: name ? "me" : null, way: name ? "Contact" : null, wayKind: "contact", words: 20 }, later: null, intro: !name });
    facts.first_five = { v: 1, mobile: view(chance(0.6)), desktop: view(true) };
  }
  if (chance(0.85)) {
    const nc = int(0, 8);
    const fails = chance(0.5);
    facts.design = {
      v: 1,
      state: "measured",
      at: AT,
      colours: COLOURS.slice(0, nc).map((hex, k) => ({ hex, share: Math.max(0.3, 90 / (k + 1) / 2) })),
      pageBg: pick(["#0e131b", "#ffffff"]),
      followsSystem: pick([true, false, undefined]),
      toggle: chance(0.3) ? "Switch" : undefined,
      contrast: chance(0.9) ? { checked: int(0, 80), failed: fails ? int(1, 5) : 0, unknown: int(0, 100), unseen: 0, worst: fails ? { ratio: 1.98, fg: "#ffffff", bg: "#25d366", text: pick(TEXT), need: 4.5 } : undefined } : undefined,
      motion: chance(0.8) ? { ongoingChangedPct: 0, cssAnimations: chance(0.5) ? ["spin", "shimmer"] : [], cssAnimationCount: 3, transitions: 8, hiddenUntilRevealed: 2, revealedOnScroll: 2, canvases: 0, videos: 0, reducedMotionRules: int(0, 3), sheetsUnread: 0 } : undefined,
    };
    if (facts.design.contrast && facts.design.contrast.checked === 0 && facts.design.contrast.unknown === 0) delete facts.design.contrast;
    if (facts.design.contrast && facts.design.contrast.failed > facts.design.contrast.checked) facts.design.contrast.failed = facts.design.contrast.checked;
    if (facts.design.contrast && facts.design.contrast.failed === 0) delete facts.design.contrast.worst;
  }
  if (chance(0.85)) {
    facts.writing = {
      v: 1,
      state: "measured",
      at: AT,
      words: pick([300, 800, 1500, 4527]),
      paragraphs: chance(0.9) ? int(0, 90) : undefined,
      avgPara: pick([20, 39, 80]),
      bodySize: chance(0.9) ? pick([13, 14, 16, 18]) : undefined,
      lineHeight: pick([1.2, 1.5, 1.62]),
      charsPerLine: chance(0.8) ? pick([25, 40, 70]) : undefined,
      smallTextShare: pick([0, 2, 30]),
      blog: chance(0.5) ? { href: "https://blog.example.dev/", text: "Blog" } : null,
    };
  }
  const lcp = (ms) => [{ id: "largest-contentful-paint", label: "LCP", value: `${(ms / 1000).toFixed(1)} s`, numeric: ms }];
  const scores = () => ({ performance: int(30, 100), ...(chance(0.9) ? { accessibility: int(60, 100) } : {}), ...(chance(0.9) ? { seo: int(60, 100) } : {}), ...(chance(0.9) ? { "best-practices": int(60, 100) } : {}) });
  const psi = chance(0.85) ? { ok: true, strategy: "mobile", scores: scores(), metrics: lcp(int(900, 5000)) } : null;
  const psiDesktop = chance(0.7) ? { ok: true, strategy: "desktop", scores: scores(), metrics: lcp(int(500, 3000)), runs: 2 } : null;
  return { i, url, facts, inspect, psi, psiDesktop };
}

const COUNT = 36;
const sites = Array.from({ length: COUNT }, (_, i) => makeSite(i));

function reportOf(s) {
  return profileReport({ url: s.url, inspect: s.inspect, facts: s.facts, psi: s.psi, psiDesktop: s.psiDesktop, firstFive: s.facts.first_five ?? null, design: s.facts.design ?? null, writing: s.facts.writing ?? null, inspectAt: INSPECT_AT, psiAt: PSI_AT });
}

const mode = process.argv[2];
if (mode === "seed") {
  const db = createClient({ url: `file:${DB}`, timeout: 10000 });
  await migrate(db);
  for (const s of sites) {
    await db.execute({ sql: "INSERT INTO portfolios (url, status, facts) VALUES (?, 'live', ?) ON CONFLICT(url) DO UPDATE SET status = 'live', health = NULL, facts = excluded.facts", args: [s.url, JSON.stringify(s.facts)] });
    for (const [k, v, at] of [[`inspect:${s.url}`, s.inspect, INSPECT_AT], [`psi:${s.url}`, s.psi, PSI_AT], [`psi-desktop:${s.url}`, s.psiDesktop, PSI_AT]]) {
      if (v) await db.execute({ sql: "INSERT OR REPLACE INTO cache (k, v, at) VALUES (?, ?, ?)", args: [k, JSON.stringify(v), at] });
    }
  }
  console.log(`seeded ${sites.length} sites into ${DB}`);
} else if (mode === "measure") {
  const [base, out] = [process.argv[3], process.argv[4]];
  const browser = await chromium.launch();
  const rows = [];
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
  for (const s of sites) {
    const rep = reportOf(s);
    if (!rep.cards.length) continue;
    const p = await ctx.newPage();
    const res = await p.goto(`${base}/p/${encodeURIComponent(s.url)}/next`, { waitUntil: "load" });
    if (!res || res.status() !== 200) {
      console.log("skip", s.url, res?.status());
      await p.close();
      continue;
    }
    await p.evaluate(() => document.fonts.ready);
    const heights = await p.evaluate(() => Object.fromEntries([...document.querySelectorAll("article[id^='pn-card-']")].map((a) => [a.id.replace("pn-card-", ""), a.getBoundingClientRect().height])));
    for (const c of rep.cards) {
      if (c.wide || heights[c.id] == null) continue;
      rows.push({ site: s.i, id: c.id, measured: Math.round(heights[c.id] * 10) / 10, card: { id: c.id, kind: c.kind, data: c.data, findings: c.findings.map((f) => ({ fix: f.fix })), notice: c.notice ?? null } });
    }
    await p.close();
  }
  await browser.close();
  let sum = 0;
  let worst = 0;
  for (const r of rows) {
    const e = estimateCardHeight(r.card) - r.measured;
    sum += Math.abs(e);
    worst = Math.max(worst, Math.abs(e));
    r.estimate = Math.round(estimateCardHeight(r.card));
  }
  fs.writeFileSync(out, JSON.stringify(rows));
  console.log(`${rows.length} cards, mean abs error ${(sum / rows.length).toFixed(1)} px, worst ${worst.toFixed(1)} px`);
  for (const id of ["basics", "design", "writing", "projects", "mobile"]) {
    const rs = rows.filter((r) => r.id === id);
    if (!rs.length) continue;
    const errs = rs.map((r) => r.estimate - r.measured);
    console.log(id, rs.length, "mean err", (errs.reduce((a, b) => a + b, 0) / errs.length).toFixed(1), "max abs", Math.max(...errs.map(Math.abs)).toFixed(1));
  }
} else {
  console.log("usage: seed | measure <base url> <out.json>");
}
