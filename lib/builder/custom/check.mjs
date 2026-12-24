// What code can tell about a made page before a person sees it.
//   fail   must be fixed before the page can be used
//   look   may be fine; the model and the person judge it from the pictures
//
// What it cannot tell: an invented claim made of ordinary words ("led the
// team"), and whether the page is any good. A person reads and looks.

const fail = (what) => ({ level: "fail", what });
const look = (what) => ({ level: "look", what });
export const failures = (problems) => problems.filter((p) => p.level === "fail").length;

const MAX_PAGE_BYTES = 200_000;

// The box stops all of these too. Finding them here gets them fixed, instead
// of leaving a part of the page that silently does nothing.
const FORBIDDEN = [
  [/<(?:iframe|object|embed|form|base|portal)\b/i, "an iframe, object, embed, form or base element"],
  [/srcdoc|createElement\(\s*["'`]i?frame/i, "a frame made by script"],
  [/<input\b[^>]*type=["']?(?:password|email|tel|file)/i, "a field that asks for personal details"],
  [/autocomplete=["']?(?:cc-|current-password|new-password|one-time-code)/i, "a payment or password field"],
  [/<meta\b[^>]*http-equiv/i, "a meta http-equiv tag"],
  [/<link\b/i, "a link element (everything must be inside the page)"],
  [/<script\b[^>]*\bsrc\s*=/i, "a script from another file"],
  [/\bsrc(?:set)?\s*=\s*["']?\s*(?:https?:)?\/\//i, "a picture or file from another address"],
  [/url\(\s*["']?\s*(?:https?:)?\/\//i, "a style that loads another address"],
  [/@import\b/i, "a stylesheet import"],
  [/\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|RTCPeerConnection|importScripts)\s*\(/, "code that connects to another address"],
  [/\b(?:localStorage|sessionStorage|indexedDB)\b|document\.cookie/, "storage or cookies"],
  [/\bwindow\.open\s*\(|\b(?:top|parent)\.(?:location|postMessage|document)/, "code that reaches outside the page"],
  [/\beval\s*\(|new Function\s*\(/, "code built from text"],
];

const decode = (s) => s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'");

/** Checks that need only the source: `html` before its fonts go in. */
export function checkSource(html, brief) {
  const out = [];
  if (Buffer.byteLength(html) > MAX_PAGE_BYTES) out.push(fail(`the page is ${Math.round(Buffer.byteLength(html) / 1000)} KB; the limit is ${MAX_PAGE_BYTES / 1000} KB without fonts`));
  for (const [re, what] of FORBIDDEN) if (re.test(html)) out.push(fail(`the page has ${what}`));
  if (!/<html\b[^>]*\blang=/i.test(html)) out.push(fail("the html element has no lang"));
  if (!/<title>[^<]+<\/title>/i.test(html)) out.push(fail("there is no title"));
  if (!/<meta\b[^>]*name=["']viewport/i.test(html)) out.push(fail("there is no viewport meta"));
  const tokens = [...new Set(html.match(/\{\{\w+\}\}/g) ?? [])];
  if (tokens.length) out.push(fail(`contact tokens nobody can fill: ${tokens.join(", ")}`));
  const allowed = new Set(brief.links);
  const addresses = [...html.matchAll(/(?:https?:\/\/|mailto:)[^\s"'<>`\\)]+/gi)].map((m) => decode(m[0]).replace(/[.,;]$/, "")).filter((u) => !/^https?:\/\/www\.w3\.org\//.test(u));
  const unknown = [...new Set(addresses)].filter((u) => !allowed.has(u));
  if (unknown.length) out.push(fail(`addresses that are not in the facts: ${unknown.slice(0, 5).join(", ")}`));
  const moves = /requestAnimationFrame|setInterval|animation(?:-name)?\s*:|\.animate\(/.test(html);
  if (moves && !/prefers-reduced-motion/.test(html)) out.push(fail("the page moves and never checks prefers-reduced-motion"));
  return out;
}

const plain = (s) => s.toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/\s+/g, " ").trim();
const numbersIn = (s) => (s.match(/\d+(?:[.,]\d+)*/g) ?? []).map((n) => n.replace(/,/g, ""));

/** Is what the page says in the facts? `text` is all its words, `marked` the words under data-not-a-fact. */
export function checkWords({ text, marked = "", h1 = "" }, brief) {
  const out = [];
  const said = plain(text);
  const known = plain(brief.approvedText);
  const missing = brief.titles.filter((t) => !said.includes(plain(t)));
  if (missing.length) out.push(fail(`projects that are not on the page: ${missing.join(", ")}`));
  if (!plain(h1).includes(plain(brief.name))) out.push(fail("the person's name is not in an h1"));
  const facts = new Set(numbersIn(known));
  const strange = [...new Set(numbersIn(text))].filter((n) => !facts.has(n));
  const long = strange.filter((n) => n.length > 1);
  if (long.length) out.push(fail(`numbers that are not in the facts: ${long.slice(0, 10).join(", ")} (mark a decoration with data-not-a-fact)`));
  const decoration = [...new Set(numbersIn(marked))].filter((n) => !facts.has(n));
  if (decoration.length) out.push(look(`numbers marked as decoration: ${decoration.slice(0, 10).join(", ")}`));
  // A capital in the middle of a sentence is usually a name.
  const names = [...text.matchAll(/[a-z,] ((?:\p{Lu}[\p{L}'\u2019-]+)(?: \p{Lu}[\p{L}'\u2019-]+)*)/gu)].map((m) => m[1].replace(/['\u2019]s$/, ""));
  const newNames = [...new Set(names)].filter((n) => !known.includes(plain(n)));
  if (newNames.length) out.push(look(`names or titles that are not in the facts: ${newNames.slice(0, 12).join(", ")}`));
  return out;
}

const VIEWS = [
  { name: "desktop", label: "on a desktop, 1280 by 800", viewport: { width: 1280, height: 800 } },
  { name: "phone", label: "on a small phone, 360 by 740, with reduced motion on", viewport: { width: 360, height: 740 }, hasTouch: true, reducedMotion: "reduce" },
];
const LIMIT_MS = 30_000;

/** Fails instead of hanging when a page's script never gives the browser back. */
const within = (promise, ms, what) => {
  let timer;
  return Promise.race([promise, new Promise((_, no) => (timer = setTimeout(() => no(new Error(what)), ms)))]).finally(() => clearTimeout(timer));
};

/** Runs inside the made page. */
function measure() {
  const shown = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden";
  };
  const label = (el) => `<${el.localName}> "${(el.getAttribute("aria-label") || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 40)}"`;
  const CONTROL = "a[href],button,input,select,textarea,summary,label,[role=button],[role=link],[tabindex]";
  const all = [...document.body.querySelectorAll("*")].filter((el) => !["SCRIPT", "STYLE"].includes(el.tagName));
  const words = all.filter((el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) && shown(el));
  const rgba = (c) => /^rgba?\(/.test(c) && c.match(/[\d.]+/g).map(Number);
  const light = ([r, g, b]) => [r, g, b].map((v) => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
  const faint = [];
  for (const el of words) {
    if (el.closest("svg")) continue;
    const s = getComputedStyle(el);
    const ink = rgba(s.color);
    let paper = null;
    for (let p = el; p && !paper; p = p.parentElement) {
      const b = getComputedStyle(p);
      if (b.backgroundImage !== "none") break;
      const c = rgba(b.backgroundColor);
      if (c && (c[3] ?? 1) === 1) paper = c;
      else if (c && c[3] > 0) break;
    }
    if (!ink || !paper || (ink[3] ?? 1) < 1) continue;
    const [a, b] = [light(ink), light(paper)].sort((x, y) => y - x);
    const size = parseFloat(s.fontSize);
    const need = size >= 24 || (size >= 18.66 && +s.fontWeight >= 700) ? 3 : 4.5;
    if ((a + 0.05) / (b + 0.05) < need) faint.push(`${label(el)} ${((a + 0.05) / (b + 0.05)).toFixed(1)}:1`);
  }
  const root = document.scrollingElement;
  return {
    sideways: root.scrollWidth - root.clientWidth,
    small: words.filter((el) => !el.closest("svg") && parseFloat(getComputedStyle(el).fontSize) < 12).map(label).slice(0, 5),
    tiny: all.filter((el) => el.matches("button,[role=button],input,select") && shown(el) && Math.min(el.getBoundingClientRect().width, el.getBoundingClientRect().height) < 24).map(label).slice(0, 5),
    mouseOnly: all.filter((el) => shown(el) && getComputedStyle(el).cursor === "pointer" && !el.closest(CONTROL) && getComputedStyle(el.parentElement).cursor !== "pointer").map(label).slice(0, 5),
    endless: document.getAnimations().filter((a) => a.playState === "running" && a.effect?.getTiming().iterations === Infinity).length,
    faint: faint.slice(0, 6),
    empty: !words.length,
  };
}

/** Runs inside the made page: its words, hidden ones included. */
function readWords() {
  const copy = document.documentElement.cloneNode(true);
  copy.querySelectorAll("script,style,noscript").forEach((el) => el.remove());
  const say = (el) => {
    // Collapse first: a line break then means "another element".
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) walk.currentNode.data = walk.currentNode.data.replace(/\s+/g, " ");
    el.querySelectorAll("*").forEach((x) => x.append("\n"));
    return el.textContent;
  };
  const h1 = [...copy.querySelectorAll("h1")].map((x) => x.textContent).join(" ");
  const marked = [...copy.querySelectorAll("[data-not-a-fact]")].map((x) => (x.remove(), x.textContent)).join(" ");
  const alt = [...copy.querySelectorAll("[aria-label],[alt],[title]")].map((x) => ["aria-label", "alt", "title"].map((a) => x.getAttribute(a) ?? "").join("\n")).join("\n");
  return { text: `${say(copy)}\n${alt}`, marked, h1 };
}

/**
 * Opens the page in its box, on a desktop and a phone, and uses it a little.
 * `address` is the shell's. Returns { problems, shots: [{ name, label, data }] },
 * each picture a base64 JPEG taken before anything was pressed.
 */
export async function checkInBrowser(browser, address, brief) {
  const problems = [];
  const shots = [];
  const said = { text: "", marked: "", h1: "" };
  for (const view of VIEWS) {
    const context = await browser.newContext({ viewport: view.viewport, hasTouch: view.hasTouch ?? false, reducedMotion: view.reducedMotion ?? "no-preference" });
    const errors = new Set();
    try {
      await within(
        (async () => {
          const page = await context.newPage();
          page.on("pageerror", (e) => errors.add(`a script error: ${String(e.message).split("\n")[0].slice(0, 200)}`));
          page.on("console", (m) => m.type() === "error" && /Content Security Policy|sandboxed/i.test(m.text()) && errors.add(`the box stopped something: ${m.text().slice(0, 200)}`));
          await page.goto(address, { waitUntil: "load" });
          const frame = page.frames().find((f) => f.url().endsWith("/page"));
          if (!frame) throw new Error("the page did not open");
          await frame.evaluate(() => document.fonts.ready.then(() => {}));
          await page.waitForTimeout(700);
          shots.push({ name: view.name, label: view.label, data: (await page.screenshot({ type: "jpeg", quality: 80 })).toString("base64") });
          const m = await frame.evaluate(measure);
          if (m.empty) problems.push(fail(`${view.name}: no words can be seen`));
          if (m.sideways > 1) problems.push(fail(`${view.name}: the page scrolls sideways by ${m.sideways}px`));
          if (m.small.length) problems.push(fail(`${view.name}: text under 12px: ${m.small.join(", ")}`));
          if (m.tiny.length) problems.push(fail(`${view.name}: controls under 24px: ${m.tiny.join(", ")}`));
          if (m.mouseOnly.length) problems.push(fail(`${view.name}: reacts to a mouse but not a keyboard: ${m.mouseOnly.join(", ")}`));
          if (view.reducedMotion && m.endless) problems.push(fail(`${m.endless} animations keep running with reduced motion on`));
          if (m.faint.length) problems.push(look(`${view.name}: low contrast: ${m.faint.join(", ")}`));
          const keep = async () => {
            const w = await frame.evaluate(readWords);
            said.text += `\n${w.text}`;
            said.marked += ` ${w.marked}`;
            said.h1 += ` ${w.h1}`;
          };
          await keep();
          // Press what can be pressed: words and mistakes hide behind buttons.
          const buttons = frame.locator("button:visible,[role=button]:visible");
          for (let i = 0, n = Math.min(await buttons.count(), 12); i < n; i++) {
            await buttons.nth(i).click({ timeout: 700 }).catch(() => {});
            await keep();
          }
        })(),
        LIMIT_MS,
        `the page did not answer within ${LIMIT_MS / 1000} seconds`,
      );
    } catch (e) {
      problems.push(fail(`${view.name}: ${String(e.message).split("\n")[0].slice(0, 200)}`));
    } finally {
      errors.forEach((what) => problems.push(fail(`${view.name}: ${what}`)));
      await within(context.close(), 5_000, "stuck").catch(() => {});
    }
  }
  if (said.text) problems.push(...checkWords(said, brief));
  return { problems, shots };
}

