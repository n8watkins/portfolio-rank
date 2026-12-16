#!/usr/bin/env node
// Runs a full presence audit from the command line and writes the result
// (docs/PRESENCE-AUDIT.md). The same engine the site calls
// (lib/presence/audit), with a real browser doing the capture the engine
// takes as input: screenshots, speed, phone layout, text contrast, what is
// on the first screen, how far down the first project is, and what failed
// while the page loaded.
//
//   pass-env run -e ANTHROPIC_API_KEY=portfolio-rank/ANTHROPIC_API_KEY -- \
//     node scripts/presence-audit.mjs --github n8watkins --site https://portfolio.n8builds.dev \
//       --photo "/path/avatar.jpg=GitHub avatar,site hero" --photo "/path/headshot.jpg=share card" \
//       --peer "gnavarro=https://gnavarro.dev" --out /path/to/run
//
//   --github <login>             GitHub username
//   --site <url>                 the personal site
//   --also-site <url>            another site of the same person (read, not scored); repeat
//   --photo <file>[=<where>,..]  a picture and where it is shown; repeat
//   --resume <file>              resume, PDF or text
//   --role <role>                a role the resume is for; repeat
//   --linkedin-export <dir>      LinkedIn's data export (Profile.csv, Positions.csv, Skills.csv, Education.csv)
//   --linkedin-text <file>       "Save to PDF" from the profile, or pasted text
//   --linkedin-url <url>         the profile's address
//   --linkedin-shot <file>       a screenshot of the profile; repeat
//   --peer <name>=<url>          a top-ranked peer to compare with; repeat
//   --name, --field, --line      who it is for; --goal job|contract|clients|showcase
//   --out <dir>                  where to write (default ./presence-audit-run)
//   --no-capture                 skip the browser: browser-only checks become "not checked"
//   --continue                   pick up <out>/state.json and run only the stages not done
//
// Writes audit.json (the result), audit.md (the same, readable), capture.json
// (what the browser measured), state.json
// (after every stage) and shots/. The model key is read from the
// environment by name (ANTHROPIC_API_KEY); without it nothing runs.
// GITHUB_API_TOKEN, when set, reads pins through GitHub's GraphQL API.
import fs from "node:fs";
import path from "node:path";
import { extractResumeText } from "../lib/builder/resume.mjs";
import { isPublicHttpUrl } from "../lib/net-guard.mjs";
import { PresenceAiError, auditAiFromEnv, createState, finishAudit, imageInfo, planAudit, runStage } from "../lib/presence/audit/index.mjs";
import { UA } from "../pipeline/gate.mjs";

const args = process.argv.slice(2);
const many = (/** @type {string} */ flag) => args.flatMap((a, i) => (a === flag && args[i + 1] ? [args[i + 1]] : []));
const one = (/** @type {string} */ flag) => many(flag)[0];
const has = (/** @type {string} */ flag) => args.includes(flag);

const out = path.resolve(one("--out") ?? "presence-audit-run");
const shotsDir = path.join(out, "shots");

/** A fetch that follows redirects by hand and refuses any hop that is not a public http(s) address. */
function nodeFetcher() {
  return async (/** @type {string} */ url, /** @type {{ method?: string, timeoutMs: number }} */ { method = "GET", timeoutMs }) => {
    let current = url;
    for (let hop = 0; hop < 6; hop++) {
      if (!isPublicHttpUrl(current)) return null;
      let res;
      try {
        res = await fetch(current, { method, redirect: "manual", headers: { "user-agent": UA, accept: "text/html,application/xhtml+xml,*/*;q=0.8" }, signal: AbortSignal.timeout(timeoutMs) });
      } catch {
        return null;
      }
      const next = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
      if (!next) return { res, finalUrl: current };
      await res.body?.cancel().catch(() => {});
      current = new URL(next, current).href;
    }
    return null;
  };
}

const slug = (/** @type {string} */ s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);

/** A picture file as the audit takes it, made smaller when the model API would refuse it. */
async function imageFromFile(/** @type {string} */ file, /** @type {string} */ id, /** @type {string} */ label) {
  let data = new Uint8Array(fs.readFileSync(file));
  const info = imageInfo(data);
  if (!info || data.length > 4_500_000 || Math.max(info.width, info.height) > 4000) {
    const { default: sharp } = await import("sharp");
    data = new Uint8Array(await sharp(data).rotate().resize({ width: 2000, height: 2000, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 88 }).toBuffer());
  }
  return { id, label, data };
}

/** Measures text contrast from rendered pixels: hide the text, photograph the backgrounds, compare with each text colour. */
async function measureContrast(/** @type {import("playwright").Page} */ page) {
  const { PNG } = await import("pngjs");
  const items = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = c.height = 1;
    const g = /** @type {CanvasRenderingContext2D} */ (c.getContext("2d", { willReadFrequently: true }));
    const rgb = (/** @type {string} */ col) => {
      g.clearRect(0, 0, 1, 1);
      g.fillStyle = col;
      g.fillRect(0, 0, 1, 1);
      const d = g.getImageData(0, 0, 1, 1).data;
      return [d[0], d[1], d[2], d[3] / 255];
    };
    const rows = [];
    const seen = new Set();
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (w.nextNode()) {
      const t = (w.currentNode.textContent ?? "").trim();
      const el = w.currentNode.parentElement;
      if (t.length < 3 || !el || seen.has(el)) continue;
      seen.add(el);
      const cs = getComputedStyle(el);
      const r = document.createRange();
      r.selectNodeContents(w.currentNode);
      const b = r.getBoundingClientRect();
      if (b.width < 8 || b.height < 6 || cs.visibility === "hidden" || b.left < 0 || b.right > innerWidth) continue;
      let op = 1;
      for (let e = /** @type {Element | null} */ (el); e; e = e.parentElement) op *= Number(getComputedStyle(e).opacity);
      if (op < 0.95) continue;
      if (cs.backgroundClip === "text" || cs.webkitBackgroundClip === "text") continue;
      rows.push({ text: t.slice(0, 60), size: parseFloat(cs.fontSize), weight: Number(cs.fontWeight), fg: rgb(cs.color), x: b.left + scrollX, y: b.top + scrollY, w: b.width, h: b.height });
    }
    return rows;
  });
  await page.addStyleTag({ content: "*{color:transparent !important;text-shadow:none !important;caret-color:transparent !important} *::before,*::after{color:transparent !important}" });
  await page.waitForTimeout(400);
  const png = PNG.sync.read(await page.screenshot({ fullPage: true }));
  const lum = (/** @type {number[]} */ [r, g, b]) => {
    const f = (/** @type {number} */ v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const failing = [];
  let measured = 0;
  for (const it of items) {
    const sum = [0, 0, 0];
    let n = 0;
    for (let i = 0; i < 9; i++) {
      const px = Math.round(it.x + (it.w * ((i % 3) + 0.5)) / 3);
      const py = Math.round(it.y + (it.h * (Math.floor(i / 3) + 0.5)) / 3);
      if (px < 0 || py < 0 || px >= png.width || py >= png.height) continue;
      const o = (py * png.width + px) * 4;
      sum[0] += png.data[o];
      sum[1] += png.data[o + 1];
      sum[2] += png.data[o + 2];
      n++;
    }
    if (!n) continue;
    measured++;
    const bg = sum.map((v) => v / n);
    const a = it.fg[3];
    const fg = [0, 1, 2].map((i) => it.fg[i] * a + bg[i] * (1 - a));
    const l1 = lum(fg);
    const l2 = lum(bg);
    const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    const need = it.size >= 24 || (it.size >= 18.66 && it.weight >= 700) ? 3 : 4.5;
    if (ratio < need) failing.push({ text: it.text, ratio: Number(ratio.toFixed(2)), need });
  }
  failing.sort((x, y) => x.ratio - y.ratio);
  return { measured, failing: failing.slice(0, 12) };
}

/**
 * What is above the fold: the type size the person's name is set in, and
 * every link and button with whether it is drawn as a button.
 * @param {import("playwright").Page} page
 * @param {string} name the person's full name, or ""
 */
const measureFirstScreen = (page, name) =>
  page.evaluate((fullName) => {
    const onScreen = (/** @type {Element} */ el) => {
      const b = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return b.width > 1 && b.height > 1 && b.top < innerHeight && b.bottom > 0 && b.left < innerWidth && b.right > 0 && cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) > 0.05;
    };
    const flat = (/** @type {string} */ s) => s.toLowerCase().replace(/\s+/g, " ").trim();
    // How solid a computed colour is, in any notation a browser reports: rgba(r, g, b, a), rgb(r g b / a), oklab(l a b / a), color(srgb r g b / a).
    const alpha = (/** @type {string} */ col) => {
      const m = /^[a-z-]+\(([^)]*)\)$/i.exec(col.trim());
      if (!m) return col.trim() === "transparent" || !col.trim() ? 0 : 1;
      const slash = m[1].split("/")[1];
      const last = slash ?? (m[1].split(",").length === 4 ? m[1].split(",")[3] : null);
      if (last == null) return 1;
      const n = parseFloat(last);
      return Number.isFinite(n) ? (last.trim().endsWith("%") ? n / 100 : n) : 1;
    };
    /** The largest size some on-screen element shows `needle` at, or null. */
    const sizeOf = (/** @type {string} */ needle) => {
      if (!needle) return null;
      let best = null;
      for (const el of document.querySelectorAll("body *")) {
        if (!(el instanceof HTMLElement) || !onScreen(el)) continue;
        const text = flat(el.innerText || "");
        if (!text.includes(needle) || text.length > 240) continue;
        // The deepest element holding it: skip one whose child holds it too.
        if ([...el.children].some((c) => c instanceof HTMLElement && flat(c.innerText || "").includes(needle))) continue;
        // When the name is split over child elements, the smallest of them is how small part of it is.
        const parts = [...el.querySelectorAll("*")].filter((c) => c instanceof HTMLElement && needle.split(" ").some((w) => flat(c.innerText || "") === w));
        const px = Math.min(parseFloat(getComputedStyle(el).fontSize), ...parts.map((c) => parseFloat(getComputedStyle(c).fontSize)));
        if (best == null || px > best) best = Math.round(px * 10) / 10;
      }
      return best;
    };
    const full = flat(fullName);
    const actions = [];
    const seen = new Set();
    // Every link and button, including a link with no href that a script makes clickable.
    for (const el of document.querySelectorAll("a, button, [role=button], [role=link]")) {
      if (!(el instanceof HTMLElement) || !onScreen(el)) continue;
      const text = (el.innerText || el.getAttribute("aria-label") || el.getAttribute("title") || "").replace(/\s+/g, " ").trim().slice(0, 60);
      const href = el.getAttribute("href") ?? "";
      if (!text || seen.has(`${text}|${href}`)) continue;
      seen.add(`${text}|${href}`);
      const cs = getComputedStyle(el);
      const b = el.getBoundingClientRect();
      const drawn = alpha(cs.backgroundColor) >= 0.08 || cs.backgroundImage !== "none" || (parseFloat(cs.borderTopWidth) >= 1 && cs.borderTopStyle !== "none" && alpha(cs.borderTopColor) >= 0.2);
      actions.push({ text, href, button: drawn && b.height >= 28 && b.height <= 90 && b.width <= 420 });
    }
    return { fullNamePx: sizeOf(full), firstNamePx: sizeOf(full.split(" ")[0] ?? ""), actions: actions.slice(0, 40) };
  }, name);

/** How many screens down the first project starts, or undefined when the page has no projects or work section we can find. */
const firstProjectScreens = (/** @type {import("playwright").Page} */ page) =>
  page.evaluate(() => {
    const byId = document.querySelector("#projects, #project, #work, #portfolio, #case-studies, [id*='project' i], section[id*='work' i]");
    const heading = [...document.querySelectorAll("h1, h2, h3")].find((h) => /\b(projects?|selected work|my work|recent work|case studies|portfolio|things i(?:'ve| have) (?:built|made))\b/i.test(h.textContent ?? "") && (h.textContent ?? "").trim().length < 60);
    const tops = [byId, heading].filter((el) => el instanceof HTMLElement && el.getBoundingClientRect().height > 0).map((el) => /** @type {Element} */ (el).getBoundingClientRect().top + scrollY);
    return tops.length ? Math.round((Math.min(...tops) / innerHeight) * 10) / 10 : undefined;
  });

/** Collects what goes wrong while a page loads: console errors, and requests that fail or answer 4xx/5xx. */
function watchErrors(/** @type {import("playwright").Page} */ page) {
  /** @type {string[]} */
  const logged = [];
  /** @type {{ url: string, status: number | null }[]} */
  const failed = [];
  const add = (/** @type {string} */ url, /** @type {number | null} */ status) => {
    if (!/^https?:/i.test(url) || failed.some((f) => f.url === url)) return;
    failed.push({ url: url.slice(0, 200), status });
  };
  page.on("console", (msg) => {
    // The browser logs every failed request as a console error too: those are counted once, as requests.
    if (msg.type() === "error" && !/Failed to load resource/i.test(msg.text()) && !logged.includes(msg.text().slice(0, 200))) logged.push(msg.text().slice(0, 200));
  });
  page.on("pageerror", (e) => logged.push(`uncaught: ${String(e?.message ?? e).slice(0, 200)}`));
  page.on("response", (res) => {
    if (res.status() >= 400) add(res.url(), res.status());
  });
  page.on("requestfailed", (req) => {
    if (!/ERR_ABORTED|NS_BINDING_ABORTED/i.test(req.failure()?.errorText ?? "")) add(req.url(), null);
  });
  return () => ({ console: logged.slice(0, 20), failedRequests: failed.slice(0, 20) });
}

/** Scrolls the whole page once so lazy content loads, then returns to the top. */
const settle = (/** @type {import("playwright").Page} */ page) =>
  page.evaluate(async () => {
    for (let y = 0; y < document.documentElement.scrollHeight; y += 600) {
      scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 150));
    }
    scrollTo(0, 0);
  });

/** Up to `max` screens of the page below the first, spread over its whole length. */
async function sectionShots(/** @type {import("playwright").Page} */ page, /** @type {string} */ tag, /** @type {string} */ label, /** @type {number} */ max) {
  const { height, view } = await page.evaluate(() => ({ height: document.documentElement.scrollHeight, view: innerHeight }));
  const screens = Math.max(0, Math.ceil(height / view) - 1);
  const count = Math.min(max, screens);
  const shots = [];
  for (let i = 1; i <= count; i++) {
    const y = Math.round((i * (height - view)) / count);
    await page.evaluate((top) => scrollTo(0, top), y);
    await page.waitForTimeout(450);
    const file = path.join(shotsDir, `${tag}-s${String(i).padStart(2, "0")}.jpg`);
    const data = new Uint8Array(await page.screenshot({ type: "jpeg", quality: 80, path: file }));
    shots.push({ id: `${tag}-s${String(i).padStart(2, "0")}`, label: `${label}, ${Math.round((100 * y) / Math.max(1, height - view))}% of the way down`, data });
  }
  await page.evaluate(() => scrollTo(0, 0));
  return shots;
}

/**
 * What a browser sees on the site: first screens and sections on desktop and
 * phone, the rendered HTML, one load's speed, the phone layout and contrast.
 * @param {import("playwright").Browser} browser
 * @param {string} url
 * @param {string} name the person's name, looked for on the first screen
 * @returns {Promise<import("../lib/presence/audit/types").SiteCapture>}
 */
async function captureSite(browser, url, name) {
  const host = new URL(url).host;
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", userAgent: UA });
  /** @type {import("../lib/presence/audit/types").SiteCapture} */
  const capture = {};
  try {
    const page = await desktop.newPage();
    const errors = watchErrors(page);
    await page.addInitScript(() => {
      /** @type {any} */ (window).__lcp = 0;
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) /** @type {any} */ (window).__lcp = e.startTime;
      }).observe({ type: "largest-contentful-paint", buffered: true });
    });
    await page.goto(url, { waitUntil: "load", timeout: 60_000 });
    await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
    await page.waitForTimeout(2500);
    const perf = await page.evaluate(() => {
      const nav = /** @type {PerformanceNavigationTiming | undefined} */ (performance.getEntriesByType("navigation")[0]);
      const fcp = performance.getEntriesByName("first-contentful-paint")[0]?.startTime;
      const transfer = /** @type {PerformanceResourceTiming[]} */ (performance.getEntriesByType("resource")).reduce((n, r) => n + (r.transferSize || 0), nav?.transferSize ?? 0);
      return { fcpMs: fcp, lcpMs: /** @type {any} */ (window).__lcp || undefined, loadMs: nav?.loadEventEnd, transferBytes: transfer };
    });
    capture.perf = { ...perf, source: "one desktop Chrome load from the machine that ran the audit, not a field measurement" };
    capture.desktopTop = { id: "site-desktop-top", label: `${host}, first screen on desktop (1440x900)`, data: new Uint8Array(await page.screenshot({ type: "jpeg", quality: 82, path: path.join(shotsDir, "site-desktop-top.jpg") })) };
    capture.firstScreen = await measureFirstScreen(page, name).catch(() => undefined);
    await settle(page);
    await page.waitForTimeout(600);
    capture.pageErrors = errors();
    const deskDepth = await firstProjectScreens(page).catch(() => undefined);
    if (deskDepth != null) capture.firstProjectScreens = { desktop: deskDepth };
    capture.renderedHtml = await page.content();
    capture.desktopSections = await sectionShots(page, "site-desktop", `${host} on desktop`, 6);
    capture.contrast = await measureContrast(page).catch(() => undefined);
  } finally {
    await desktop.close();
  }
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, reducedMotion: "reduce" });
  try {
    const page = await phone.newPage();
    await page.goto(url, { waitUntil: "load", timeout: 60_000 });
    await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
    await page.waitForTimeout(2500);
    capture.phoneTop = { id: "site-phone-top", label: `${host}, first screen on a phone (390x844)`, data: new Uint8Array(await page.screenshot({ type: "jpeg", quality: 82, path: path.join(shotsDir, "site-phone-top.jpg") })) };
    await settle(page);
    capture.phoneLayout = await page.evaluate(() => ({ viewportWidth: innerWidth, scrollWidth: document.documentElement.scrollWidth }));
    const phoneDepth = await firstProjectScreens(page).catch(() => undefined);
    if (phoneDepth != null) capture.firstProjectScreens = { ...capture.firstProjectScreens, phone: phoneDepth };
    capture.phoneSections = await sectionShots(page, "site-phone", `${host} on a phone`, 4);
  } finally {
    await phone.close();
  }
  return capture;
}

/** A first screen at desktop size, as a picture; with `html`, the rendered page too. */
async function captureTop(/** @type {import("playwright").Browser} */ browser, /** @type {string} */ url, /** @type {string} */ id, /** @type {string} */ label, /** @type {{ html?: string } | undefined} */ also = undefined) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", userAgent: UA });
  try {
    const page = await ctx.newPage();
    await page.goto(url, { waitUntil: "load", timeout: 45_000 });
    await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
    await page.waitForTimeout(2000);
    const shot = { id, label, data: new Uint8Array(await page.screenshot({ type: "jpeg", quality: 78, path: path.join(shotsDir, `${id}.jpg`) })) };
    if (also) also.html = await page.content();
    return shot;
  } catch {
    return undefined;
  } finally {
    await ctx.close();
  }
}

/** The result as a page of plain Markdown, for reading and for comparing two runs. */
function renderMarkdown(/** @type {import("../lib/presence/audit/types").AuditResult} */ r) {
  const lines = [`# Presence audit: ${r.subject.name ?? r.subject.githubLogin ?? r.subject.siteUrl ?? ""}`, "", `Audited ${r.auditedAt}.`, "", `**Overall ${r.overall.score ?? "no score"}** (${r.overall.surfacesRead} of ${r.overall.surfacesTotal} places read).`, "", r.headline, "", "| Place | Score | What was read |", "|---|---|---|"];
  for (const s of Object.values(r.surfaces)) {
    lines.push(`| ${s.id} | ${s.status === "read" ? `${s.score ?? "no score"}${s.potentialScore != null && s.potentialScore !== s.score ? ` (best real photo: ${s.potentialScore})` : ""}` : s.status} | ${s.status === "read" ? s.summary : (s.needs ?? s.error ?? "")} |`);
  }
  const finding = (/** @type {import("../lib/presence/audit/types").Finding} */ f, /** @type {number} */ i) => {
    lines.push("", `### ${i + 1}. ${f.title}`, "", `${f.surface}. ${f.effort}${f.thenEffort ? `, then ${f.thenEffort}` : ""}. Worth +${f.overallGain} overall${Object.entries(f.expectedGain).map(([s, g]) => `, +${g} ${s}`).join("")}.`, "");
    for (const e of f.evidence) lines.push(`- Evidence (${e.kind}, ${e.source}): ${e.text}`);
    lines.push("", `Why it matters: ${f.whyItMatters}`, "", `Peers${f.peerComparison.measured ? "" : " (not measured)"}: ${f.peerComparison.text}`, "", `Fix: ${f.fix}`);
    if (f.copyText) lines.push("", `Paste: ${f.copyText}`);
  };
  lines.push("", "## Top fixes");
  r.fixes.forEach(finding);
  lines.push("", "## Also worth doing");
  r.alsoWorthDoing.forEach(finding);
  lines.push("", "## Checklists");
  for (const s of Object.values(r.surfaces)) {
    if (s.status !== "read") continue;
    lines.push("", `### ${s.id} (${s.source})`, "", "| Check | By | Result | Note |", "|---|---|---|---|");
    for (const c of s.checks) lines.push(`| ${c.criterion} | ${c.by} | ${c.status} | ${c.note.replace(/\|/g, "/").replace(/\n/g, " ")} |`);
    if (s.advice?.length) lines.push("", "Advice:", ...s.advice.map((a) => `- ${a}`));
    if (s.caveats?.length) lines.push("", "Where this part is shaky:", ...s.caveats.map((c) => `- ${c}`));
  }
  lines.push("", `## What the second pass removed (${r.critic.removed.length}; it ${r.critic.ran ? "ran" : "did NOT run"}, kept ${r.critic.kept}, rewrote ${r.critic.rewritten})`, "");
  for (const x of r.critic.removed) lines.push(`- [${x.reason}] ${x.surface}: ${x.title}. ${x.note}`);
  lines.push("", "## Before you trust this audit", "", ...r.caveats.map((c) => `- ${c}`));
  lines.push("", "## Cost", "", `${r.usage.calls.length} model calls, ${r.usage.inputTokens.toLocaleString("en-US")} tokens in, ${r.usage.outputTokens.toLocaleString("en-US")} out, ${r.usage.usd == null ? "cost unknown" : `$${r.usage.usd.toFixed(2)}`}, ${Math.round(r.usage.ms / 1000)}s of model time.`, "", "| Stage | Model | In | Out | Images | Seconds | USD | OK |", "|---|---|---|---|---|---|---|---|");
  for (const c of r.usage.calls) lines.push(`| ${c.stage} | ${c.servedBy} | ${c.inputTokens} | ${c.outputTokens} | ${c.images} | ${Math.round(c.ms / 1000)} | ${c.usd ?? "?"} | ${c.ok ? "yes" : c.error} |`);
  return `${lines.join("\n")}\n`;
}

async function main() {
  // The key first: without it nothing is fetched, captured or written.
  let ai;
  try {
    ai = auditAiFromEnv(process.env);
  } catch (e) {
    if (!(e instanceof PresenceAiError)) throw e;
    console.error(`presence-audit: ${e.message}`);
    console.error("Run it with the key in the environment, for example: pass-env run -e ANTHROPIC_API_KEY=portfolio-rank/ANTHROPIC_API_KEY -- node scripts/presence-audit.mjs ...");
    process.exit(2);
  }
  fs.mkdirSync(shotsDir, { recursive: true });
  const site = one("--site");
  const github = one("--github");
  const peers = many("--peer").map((p) => ({ name: p.slice(0, p.indexOf("=")), url: p.slice(p.indexOf("=") + 1) }));

  /** @type {import("../lib/presence/audit/types").AuditInput} */
  const input = { subject: { name: one("--name"), field: one("--field"), oneLine: one("--line"), goal: /** @type {any} */ (one("--goal")) } };
  if (github) input.github = { login: github };
  const withScheme = (/** @type {string} */ u) => (/^https?:\/\//i.test(u) ? u : `https://${u}`);
  if (site) input.site = { url: withScheme(site), also: many("--also-site").map((u) => ({ url: withScheme(u) })) };

  const photos = many("--photo");
  if (photos.length) {
    input.photos = [];
    for (const p of photos) {
      const at = p.lastIndexOf("=");
      const file = at > 0 ? p.slice(0, at) : p;
      const shownOn = at > 0 ? p.slice(at + 1).split(",").map((s) => s.trim()).filter(Boolean) : [];
      input.photos.push({ image: await imageFromFile(file, slug(path.basename(file, path.extname(file))), path.basename(file)), shownOn });
    }
  }
  const resume = one("--resume");
  if (resume) {
    const bytes = new Uint8Array(fs.readFileSync(resume));
    input.resume = { ...(/\.pdf$/i.test(resume) ? { pdf: bytes } : { text: new TextDecoder().decode(bytes) }), targetRoles: many("--role") };
  }
  const liDir = one("--linkedin-export");
  const liText = one("--linkedin-text");
  const liShots = many("--linkedin-shot");
  if (liDir || liText || liShots.length) {
    const read = (/** @type {string} */ name) => (liDir && fs.existsSync(path.join(liDir, name)) ? fs.readFileSync(path.join(liDir, name), "utf8") : undefined);
    input.linkedin = {
      profileUrl: one("--linkedin-url"),
      export: { profile: read("Profile.csv"), positions: read("Positions.csv"), skills: read("Skills.csv"), education: read("Education.csv") },
      text: liText ? (/\.pdf$/i.test(liText) ? await extractResumeText(new Uint8Array(fs.readFileSync(liText)), { type: "application/pdf" }) : fs.readFileSync(liText, "utf8")) : undefined,
      screenshots: await Promise.all(liShots.map((f, i) => imageFromFile(f, `linkedin-shot-${i + 1}`, `LinkedIn profile screenshot ${i + 1}`))),
    };
  }

  const stages = planAudit(input);
  if (!stages.length) {
    console.error("presence-audit: nothing to audit. Give at least --github, --site, --photo, --resume or a --linkedin option.");
    process.exit(1);
  }

  if (!has("--no-capture") && (input.site || peers.length)) {
    const { chromium } = await import("playwright");
    const browser = await chromium.launch({ headless: true, args: ["--mute-audio"] });
    try {
      if (input.site) {
        console.log(`capture  ${input.site.url}`);
        input.site.capture = await captureSite(browser, input.site.url, input.subject.name ?? "").catch((e) => {
          console.log(`capture  failed: ${String(e?.message ?? e).split("\n")[0]}`);
          return undefined;
        });
        for (const also of input.site.also ?? []) {
          console.log(`capture  also ${also.url}`);
          /** @type {{ html?: string }} */
          const page = {};
          const host = new URL(also.url).host;
          const desktopTop = await captureTop(browser, also.url, `also-${slug(host)}`, `${host}, another site of the same person: first screen on desktop`, page);
          also.capture = { desktopTop, renderedHtml: page.html };
        }
      }
      input.peers = [];
      for (const p of peers) {
        console.log(`capture  peer ${p.name}`);
        input.peers.push({ ...p, desktopTop: await captureTop(browser, p.url, `peer-${slug(p.name)}`, `${p.name} (${p.url}), a top-ranked peer: first screen on desktop`) });
      }
    } finally {
      await browser.close();
    }
    // What the browser measured, without the pictures and the page: for reading next to the result.
    const c = input.site?.capture;
    if (c) fs.writeFileSync(path.join(out, "capture.json"), JSON.stringify({ perf: c.perf, phoneLayout: c.phoneLayout, contrast: c.contrast, firstScreen: c.firstScreen, firstProjectScreens: c.firstProjectScreens, pageErrors: c.pageErrors }, null, 2));
  } else if (peers.length) input.peers = peers;

  const fetcher = nodeFetcher();
  const stateFile = path.join(out, "state.json");
  let state = has("--continue") && fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, "utf8")) : createState();
  const deps = {
    ai,
    fetcher,
    githubToken: process.env.GITHUB_API_TOKEN || undefined,
    onProgress: (/** @type {import("../lib/presence/audit/types").ProgressStep} */ s) => console.log(`${s.stage.padEnd(8)} ${s.by ?? "    "} ${s.narration ?? ""}${s.narration && s.log ? " | " : ""}${s.log ?? ""}`),
  };
  for (const stage of stages) {
    const done = state.done.includes(stage) && (stage === "critic" ? state.critic?.ran : state.surfaces[stage]?.status === "read");
    // The critic and "together" read the other stages, so they run again whenever anything before them did.
    if (done && has("--continue") && stage !== "critic" && stage !== "together") continue;
    state = await runStage(input, state, stage, deps);
    fs.writeFileSync(stateFile, JSON.stringify(state, null, 1));
  }
  const result = finishAudit(input, state);
  fs.writeFileSync(path.join(out, "audit.json"), JSON.stringify(result, null, 1));
  fs.writeFileSync(path.join(out, "audit.md"), renderMarkdown(result));
  console.log(`\nOverall ${result.overall.score ?? "no score"} (${result.overall.surfacesRead} of ${result.overall.surfacesTotal} places read)`);
  for (const s of Object.values(result.surfaces)) console.log(`  ${s.id.padEnd(9)} ${s.status === "read" ? (s.score ?? "no score") : s.status}`);
  console.log(`${result.fixes.length} top fixes, ${result.alsoWorthDoing.length} more, ${result.critic.removed.length} removed.`);
  console.log(`${result.usage.calls.length} model calls, ${result.usage.inputTokens} tokens in, ${result.usage.outputTokens} out, ${result.usage.usd == null ? "cost unknown" : `$${result.usage.usd.toFixed(2)}`}.`);
  console.log(`Wrote ${path.join(out, "audit.json")} and ${path.join(out, "audit.md")}`);
  // An audit that read nothing is a failed run, whatever it wrote.
  if (result.overall.surfacesRead === 0) process.exitCode = 3;
}

await main();
