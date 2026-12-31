// @ts-check
// What a real browser sees on a person's site, for the audit's site and
// photo stages (./types.ts SiteCapture): first screens and sections on
// desktop and phone, the rendered HTML, one load's speed, the phone layout,
// text contrast, what is on the first screen, how far down the first project
// is, what failed while the page loaded, and the pictures of a person the
// page shows (./pictures.mjs decides which of them count).
//
// Every function takes a Playwright browser or page and returns bytes: it
// writes nothing. Two callers share it, so the site is captured one way:
// scripts/presence-audit.mjs (an audit from the command line) and
// scripts/presence-capture.mjs (the capture of an account's audit, which
// GitHub Actions runs in production: the Worker has no browser).
// Node only (Playwright, pngjs).
import { BLOCKED_HEADER } from "../../../pipeline/net-guard-node.mjs";
import { imageInfo } from "./image.mjs";
import { filterWords, pickPortraits, portraitScan } from "./pictures.mjs";
import { readWords, wordsOf } from "./words.mjs";

/** @typedef {import("playwright").Page} Page */
/** @typedef {import("playwright").Browser} Browser */

/** What a browser may be given of this process's environment: where its programs, home, fonts, language and temporary files are. */
const BROWSER_ENV = ["PATH", "HOME", "USER", "LOGNAME", "TMPDIR", "LANG", "LANGUAGE", "LC_ALL", "LC_CTYPE", "TZ", "FONTCONFIG_FILE", "FONTCONFIG_PATH", "LD_LIBRARY_PATH", "XDG_RUNTIME_DIR", "XDG_CONFIG_HOME", "XDG_CACHE_HOME"];

/**
 * How the capture job starts Chromium, which opens pages nobody here has
 * checked. Without `env` Playwright hands the browser this process's whole
 * environment, database token and storage key included; without
 * `chromiumSandbox` it turns Chromium's sandbox off. On a machine that cannot
 * run the sandbox the browser does not start, and the capture fails.
 * @param {string} proxy the filtering proxy's address (pipeline/net-guard-node.mjs)
 * @param {Record<string, string | undefined>} [env]
 */
export const captureLaunch = (proxy, env = process.env) => ({
  headless: true,
  chromiumSandbox: true,
  env: Object.fromEntries(BROWSER_ENV.flatMap((name) => (env[name] === undefined ? [] : [[name, String(env[name])]]))),
  proxy: { server: proxy },
  args: ["--mute-audio", "--proxy-bypass-list=<-loopback>"],
});

/**
 * Opens the page to capture. An https address the proxy refuses fails by
 * itself; a plain http one shows the proxy's own page, which must not be taken
 * for the site.
 * @param {Page} page
 * @param {string} url
 * @param {number} timeout
 */
async function open(page, url, timeout) {
  const res = await page.goto(url, { waitUntil: "load", timeout });
  if (res?.headers()[BLOCKED_HEADER]) throw new Error("the address does not lead to a public website");
}

/** Measures text contrast from rendered pixels: hide the text, photograph the backgrounds, compare with each text colour. */
export async function measureContrast(/** @type {Page} */ page) {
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
 * @param {Page} page
 * @param {string} name the person's full name, or ""
 */
export const measureFirstScreen = (page, name) =>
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
export const firstProjectScreens = (/** @type {Page} */ page) =>
  page.evaluate(() => {
    const byId = document.querySelector("#projects, #project, #work, #portfolio, #case-studies, [id*='project' i], section[id*='work' i]");
    const heading = [...document.querySelectorAll("h1, h2, h3")].find((h) => /\b(projects?|selected work|my work|recent work|case studies|portfolio|things i(?:'ve| have) (?:built|made))\b/i.test(h.textContent ?? "") && (h.textContent ?? "").trim().length < 60);
    const tops = [byId, heading].filter((el) => el instanceof HTMLElement && el.getBoundingClientRect().height > 0).map((el) => /** @type {Element} */ (el).getBoundingClientRect().top + scrollY);
    return tops.length ? Math.round((Math.min(...tops) / innerHeight) * 10) / 10 : undefined;
  });

/** Collects what goes wrong while a page loads: console errors, and requests that fail or answer 4xx/5xx. */
export function watchErrors(/** @type {Page} */ page) {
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

/**
 * Scrolls the whole page once so lazy content loads, then returns to the top.
 * Here and below the jumps are "instant": on a page that scrolls smoothly, a
 * plain scrollTo is still under way when the next one starts, so the bottom
 * was never reached and the pictures showed another place than their label.
 */
export const settle = (/** @type {Page} */ page) =>
  page.evaluate(async () => {
    for (let y = 0; y < document.documentElement.scrollHeight; y += 600) {
      scrollTo({ top: y, behavior: "instant" });
      await new Promise((r) => setTimeout(r, 150));
    }
    scrollTo({ top: 0, behavior: "instant" });
  });

/** Up to `max` screens of the page below the first, spread over its whole length. */
export async function sectionShots(/** @type {Page} */ page, /** @type {string} */ tag, /** @type {string} */ label, /** @type {number} */ max) {
  const { height, view } = await page.evaluate(() => ({ height: document.documentElement.scrollHeight, view: innerHeight }));
  const screens = Math.max(0, Math.ceil(height / view) - 1);
  const count = Math.min(max, screens);
  /** @type {import("./types").ImageRef[]} */
  const shots = [];
  for (let i = 1; i <= count; i++) {
    const y = Math.round((i * (height - view)) / count);
    await page.evaluate((top) => scrollTo({ top, behavior: "instant" }), y);
    await page.waitForTimeout(450);
    const data = new Uint8Array(await page.screenshot({ type: "jpeg", quality: 80 }));
    shots.push({ id: `${tag}-s${String(i).padStart(2, "0")}`, label: `${label}, ${Math.round((100 * y) / Math.max(1, height - view))}% of the way down`, data });
  }
  await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
  return shots;
}

/** The most pictures of a person kept from one page. */
export const MAX_PORTRAITS = 3;
const PORTRAIT_MAX_BYTES = 4_500_000;
/** The longest side a picture is drawn again at. */
const DRAWN_MAX_PX = 900;
/** Plain CSS filter functions and nothing else: no url(), which would load something. */
const PLAIN_FILTER = /^(?:\s*(?:blur|brightness|contrast|grayscale|hue-rotate|invert|opacity|saturate|sepia)\([\d.a-z%\s-]*\))+\s*$/i;

/**
 * A picture the way the page draws it: through its CSS filter and cut to the
 * frame it is shown in. The file alone would be judged for colours and edges
 * no visitor sees. Null when the page shows the file as it is, or when it
 * cannot be drawn.
 * @param {Page} page
 * @param {Uint8Array} data
 * @param {{ mediaType: string, width: number, height: number }} file
 * @param {import("./pictures.mjs").PortraitCandidate} c
 */
async function drawnPicture(page, data, file, c) {
  const filter = c.filter && PLAIN_FILTER.test(c.filter) && filterWords(c.filter) ? c.filter : "";
  const cut = c.fit === "cover" && Math.abs(c.width / c.height / (file.width / file.height) - 1) > 0.08;
  if (!filter && !cut) return null;
  const ratio = cut ? c.width / c.height : file.width / file.height;
  // As large as the file allows inside the frame, so that a small frame is not judged as a small picture.
  const width = Math.min(DRAWN_MAX_PX, DRAWN_MAX_PX * ratio, file.width, file.height * ratio);
  const height = width / ratio;
  const sheet = await page.context().newPage();
  try {
    await sheet.setViewportSize({ width: Math.ceil(width) + 20, height: Math.ceil(height) + 20 });
    await sheet.setContent('<body style="margin:0;background:#fff"><img id="picture" style="display:block">');
    await sheet.evaluate(
      async ({ src, w, h, filterCss, position }) => {
        const img = /** @type {HTMLImageElement} */ (document.getElementById("picture"));
        Object.assign(img.style, { width: `${w}px`, height: `${h}px`, objectFit: "cover", objectPosition: position, filter: filterCss });
        img.src = src;
        await img.decode();
      },
      { src: `data:${file.mediaType};base64,${Buffer.from(data).toString("base64")}`, w: Math.round(width), h: Math.round(height), filterCss: filter, position: c.position || "50% 50%" }
    );
    return new Uint8Array(await sheet.locator("#picture").screenshot({ type: "jpeg", quality: 90, timeout: 10_000 }));
  } catch {
    return null;
  } finally {
    await sheet.close().catch(() => {});
  }
}

/**
 * Whether the page at its present width shows each of these pictures: true,
 * false when the page has it and hides it, null when it is not in the page.
 * A picture is known by its file name, which a page keeps when it serves
 * another size of it.
 * @param {Page} page at the top of a settled page
 * @param {string[]} srcs
 * @returns {Promise<(boolean | null)[]>}
 */
export function picturesShown(page, srcs) {
  return page.evaluate((list) => {
    const nameOf = (/** @type {string} */ src) => {
      try {
        const url = new URL(src, location.href);
        // An image service carries the picture's own address in a parameter.
        const inner = url.searchParams.get("url");
        return decodeURIComponent((inner ?? url.pathname).split("?")[0].split("/").pop() ?? "").toLowerCase();
      } catch {
        return "";
      }
    };
    const shown = (/** @type {Element} */ el) => {
      const b = el.getBoundingClientRect();
      if (b.width < 24 || b.height < 24) return false;
      for (let e = /** @type {Element | null} */ (el); e; e = e.parentElement) {
        const cs = getComputedStyle(e);
        if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) < 0.1) return false;
      }
      return true;
    };
    return list.map((src) => {
      const name = nameOf(src);
      if (name.length < 5) return null;
      const same = [
        ...[...document.images].filter((i) => [i.currentSrc, i.src].some((s) => s && nameOf(s) === name) || decodeURIComponent(i.srcset.replace(/%(?![0-9a-f]{2})/gi, "%25")).toLowerCase().includes(name)),
        ...[...document.querySelectorAll("div, span, a, figure, section > *")].filter((e) => getComputedStyle(e).backgroundImage.toLowerCase().includes(name)),
      ];
      return same.length ? same.some(shown) : null;
    });
  }, srcs);
}

/**
 * The pictures of a person the page shows (./pictures.mjs portraitScan and
 * pickPortraits decide which images those are): each as the page draws it.
 * That is the file the site serves when it is a JPEG, PNG, WebP or GIF of a
 * usable size and is shown as it is; the file drawn again through the page's
 * filter and crop when it has them; otherwise a photograph of the element.
 * @param {Page} page at the top of a settled page
 * @param {{ host: string, name: string }} about
 * @returns {Promise<import("./pictures.mjs").SitePortrait[]>}
 */
export async function capturePortraits(page, { host, name }) {
  const found = await page.evaluate(portraitScan, { name });
  const picked = pickPortraits(found.candidates, { max: MAX_PORTRAITS });
  /** @type {import("./pictures.mjs").SitePortrait[]} */
  const out = [];
  for (const [i, c] of picked.entries()) {
    /** @type {Uint8Array | null} */
    let data = null;
    let from = "file";
    /** @type {{ width: number, height: number } | null} */
    let fileSize = null;
    if (/^https?:/i.test(c.src)) {
      const res = await page.context().request.get(c.src, { timeout: 15_000, headers: { accept: "image/webp,image/png,image/jpeg,image/gif;q=0.9,image/*;q=0.5" } }).catch(() => null);
      const body = res?.ok() ? new Uint8Array(await res.body().catch(() => Buffer.alloc(0))) : null;
      const info = body && body.length <= PORTRAIT_MAX_BYTES ? imageInfo(body) : null;
      if (body && info) {
        data = body;
        const drawn = await drawnPicture(page, body, info, c);
        if (drawn) {
          data = drawn;
          from = "as the page draws it";
          fileSize = { width: info.width, height: info.height };
        }
      }
    }
    if (!data) {
      from = "as drawn";
      const el = page.locator(`[data-presence-portrait="${c.index}"]`).first();
      data = await el.screenshot({ type: "jpeg", quality: 90, timeout: 10_000 }).then((b) => new Uint8Array(b), () => null);
    }
    if (!data) continue;
    const where = c.firstScreen ? "first screen" : c.inAbout ? "about section" : "further down the page";
    const look = filterWords(c.filter);
    out.push({
      id: `site-portrait-${i + 1}`,
      label: `Picture on ${host}, ${where}: shown at ${Math.round(c.width)}x${Math.round(c.height)}px${c.round ? " with round corners" : ""}${look ? `, ${look} (the page's own filter)` : ""}${c.alt ? `, described by the site as "${c.alt.slice(0, 80)}"` : ""} (${from})`,
      ...(fileSize ? { fileWidth: fileSize.width, fileHeight: fileSize.height } : {}),
      data,
      where,
      firstScreen: c.firstScreen,
      shownWidth: Math.round(c.width),
      shownHeight: Math.round(c.height),
      alt: c.alt.slice(0, 120),
      src: /^https?:/i.test(c.src) ? c.src.slice(0, 500) : "",
    });
  }
  await page.evaluate(() => document.querySelectorAll("[data-presence-portrait]").forEach((el) => el.removeAttribute("data-presence-portrait"))).catch(() => {});
  return out;
}

/**
 * What a browser sees on the site: first screens and sections on desktop and
 * phone, the rendered HTML, one load's speed, the phone layout, contrast, and
 * the pictures of a person on the page.
 * @param {Browser} browser
 * @param {string} url
 * @param {string} name the person's name, looked for on the first screen
 * @param {{ userAgent?: string }} [options]
 * @returns {Promise<import("./types").SiteCapture & { portraits?: import("./pictures.mjs").SitePortrait[] }>}
 */
export async function captureSite(browser, url, name, { userAgent } = {}) {
  const host = new URL(url).host;
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", ...(userAgent ? { userAgent } : {}) });
  /** @type {import("./types").SiteCapture & { portraits?: import("./pictures.mjs").SitePortrait[] }} */
  const capture = {};
  /** @type {Awaited<ReturnType<typeof readWords>> | undefined} */
  let onDesktop;
  try {
    const page = await desktop.newPage();
    const errors = watchErrors(page);
    await page.addInitScript(() => {
      /** @type {any} */ (window).__lcp = 0;
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) /** @type {any} */ (window).__lcp = e.startTime;
      }).observe({ type: "largest-contentful-paint", buffered: true });
    });
    await open(page, url, 60_000);
    await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
    await page.waitForTimeout(2500);
    const perf = await page.evaluate(() => {
      const nav = /** @type {PerformanceNavigationTiming | undefined} */ (performance.getEntriesByType("navigation")[0]);
      const fcp = performance.getEntriesByName("first-contentful-paint")[0]?.startTime;
      const transfer = /** @type {PerformanceResourceTiming[]} */ (performance.getEntriesByType("resource")).reduce((n, r) => n + (r.transferSize || 0), nav?.transferSize ?? 0);
      return { fcpMs: fcp, lcpMs: /** @type {any} */ (window).__lcp || undefined, loadMs: nav?.loadEventEnd, transferBytes: transfer };
    });
    capture.perf = { ...perf, source: "one desktop Chrome load from the machine that ran the audit, not a field measurement" };
    capture.desktopTop = { id: "site-desktop-top", label: `${host}, first screen on desktop (1440x900)`, data: new Uint8Array(await page.screenshot({ type: "jpeg", quality: 82 })) };
    capture.firstScreen = await measureFirstScreen(page, name).catch(() => undefined);
    await settle(page);
    await page.waitForTimeout(600);
    capture.pageErrors = errors();
    onDesktop = await readWords(page).catch(() => undefined);
    const deskDepth = await firstProjectScreens(page).catch(() => undefined);
    if (deskDepth != null) capture.firstProjectScreens = { desktop: deskDepth };
    capture.renderedHtml = await page.content();
    capture.desktopSections = await sectionShots(page, "site-desktop", `${host} on desktop`, 6);
    capture.portraits = await capturePortraits(page, { host, name }).catch(() => []);
    capture.contrast = await measureContrast(page).catch(() => undefined);
  } finally {
    await desktop.close();
  }
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, reducedMotion: "reduce" });
  try {
    const page = await phone.newPage();
    await open(page, url, 60_000);
    await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
    await page.waitForTimeout(2500);
    capture.phoneTop = { id: "site-phone-top", label: `${host}, first screen on a phone (390x844)`, data: new Uint8Array(await page.screenshot({ type: "jpeg", quality: 82 })) };
    await settle(page);
    capture.phoneLayout = await page.evaluate(() => ({ viewportWidth: innerWidth, scrollWidth: document.documentElement.scrollWidth }));
    const phoneDepth = await firstProjectScreens(page).catch(() => undefined);
    if (phoneDepth != null) capture.firstProjectScreens = { ...capture.firstProjectScreens, phone: phoneDepth };
    capture.words = wordsOf(onDesktop, await readWords(page).catch(() => undefined));
    const portraits = capture.portraits ?? [];
    const onPhone = portraits.length ? await picturesShown(page, portraits.map((p) => p.src)).catch(() => []) : [];
    portraits.forEach((p, i) => {
      p.onPhone = onPhone[i] ?? null;
      if (p.onPhone === false) p.label = `${p.label}. Phones do not show it: the page hides it there.`;
    });
    capture.phoneSections = await sectionShots(page, "site-phone", `${host} on a phone`, 4);
  } finally {
    await phone.close();
  }
  return capture;
}

/**
 * A first screen at desktop size, as a picture; with `also`, the rendered page too.
 * @param {Browser} browser
 * @param {string} url
 * @param {string} id
 * @param {string} label
 * @param {{ html?: string }} [also]
 * @param {{ userAgent?: string }} [options]
 * @returns {Promise<import("./types").ImageRef | undefined>}
 */
export async function captureTop(browser, url, id, label, also = undefined, { userAgent } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", ...(userAgent ? { userAgent } : {}) });
  try {
    const page = await ctx.newPage();
    await open(page, url, 45_000);
    await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
    await page.waitForTimeout(2000);
    const shot = { id, label, data: new Uint8Array(await page.screenshot({ type: "jpeg", quality: 78 })) };
    if (also) also.html = await page.content();
    return shot;
  } catch {
    return undefined;
  } finally {
    await ctx.close();
  }
}
