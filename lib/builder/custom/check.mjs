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
const FORBIDDEN_MARKUP = [
  [/<(?:iframe|object|embed|form|base|portal)\b/i, "an iframe, object, embed, form or base element"],
  [/<input\b[^>]*type=["']?(?:password|email|tel|file)/i, "a field that asks for personal details"],
  [/autocomplete=["']?(?:cc-|current-password|new-password|one-time-code)/i, "a payment or password field"],
  [/<meta\b[^>]*http-equiv/i, "a meta http-equiv tag"],
  [/<link\b/i, "a link element (everything must be inside the page)"],
  [/<script\b[^>]*\bsrc\s*=/i, "a script from another file"],
  [/\bsrc(?:set)?\s*=\s*["']?\s*(?:https?:)?\/\//i, "a picture or file from another address"],
  [/url\(\s*["']?\s*(?:https?:)?\/\//i, "a style that loads another address"],
  [/@import\b/i, "a stylesheet import"],
];
// Looked for in scripts only: a sentence may hold the word fetch.
const FORBIDDEN_CODE = [
  [/srcdoc|createElement\(\s*["'`]i?frame/i, "a frame made by script"],
  [/\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|RTCPeerConnection|importScripts)\s*\(/, "code that connects to another address"],
  [/\b(?:localStorage|sessionStorage|indexedDB)\b|document\.cookie/, "storage or cookies"],
  [/\bwindow\.open\s*\(|\b(?:top|parent)\.(?:location|postMessage|document)/, "code that reaches outside the page"],
  [/\beval\s*\(|new Function\s*\(/, "code built from text"],
];

// Products a page may feel like. Their names are found by code, because a page
// that carries one can be taken for the real thing. A name in the facts ("built
// a Discord bot") is fine.
const PRODUCTS = ["Discord", "ChatGPT", "OpenAI", "Anthropic", "Netflix", "Spotify", "YouTube", "TikTok", "Instagram", "Facebook", "WhatsApp", "GitHub", "LinkedIn", "macOS", "Xbox", "PlayStation", "Nintendo", "Epic Games", "Airbnb", "PayPal", "Google", "Microsoft"].map((name) => ({ name, found: new RegExp(`\\b${name}\\b`, "i") }));
// Everyday words too, so only with a capital: "full steam ahead" is fine.
const PRODUCT_WORDS = ["Steam", "Claude", "Gemini", "Copilot", "Twitch", "Slack", "Notion", "Windows", "Amazon", "Uber", "Apple"].map((name) => ({ name, found: new RegExp(`\\b(?:${name}|${name.toUpperCase()})\\b`) }));
const ASKS = /\b(?:log|sign)[ -]?(?:in|up|on)\b|\bpasswords?\b|\bcheck ?out\b|\bpay now\b|\bcredit card\b|\binstall(?: now)?$/i;
const PERSONAL = /pass ?(?:word|code|phrase|key)|e-?mail|\bphone\b|card number|\bcv[cv]\b|(?:security|verification|one-time) code|social security|\bssn\b|\bpin\b|user ?name|account number/i;

const decode = (s) => s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'");

/** Checks that need only the source. Fonts already inside it are not counted. */
export function checkSource(html, brief) {
  const out = [];
  const bytes = Buffer.byteLength(html.replace(/data:font\/woff2;base64,[^)]*/g, ""));
  if (bytes > MAX_PAGE_BYTES) out.push(fail(`the page is ${Math.round(bytes / 1000)} KB; the limit is ${MAX_PAGE_BYTES / 1000} KB without fonts`));
  const code = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script|\son\w+\s*=\s*("[^"]*"|'[^']*')/gi)].map((m) => m[1] ?? decode(m[2])).join("\n");
  for (const [re, what] of FORBIDDEN_MARKUP) if (re.test(html)) out.push(fail(`the page has ${what}`));
  for (const [re, what] of FORBIDDEN_CODE) if (re.test(code)) out.push(fail(`the page has ${what}`));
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
// A time of day and a step such as "02" claim nothing.
const LABELS = /\b(?:[01]?\d|2[0-3]):[0-5]\d\b|(?<![\d.,])0\d(?![\d.,])/g;
const numbersIn = (s) => (s.replace(LABELS, " ").match(/\d+(?:[.,]\d+)*/g) ?? []).map((n) => n.replace(/,/g, ""));

/**
 * Is what the page says in the facts? `text` is all its words, `marked` the
 * words under data-not-a-fact, `fields` what each text field asks for.
 */
export function checkWords({ text, marked = "", h1 = "", controls = [], fields = [] }, brief) {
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
  const everything = `${text} ${marked}`;
  const worked = brief.factText ?? brief.approvedText;
  const products = [...PRODUCTS, ...PRODUCT_WORDS].filter((p) => p.found.test(everything) && !new RegExp(`\\b${p.name}`, "i").test(worked)).map((p) => p.name);
  if (products.length) out.push(fail(`names of real products that are not in the facts: ${products.join(", ")}`));
  const asks = [...new Set(controls.filter((c) => ASKS.test(c.trim())))];
  if (asks.length) out.push(fail(`a button or link that looks like signing in, paying or installing: ${asks.slice(0, 5).join(", ")}`));
  const personal = [...new Set(fields.filter((f) => PERSONAL.test(f)))];
  if (personal.length) out.push(fail(`a field that asks for personal details: ${personal.slice(0, 3).join(", ")}`));
  // A capital in the middle of a sentence is usually a name. Sample content may
  // hold made-up ones, so a person decides, but none goes by unseen.
  const names = [...everything.matchAll(/[a-z,] ((?:\p{Lu}[\p{L}'\u2019-]+)(?: \p{Lu}[\p{L}'\u2019-]+)*)/gu)].map((m) => m[1].replace(/['\u2019]s$/, ""));
  const newNames = [...new Set(names)].filter((n) => !known.includes(plain(n)));
  if (newNames.length) out.push(look(`names or titles that are not in the facts: ${newNames.slice(0, 12).join(", ")}`));
  return out;
}

const VIEWS = [
  { name: "desktop", label: "on a desktop, 1280 by 800", viewport: { width: 1280, height: 800 } },
  { name: "phone", label: "on a small phone, 360 by 740, with reduced motion on", viewport: { width: 360, height: 740 }, hasTouch: true, reducedMotion: "reduce" },
];
const LIMIT_MS = 60_000;
// Enough for every page made so far. A longer one gets wider gaps between pictures.
const MAX_SHOTS = 12;
const MAX_PRESSES = 20;
const MAX_OPENED = 5;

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
  // A page built like an app hides its overflow, so it never scrolls sideways:
  // it cuts. Words may only pass the edge inside something a finger can move.
  const slides = (el) => {
    for (let p = el; p; p = p.parentElement) if (/auto|scroll/.test(getComputedStyle(p).overflowX) && p.scrollWidth > p.clientWidth + 1) return true;
    return false;
  };
  const passesEdge = (el) =>
    [...el.childNodes].filter((n) => n.nodeType === 3 && n.data.trim()).some((n) => {
      const range = document.createRange();
      range.selectNodeContents(n);
      return [...range.getClientRects()].some((r) => (r.left < innerWidth && r.right > innerWidth + 2) || (r.left < -2 && r.right > 0));
    });
  return {
    sideways: root.scrollWidth - root.clientWidth,
    cut: words.filter((el) => !el.closest("svg,[aria-hidden=true]") && getComputedStyle(el).textOverflow !== "ellipsis" && passesEdge(el) && !slides(el)).map(label).slice(0, 5),
    small: words.filter((el) => !el.closest("svg") && parseFloat(getComputedStyle(el).fontSize) < 12).map(label).slice(0, 5),
    tiny: all.filter((el) => el.matches("button,[role=button],input,select") && shown(el) && Math.min(el.getBoundingClientRect().width, el.getBoundingClientRect().height) < 24).map(label).slice(0, 5),
    mouseOnly: all.filter((el) => shown(el) && getComputedStyle(el).cursor === "pointer" && !el.closest(CONTROL) && getComputedStyle(el.parentElement).cursor !== "pointer").map(label).slice(0, 5),
    endless: document.getAnimations().filter((a) => a.playState === "running" && a.effect?.getTiming().iterations === Infinity).length,
    faint: faint.slice(0, 6),
    empty: !words.length,
  };
}

/**
 * Runs inside the made page: scrolls whatever scrolls it to `to` (a share, 0
 * to 1) and returns how many screens long it is. Some pages keep the window
 * still and scroll one big element.
 */
function scrollPage(to) {
  const root = document.scrollingElement;
  const room = (el) => el.scrollHeight - el.clientHeight;
  let main = root;
  if (room(root) < 8) {
    for (const el of document.body.querySelectorAll("*")) {
      if (/auto|scroll/.test(getComputedStyle(el).overflowY) && el.clientHeight > innerHeight * 0.6 && el.clientWidth > innerWidth * 0.6 && room(el) > room(main)) main = el;
    }
  }
  main.scrollTo({ top: room(main) * to, behavior: "instant" });
  return main.scrollHeight / main.clientHeight;
}

/** Runs inside the made page: words cut in two by a line end, and words with something drawn over them. */
async function readability() {
  const quote = (s) => `"${s.replace(/\s+/g, " ").trim().slice(0, 40)}"`;
  const texts = [];
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    const node = walk.currentNode;
    const el = node.parentElement;
    const size = el.getBoundingClientRect();
    // Words kept for screen readers sit in a box of a pixel or so.
    if (node.data.trim() && size.width > 4 && size.height > 4 && !el.closest("script,style,noscript,svg,[aria-hidden=true]") && el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) texts.push({ node, el });
  }
  const rects = (node, from, to) => {
    const range = document.createRange();
    range.setStart(node, from);
    range.setEnd(node, to);
    return [...range.getClientRects()].filter((r) => r.width > 1 && r.height > 1);
  };

  const broken = new Set();
  const brokenAddress = new Set();
  for (const { node, el } of texts) {
    const s = getComputedStyle(el);
    if (s.hyphens === "auto" || s.writingMode !== "horizontal-tb") continue;
    for (const m of node.data.matchAll(/[^\s@]+@[^\s@]+|[\p{L}\p{M}'\u2019]{4,}/gu)) {
      // From the second letter: a drop cap sits on a line of its own.
      const lines = rects(node, m.index + 1, m.index + m[0].length);
      if (lines.some((r) => r.top > lines[0].top + lines[0].height / 2)) (m[0].includes("@") ? brokenAddress : broken).add(quote(m[0]));
    }
  }

  // Decorations usually let a click through, which would also hide them from elementsFromPoint.
  const reach = document.createElement("style");
  reach.textContent = "*{pointer-events:auto!important}";
  document.head.append(reach);
  const seeThrough = (c) => c === "none" || c === "transparent" || /^rgba\(.*, 0(?:\.[0-4]\d*)?\)$/.test(c);
  const paints = (el, x, y) => {
    for (let p = el; p; p = p.parentElement) if (+getComputedStyle(p).opacity < 0.5) return false;
    const s = getComputedStyle(el);
    if (el.namespaceURI.endsWith("/svg")) return el.localName !== "svg" && !((seeThrough(s.fill) || s.fillOpacity < 0.5) && (seeThrough(s.stroke) || s.strokeOpacity < 0.5));
    // A canvas or a gradient may be clear just here, so neither counts.
    if (el.localName === "img" || !seeThrough(s.backgroundColor)) return true;
    return [...el.childNodes].some((n) => n.nodeType === 3 && n.data.trim() && rects(n, 0, n.length).some((r) => x > r.left && x < r.right && y > r.top + r.height * 0.25 && y < r.bottom - r.height * 0.25));
  };
  const covered = new Set();
  // Shorter than three letters is mostly lettering set a letter at a time, which may overlap on purpose.
  for (const { node, el } of texts.filter((t) => t.node.data.trim().length > 2).slice(0, 250)) {
    el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    await new Promise((ok) => setTimeout(ok, 0));
    const spots = rects(node, 0, node.length).flatMap((r) => [0.04, 0.2, 0.35, 0.5, 0.65, 0.8, 0.96].map((k) => [r.left + r.width * k, r.top + r.height / 2]));
    const over = spots.map(([x, y]) => {
      const stack = document.elementsFromPoint(x, y);
      const own = stack.findIndex((o) => o === el);
      return own > 0 ? stack.slice(0, own).find((o) => !el.contains(o) && paints(o, x, y)) : null;
    }).find(Boolean);
    if (over) covered.add(`${quote(node.data)} under <${over.localName}>`);
  }
  reach.remove();
  return { broken: [...broken].slice(0, 6), brokenAddress: [...brokenAddress].slice(0, 3), covered: [...covered].slice(0, 6) };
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
  const controls = [...copy.querySelectorAll("button,a,[role=button]")].map((x) => (x.textContent.trim() || x.getAttribute("aria-label") || "").replace(/\s+/g, " "));
  const marked = [...copy.querySelectorAll("[data-not-a-fact]")].map((x) => (x.remove(), say(x))).join(" ");
  const alt = [...copy.querySelectorAll("[aria-label],[alt],[title]")].map((x) => ["aria-label", "alt", "title"].map((a) => x.getAttribute(a) ?? "").join("\n")).join("\n");
  // Words the styles write (::before and ::after) are in no element.
  const styled = { fact: "", marked: "" };
  for (const el of document.body.querySelectorAll("*")) {
    for (const part of ["::before", "::after"]) {
      const words = [...getComputedStyle(el, part).content.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]).join("");
      if (words.trim()) styled[el.closest("[data-not-a-fact]") ? "marked" : "fact"] += `\n${words}`;
    }
  }
  const typed = "input:not([type=range],[type=checkbox],[type=radio],[type=color],[type=button],[type=hidden]),textarea,[contenteditable]";
  const fields = [...document.querySelectorAll(typed)].map((x) =>
    [...[...(x.labels ?? []), x.previousElementSibling].map((l) => l?.textContent.trim().slice(0, 60)), ...["placeholder", "aria-label", "title", "name"].map((a) => x.getAttribute(a))].filter(Boolean).join(", "),
  );
  return { text: `${say(copy)}\n${alt}${styled.fact}`, marked: marked + styled.marked, h1, controls, fields };
}

/**
 * Opens the page in its box, on a desktop and a phone, and uses it a little.
 * `address` is the shell's. Returns { problems, shots: [{ name, label, data }] },
 * each picture a base64 JPEG: the page from top to bottom before anything is
 * pressed, a screen at a time, then what its buttons open. The first of each
 * view is named after it.
 */
export async function checkInBrowser(browser, address, brief) {
  const problems = [];
  const shots = [];
  const said = { text: "", marked: "", h1: "", controls: [], fields: [] };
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
          // On a busy computer the frame often starts without a size, and box.mjs restarts it.
          await frame.waitForFunction(() => innerWidth && document.readyState === "complete" && document.body?.childElementCount, null, { timeout: 15_000 });
          await frame.evaluate(() => document.fonts.ready.then(() => {}));
          await page.waitForTimeout(700);
          // Nine tenths of a screen each, so what one picture cuts the next shows whole.
          const count = Math.min(MAX_SHOTS, 1 + Math.ceil(((await frame.evaluate(scrollPage, 0)) - 1.01) / 0.9));
          for (let i = 0; i < count; i++) {
            if (i) {
              await frame.evaluate(scrollPage, i / (count - 1));
              await page.waitForTimeout(250);
            }
            const data = (await page.screenshot({ type: "jpeg", quality: 80 })).toString("base64");
            shots.push({ name: i ? `${view.name}-${i + 1}` : view.name, label: `${view.label}, screen ${i + 1} of ${count} from top to bottom`, data });
          }
          await frame.evaluate(scrollPage, 0);
          const m = await frame.evaluate(measure);
          if (m.empty) problems.push(fail(`${view.name}: no words can be seen`));
          if (m.sideways > 1) problems.push(fail(`${view.name}: the page scrolls sideways by ${m.sideways}px`));
          if (m.cut.length) problems.push(fail(`${view.name}: words cut off by the edge of the screen: ${m.cut.join(", ")}`));
          if (m.small.length) problems.push(fail(`${view.name}: text under 12px: ${m.small.join(", ")}`));
          if (m.tiny.length) problems.push(fail(`${view.name}: controls under 24px: ${m.tiny.join(", ")}`));
          if (m.mouseOnly.length) problems.push(fail(`${view.name}: reacts to a mouse but not a keyboard: ${m.mouseOnly.join(", ")}`));
          if (view.reducedMotion && m.endless) problems.push(fail(`${m.endless} animations keep running with reduced motion on`));
          if (m.faint.length) problems.push(look(`${view.name}: low contrast: ${m.faint.join(", ")}`));
          const r = await frame.evaluate(readability);
          if (r.broken.length) problems.push(fail(`${view.name}: words cut in two by the end of a line: ${r.broken.join(", ")}`));
          if (r.brokenAddress.length) problems.push(look(`${view.name}: an address cut in two by the end of a line: ${r.brokenAddress.join(", ")}`));
          if (r.covered.length) problems.push(look(`${view.name}: words that something may be drawn over: ${r.covered.join(", ")}`));
          await frame.evaluate(scrollPage, 0);
          const keep = async () => {
            const w = await frame.evaluate(readWords);
            said.text += `\n${w.text}`;
            said.marked += ` ${w.marked}`;
            said.h1 += ` ${w.h1}`;
            said.controls.push(...w.controls);
            said.fields.push(...w.fields);
          };
          await keep();
          // Press what can be pressed: words and mistakes hide behind buttons.
          // A page built like an app keeps most of itself there, so a press
          // that opens something new is photographed too.
          const lines = () => frame.evaluate(() => document.body.innerText.split("\n").map((l) => l.trim()).filter(Boolean));
          const seen = new Set(await lines());
          let opened = 0;
          const buttons = frame.locator('button:visible,[role=button]:visible,a[href^="#"]:visible');
          for (let i = 0, n = Math.min(await buttons.count(), MAX_PRESSES); i < n; i++) {
            const name = await buttons.nth(i).innerText({ timeout: 300 }).catch(() => "");
            await buttons.nth(i).click({ timeout: 700 }).catch(() => {});
            await keep();
            if (opened >= MAX_OPENED) continue;
            const now = await lines();
            const fresh = now.filter((l) => !seen.has(l));
            now.forEach((l) => seen.add(l));
            if (fresh.length < 6 || fresh.length < now.length * 0.25) continue;
            await page.waitForTimeout(400);
            opened++;
            const data = (await page.screenshot({ type: "jpeg", quality: 80 })).toString("base64");
            shots.push({ name: `${view.name}-opened-${opened}`, label: `${view.label}, after pressing "${name.replace(/\s+/g, " ").trim().slice(0, 40)}"`, data });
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

