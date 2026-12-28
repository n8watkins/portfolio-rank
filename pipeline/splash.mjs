// Splash gates (owner, 2026-11-13): some portfolios open on a screen that
// asks for a click first ("CLICK TO CONTINUE", "Enter", "Press any key",
// "Skip intro", or a loader stuck at 100%), so the capture saw an empty
// page and the grade judged that. When the first screen has very little
// text and shows such a gate, the capture clicks it (the button or link
// with that text, else the page's centre), waits up to GATE_WAIT_MS for
// content, and goes on as normal. At most MAX_GATE_CLICKS clicks, so a page
// that keeps asking never loops. The capture records what it passed in its
// meta (pipeline/capture.mjs, meta.splash).
//
// The capture runs three passes in this order, each on the desktop and the
// phone view: the splash gate (passSplashGate), a dialog on top
// (passModal, meta.modal) and a mode picker (passModePicker, meta.mode).
// Whether the screen still does not show the site afterwards is decided by
// pipeline/capture-blocked.mjs.
//
// Every click and key press here runs inside a click guard window
// (./click-guard.mjs): nothing that would send data (a form post, a sign-up,
// a vote, a GET form's fields) leaves the browser while it is open. Each pass
// takes the visit's guard as `guard` (the capture stores what it held back,
// meta.clickGuard); without one it makes its own.

import { clickGuard } from "./click-guard.mjs";

/** A first screen with fewer words than this can be a gate. */
export const GATE_MAX_WORDS = 40;
export const MAX_GATE_CLICKS = 2;
export const GATE_WAIT_MS = 3000;
/** How long a loader still counting up ("72 %") is given to reach 100% before the gate is clicked. */
export const LOADER_WAIT_MS = 8000;
/**
 * How long a first screen with no text at all (a boot screen, a black
 * loader) is given to show some before the gate check gives up: a fake
 * desktop's lock screen ("Press Enter or Click to continue") appears only
 * after a few seconds of black.
 */
export const BOOT_WAIT_MS = 8000;

// Gate wording, matched on whole words in the visible text (lower case).
// Plain words ("enter", "start", "continue", "come in", "unlock") also
// appear on short real pages ("Start a project"), so they count only on a
// nearly empty screen (WEAK_MAX_WORDS) and only as an element's whole text.
const STRONG = [
  "click to continue",
  "click to enter",
  "click to unlock",
  "tap to continue",
  "tap to enter",
  "tap to unlock",
  "press any key",
  "press enter",
  "skip intro",
  "enter site",
  "enter the site",
];
const WEAK = ["enter", "start", "continue", "come in", "unlock"];
/**
 * In the browser: whether the screen now asks for a password or passcode (a
 * visible password field, or a passcode prompt). The capture never types
 * one, so a gate that leads there is not passable by a default action.
 */
function asksForPassword() {
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
  };
  if ([...document.querySelectorAll("input[type=password]")].some(visible)) return true;
  return /(^|[^a-z])enter\s+(your\s+)?(password|passcode|pin)([^a-z]|$)/i.test(document.body?.innerText ?? "");
}

/** Screen text that asks for a key: Enter is pressed as well as the click. */
const ASKS_FOR_KEY = /(^|[^a-z])press\s+(enter|any\s+key|return)([^a-z]|$)/;
export const WEAK_MAX_WORDS = 10;

/**
 * Whether a first screen is a gate, from its visible text: { gate: false }
 * or { gate: true, phrase } (phrase null for a loader stuck at 100%).
 * @param {string} text
 */
export function detectGate(text) {
  const t = String(text ?? "").replace(/\s+/g, " ").trim().toLowerCase();
  const words = t ? t.split(" ").length : 0;
  if (words === 0 || words >= GATE_MAX_WORDS) return { gate: false, words };
  const has = (p) => new RegExp(`(^|[^a-z])${p.replace(/ /g, "\\s+")}([^a-z]|$)`).test(t);
  for (const p of STRONG) if (has(p)) return { gate: true, phrase: p, exact: false, words };
  if (words <= WEAK_MAX_WORDS) for (const p of WEAK) if (has(p)) return { gate: true, phrase: p, exact: true, words };
  if (/(^|\s)100\s?%(\s|$)/.test(t) && words <= 6) return { gate: true, phrase: null, exact: false, words };
  return { gate: false, words };
}

/** The page's visible text (in the browser). */
const visibleText = () => document.body?.innerText ?? "";

/**
 * In the browser: the visible clickable element whose own text is the
 * phrase (a button, a link, or anything with role=button or a pointer
 * cursor), marked with data-pr-gate so Playwright can click it; true when
 * one was found. With `mark` false it only answers whether there is one
 * (the capture's blocked check, pipeline/capture-blocked.mjs).
 */
export function findGateTarget([phrase, exact, mark = true]) {
  const want = phrase.toLowerCase();
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
  };
  const candidates = [...document.querySelectorAll("button, a, [role=button], [onclick], div, span, p, h1, h2, h3")].filter((el) => {
    const own = (el.innerText ?? "").replace(/\s+/g, " ").trim().toLowerCase();
    return own && (exact ? own.replace(/[^a-z ]/g, "").trim() === want : own.length <= want.length + 40 && own.includes(want)) && visible(el);
  });
  // The smallest match (the button itself, not the section around it), clickable ones first.
  candidates.sort((a, b) => {
    const click = (el) => (el.matches("button, a, [role=button], [onclick]") || getComputedStyle(el).cursor === "pointer" ? 0 : 1);
    return click(a) - click(b) || a.innerText.length - b.innerText.length;
  });
  if (!candidates[0]) return false;
  if (mark) candidates[0].setAttribute("data-pr-gate", "1");
  return true;
}

const wordsOf = (t) => (String(t ?? "").replace(/\s+/g, " ").trim() ? String(t).replace(/\s+/g, " ").trim().split(" ").length : 0);

/** A URL's host without www, to tell a click that left the site; "" for a bad URL. */
const hostOf = (u) => {
  try {
    return new URL(u).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
};

/**
 * Passes a splash gate on a loaded Playwright page, if there is one.
 * Returns null when the first screen isn't a gate, else
 * { passed, clicks, phrase, how: ("element" | "centre" | "key")[], words }.
 * @param {import("playwright").Page} page
 */
export async function passSplashGate(page, { maxClicks = MAX_GATE_CLICKS, waitMs = GATE_WAIT_MS, bootWaitMs = BOOT_WAIT_MS, guard = clickGuard(page) } = {}) {
  let text = await page.evaluate(visibleText).catch(() => "");
  // A screen with no text yet may be booting: give it a few seconds to show some.
  for (const until = Date.now() + bootWaitMs; wordsOf(text) === 0 && Date.now() < until; ) {
    await page.waitForTimeout(250);
    text = await page.evaluate(visibleText).catch(() => text);
  }
  let found = detectGate(text);
  if (!found.gate) return null;
  const first = found;
  const start = page.url();
  const how = [];
  let clicks = 0;
  while (found.gate && clicks < maxClicks) {
    // A loader still counting ("72 %") isn't ready to be clicked: wait for it to reach 100 or go.
    const counting = (t) => [...String(t).matchAll(/(^|[^\d])(\d{1,2})\s?%/g)].length > 0 && !/(^|[^\d])100\s?%/.test(String(t));
    for (const until = Date.now() + LOADER_WAIT_MS; counting(text) && Date.now() < until; ) {
      await page.waitForTimeout(250);
      text = await page.evaluate(visibleText).catch(() => text);
    }
    await page.waitForTimeout(300);
    const marked = found.phrase ? await page.evaluate(findGateTarget, [found.phrase, found.exact]).catch(() => false) : false;
    // A plain word ("Start") is clicked only on its own button or link, never the page centre.
    if (!marked && found.exact) break;
    clicks++;
    // The click, the key and the wait for their effects, with nothing sent on the visitor's behalf (./click-guard.mjs).
    await guard.during(marked ? found.phrase : "the page centre", async () => {
      if (marked) {
        // A real click at the label's position, as a person makes it: gates often draw the
        // label with pointer-events: none under a full-screen layer that takes the click.
        const box = await page.locator("[data-pr-gate]").boundingBox().catch(() => null);
        if (box) await page.mouse.click(Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2)).catch(() => {});
        how.push("element");
      } else {
        const v = page.viewportSize() ?? { width: 1440, height: 900 };
        await page.mouse.click(Math.round(v.width / 2), Math.round(v.height / 2)).catch(() => {});
        how.push("centre");
      }
      // The screen asks for a key ("Press Enter or Click to continue"): press it too.
      if (ASKS_FOR_KEY.test(String(text).replace(/\s+/g, " ").toLowerCase())) {
        await page.keyboard.press("Enter").catch(() => {});
        how.push("key");
      }
      await page.evaluate(() => document.querySelector("[data-pr-gate]")?.removeAttribute("data-pr-gate")).catch(() => {});
      // Up to waitMs for content: more words than the gate had, or a page that navigated.
      const before = wordsOf(text);
      const until = Date.now() + waitMs;
      for (;;) {
        await page.waitForTimeout(250);
        text = await page.evaluate(visibleText).catch(() => "");
        if (wordsOf(text) > Math.max(before, GATE_MAX_WORDS / 2) || Date.now() >= until) break;
      }
      await page.waitForLoadState("networkidle", { timeout: 2000 }).catch(() => {});
    });
    // A click that left the site (a contact link, a social profile) is undone: the capture is of the portfolio.
    if (hostOf(page.url()) !== hostOf(start)) {
      await page.goto(start, { waitUntil: "load", timeout: 30000 }).catch(() => {});
      return { passed: false, clicks, phrase: first.phrase, how, left: true, words: { before: first.words, after: first.words } };
    }
    // A gate that leads to a password or passcode prompt is undone too: no
    // password is ever typed, and the welcome screen (often with the
    // person's name) shows more than a password box.
    if (await page.evaluate(asksForPassword).catch(() => false)) {
      await page.goto(start, { waitUntil: "load", timeout: 30000 }).catch(() => {});
      await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
      return { passed: false, clicks, phrase: first.phrase, how, password: true, words: { before: first.words, after: first.words } };
    }
    text = await page.evaluate(visibleText).catch(() => text);
    found = detectGate(text);
  }
  if (clicks === 0) return null;
  return { passed: !found.gate, clicks, phrase: first.phrase, how, words: { before: first.words, after: wordsOf(text) } };
}

// Modals on load (owner, 2026-11-13): a dialog over a page that is already
// there ("Choose a Theme" with nine options and "Continue with ChatGPT"
// over 216 words of page), which the gate check never sees because the
// page under it has plenty of text. When a visible dialog is on top after
// load (role=dialog or aria-modal or an open <dialog> covering at least
// MODAL_MIN_DIALOG of the screen, or a fixed overlay covering more than
// MODAL_MIN_OVERLAY of it), the capture does what a visitor does to get the
// site's default view: it clicks the dialog's primary button (Continue,
// Enter, Start, Get started, Come in, Unlock, Click/Tap/Press to enter,
// continue or unlock, else Close), or presses Escape when there is
// none, then checks once more. A cookie bar is too small to count.
export const MODAL_MIN_DIALOG = 0.2;
export const MODAL_MIN_OVERLAY = 0.5;
export const MODAL_WAIT_MS = 2500;

/**
 * In the browser: the dialog on top, or null. Marks it data-pr-modal and its
 * primary button data-pr-modal-go; returns { kind, area, button } (button:
 * the label, or null when Escape is the way out).
 */
function findModal([minDialog, minOverlay]) {
  for (const el of document.querySelectorAll("[data-pr-modal], [data-pr-modal-go]")) {
    el.removeAttribute("data-pr-modal");
    el.removeAttribute("data-pr-modal-go");
  }
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const area = (r) => (Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0))) / (vw * vh);
  const shown = (el) => {
    const s = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity) >= 0.05;
  };
  // On top: the element at the dialog's centre belongs to it.
  const onTop = (el) => {
    const r = el.getBoundingClientRect();
    const x = Math.min(Math.max((r.left + r.right) / 2, 1), vw - 1);
    const y = Math.min(Math.max((r.top + r.bottom) / 2, 1), vh - 1);
    const hit = document.elementFromPoint(x, y);
    return Boolean(hit && (el === hit || el.contains(hit)));
  };
  const words = (t) => (String(t ?? "").match(/\S+/g) ?? []).length;
  let found = null;
  for (const el of document.querySelectorAll("[role=dialog], [role=alertdialog], [aria-modal=true], dialog[open]")) {
    if (shown(el) && area(el.getBoundingClientRect()) >= minDialog && onTop(el)) {
      found = { el, kind: "dialog" };
      break;
    }
  }
  if (!found) {
    // A fixed overlay: covers most of the screen, sits on top, holds little text itself, and
    // actually hides page text in the first screen (text outside it whose spot it covers). A site
    // drawn inside a full-screen fixed container (a canvas-style portfolio) is the page, not an
    // overlay: nothing outside it is covered. Neither is text for screen readers only, kept in a box
    // of one pixel that clips it (barathchander.is-a.dev, 2026-12): nobody would see it anyway.
    const clippedAway = (t) => {
      for (let a = t; a && a !== document.body; a = a.parentElement) {
        if (a.offsetWidth <= 1 && a.offsetHeight <= 1 && getComputedStyle(a).overflow !== "visible") return true;
      }
      return false;
    };
    const covered = (overlay) => {
      let n = 0;
      for (const t of document.querySelectorAll("h1, h2, h3, p, li, a, span, button")) {
        if (overlay.contains(t) || t.children.length > 3) continue;
        const r = t.getBoundingClientRect();
        if (r.width < 2 || r.height < 2 || r.bottom <= 0 || r.top >= vh || r.right <= 0 || r.left >= vw) continue;
        const s = getComputedStyle(t);
        if (s.visibility === "hidden" || s.display === "none") continue;
        const hit = document.elementFromPoint(Math.min(Math.max((r.left + r.right) / 2, 1), vw - 1), Math.min(Math.max((r.top + r.bottom) / 2, 1), vh - 1));
        if (hit && overlay.contains(hit) && !clippedAway(t)) n += words(t.innerText);
        if (n >= 20) return true;
      }
      return false;
    };
    for (const el of document.querySelectorAll("body *")) {
      const s = getComputedStyle(el);
      if (s.position !== "fixed" || !shown(el)) continue;
      if (area(el.getBoundingClientRect()) <= minOverlay || !onTop(el)) continue;
      const own = words(el.innerText);
      if (own === 0 || own > 150 || !covered(el)) continue;
      found = { el, kind: "overlay" };
      break;
    }
  }
  if (!found) return null;
  // A gate's wording counts too: "CLICK TO ENTER" over a page with plenty of text never trips the splash check.
  // "COME IN" on a door, "Tap to unlock" on a fake lock screen are the way in too.
  const PRIMARY = /^(continue|enter|start|get started|let'?s go|explore|come in|unlock|(click|tap|press) (to )?(enter|continue|unlock)|skip intro)\b/i;
  const CLOSE = /^(close|dismiss|skip|×|✕|x)$/i;
  // Buttons and links, and anything a visitor can click (a pointer cursor): gates often draw their
  // button as a div. A label matches when any of its lines does ("LOADING 100%" then "CLICK TO ENTER").
  const INTERACTIVE = "button, a, [role=button], [onclick], [tabindex]";
  const clickables = [...found.el.querySelectorAll(`${INTERACTIVE}, div, span`)].filter((b) => shown(b) && (b.matches(INTERACTIVE) || getComputedStyle(b).cursor === "pointer"));
  const label = (b) => (b.innerText || b.getAttribute("aria-label") || b.getAttribute("title") || "").trim();
  const lines = (b) => label(b).split(/\n+/).map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
  // The smallest match: the button itself, not the section around it.
  const smallest = (re) => clickables.filter((b) => lines(b).some((l) => re.test(l))).sort((a, b) => label(a).length - label(b).length)[0];
  const go = smallest(PRIMARY) ?? smallest(CLOSE);
  found.el.setAttribute("data-pr-modal", "1");
  if (go) go.setAttribute("data-pr-modal-go", "1");
  return { kind: found.kind, area: Math.round(area(found.el.getBoundingClientRect()) * 100) / 100, button: go ? (lines(go).find((l) => PRIMARY.test(l) || CLOSE.test(l)) ?? lines(go)[0] ?? "").slice(0, 60) : null };
}

/**
 * Closes a dialog on top of a loaded Playwright page, if there is one: its
 * primary button, else Escape; then checks once more (and presses Escape
 * when a dialog is still there). Returns null when there was no dialog,
 * else { kind, button, how: ("button" | "escape")[], passed, left? }.
 * @param {import("playwright").Page} page
 */
export async function passModal(page, { waitMs = MODAL_WAIT_MS, guard = clickGuard(page) } = {}) {
  const args = [MODAL_MIN_DIALOG, MODAL_MIN_OVERLAY];
  const first = await page.evaluate(findModal, args).catch(() => null);
  if (!first) return null;
  const start = page.url();
  const how = [];
  let found = first;
  for (let i = 0; i < 2 && found; i++) {
    const box = found.button && i === 0 ? await page.locator("[data-pr-modal-go]").first().boundingBox().catch(() => null) : null;
    // The click (or Escape) and the wait for its effects, with nothing sent on the visitor's behalf (./click-guard.mjs).
    await guard.during(box ? found.button : "Escape", async () => {
      if (box) {
        await page.mouse.click(Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2)).catch(() => {});
        how.push("button");
      } else {
        await page.keyboard.press("Escape").catch(() => {});
        how.push("escape");
      }
      await page.waitForTimeout(waitMs);
    });
    // A button that left the site (a download page, a social profile) is undone.
    if (hostOf(page.url()) !== hostOf(start)) {
      await page.goto(start, { waitUntil: "load", timeout: 30000 }).catch(() => {});
      return { kind: first.kind, button: first.button, how, passed: false, left: true };
    }
    found = await page.evaluate(findModal, args).catch(() => null);
  }
  return { kind: first.kind, button: first.button, how, passed: !found };
}

// Mode pickers (owner, 2026-11-13 in recheck-543, and 2026-11-16 for the
// nightly capture): a first screen that offers a choice of how to see the
// site ("dark / light", "recruiter / developer", "terminal / GUI", "2D /
// 3D") before showing it. The capture picks the first sensible option: a
// plain, graphical one when offered ("GUI", "classic", "light"), never a
// terminal or a game when anything else is on offer, else the first. Only a
// short screen (at most MODE_MAX_WORDS) with 2 to MODE_MAX_OPTIONS short
// options, at least two of them mode words, counts; an ordinary page with a
// few links never does. It runs after the gate and the dialog (a gate can
// lead to a picker) and is recorded in the capture's meta (meta.mode).
export const MODE_MAX_WORDS = 60;
export const MODE_MAX_OPTIONS = 5;
export const MODE_WAIT_MS = 5000;
const MODE_WORD = /\b(dark|light|terminal|gui|cli|shell|command[- ]line|graphical|developer|designer|recruiter|engineer|hiring manager|visitor|simple|classic|normal|basic|minimal|interactive|professional|casual|fun|boring|3d|2d|lite|game|standard|regular|fancy|plain|text mode|os mode)\b/i;
const MODE_PREFER = /\b(gui|graphical|classic|normal|simple|basic|professional|recruiter|hiring manager|light|standard|regular|plain|boring|2d|lite)\b/i;
const MODE_AVOID = /\b(terminal|cli|shell|command[- ]line|game|3d|text mode)\b/i;

/**
 * Whether a first screen is a mode picker, from its visible text and its
 * visible short clickable options (in page order): { picker: false, words }
 * or { picker: true, pick, options, words } with the index of the option to
 * click.
 * @param {string} text
 * @param {string[]} options
 */
export function detectModePicker(text, options) {
  const words = wordsOf(text);
  const opts = (options ?? []).map((o) => String(o ?? "").replace(/\s+/g, " ").trim());
  if (words === 0 || words > MODE_MAX_WORDS) return { picker: false, words };
  if (opts.length < 2 || opts.length > MODE_MAX_OPTIONS) return { picker: false, words };
  const modal = opts.filter((o) => MODE_WORD.test(o)).length;
  if (modal < 2) return { picker: false, words };
  let pick = opts.findIndex((o) => MODE_PREFER.test(o) && !MODE_AVOID.test(o));
  if (pick < 0) pick = opts.findIndex((o) => !MODE_AVOID.test(o));
  if (pick < 0) pick = 0;
  return { picker: true, pick, options: opts, words };
}

/** In the browser: the visible short clickable options (1 to 4 words) in the first screen, in page order, marked data-pr-mode=<index>. */
function markModeOptions() {
  for (const el of document.querySelectorAll("[data-pr-mode]")) el.removeAttribute("data-pr-mode");
  const vh = window.innerHeight;
  const vw = window.innerWidth;
  const shown = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || r.bottom <= 0 || r.top >= vh || r.right <= 0 || r.left >= vw) return false;
    const s = getComputedStyle(el);
    return s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity) >= 0.05;
  };
  const els = [...document.querySelectorAll("button, a[href], [role=button], [role=radio], [onclick], label")].filter(shown);
  // Nested matches (a span inside a button) count once: keep the outermost.
  const top = els.filter((el) => !els.some((o) => o !== el && o.contains(el)));
  const out = [];
  for (const el of top) {
    const t = (el.innerText || el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
    const n = t ? t.split(" ").length : 0;
    if (n < 1 || n > 4) continue;
    el.setAttribute("data-pr-mode", String(out.length));
    out.push(t);
  }
  return out;
}

const unmarkModeOptions = () => {
  for (const el of document.querySelectorAll("[data-pr-mode]")) el.removeAttribute("data-pr-mode");
};

/**
 * Passes a mode picker on a loaded Playwright page, if there is one: clicks
 * the chosen option (a real click at its position, as the gate does) and
 * waits up to waitMs for the screen to change. A click that left the site is
 * undone. Returns null when the first screen isn't a picker, else
 * { passed, picked, options, left?, words: { before, after } }; passed is
 * false when the same picker is still on screen.
 * @param {import("playwright").Page} page
 */
export async function passModePicker(page, { waitMs = MODE_WAIT_MS, guard = clickGuard(page) } = {}) {
  const text = await page.evaluate(visibleText).catch(() => "");
  const options = await page.evaluate(markModeOptions).catch(() => []);
  const found = detectModePicker(text, options);
  if (!found.picker) {
    await page.evaluate(unmarkModeOptions).catch(() => {});
    return null;
  }
  const picked = options[found.pick];
  const start = page.url();
  const box = await page.locator(`[data-pr-mode="${found.pick}"]`).first().boundingBox().catch(() => null);
  if (!box) {
    await page.evaluate(unmarkModeOptions).catch(() => {});
    return { passed: false, picked, options, words: { before: found.words, after: found.words } };
  }
  let after = text;
  // The click and the wait for its effects, with nothing sent on the visitor's behalf (./click-guard.mjs).
  await guard.during(picked, async () => {
    await page.mouse.click(Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2)).catch(() => {});
    for (const until = Date.now() + waitMs; ; ) {
      await page.waitForTimeout(250);
      after = await page.evaluate(visibleText).catch(() => after);
      if (after !== text || Date.now() >= until) break;
    }
    await page.waitForLoadState("networkidle", { timeout: 3000 }).catch(() => {});
  });
  after = await page.evaluate(visibleText).catch(() => after);
  // A choice that left the site (a link to another host) is undone: the capture is of the portfolio.
  if (hostOf(page.url()) !== hostOf(start)) {
    await page.goto(start, { waitUntil: "load", timeout: 30000 }).catch(() => {});
    return { passed: false, picked, options, left: true, words: { before: found.words, after: found.words } };
  }
  const still = after === text && detectModePicker(after, await page.evaluate(markModeOptions).catch(() => [])).picker;
  await page.evaluate(unmarkModeOptions).catch(() => {});
  return { passed: !still, picked, options, words: { before: found.words, after: wordsOf(after) } };
}

/**
 * One line for the capture's meta and the review page: what was done to
 * reach the screenshots (owner, 2026-11-13: only the screen after the
 * default click is stored and graded; the click is recorded, not shown),
 * or null when nothing was. "(still blocked)" when a pass did not get
 * through: then the stored screenshot is the blocked screen.
 * @param {{ splash?: any, modal?: any, mode?: any }} passes
 */
export function actionNote({ splash = null, modal = null, mode = null } = {}) {
  const parts = [];
  const tail = (r) =>
    r?.left ? " (it left the site, so it was undone)" : r?.password ? " (it led to a password prompt, so it was undone)" : r?.passed === false ? " (still blocked)" : "";
  if (splash && !splash.error) {
    const what = splash.phrase ? `clicked "${splash.phrase}"` : "clicked the centre of a loader screen";
    parts.push(`${what}${splash.how?.includes("key") ? " and pressed Enter" : ""}${tail(splash)}`);
  }
  if (modal && !modal.error) parts.push(`${modal.how?.[0] === "button" && modal.button ? `clicked "${modal.button}"` : "pressed Escape on a dialog"}${tail(modal)}`);
  if (mode && !mode.error && mode.picked) parts.push(`picked "${mode.picked}"${tail(mode)}`);
  return parts.length ? parts.join(", then ") : null;
}
