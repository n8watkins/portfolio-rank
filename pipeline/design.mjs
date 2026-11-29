// The design reading (facts.design): the page's main colours, its text
// contrast, whether it is light or dark and whether it offers the other, and
// its animation. The redesigned profile shows it (lib/profile-next/report.mjs
// designCard); nothing grades or ranks by it.
//
// Everything is read on the capture's own desktop visit (pipeline/capture.mjs
// captureOnce), never on a visit of its own, and nothing is pressed: a light or
// dark switch is found, never clicked.
//
//   colours        the settled first screen's screenshot (the one the capture's
//                  motion check already takes), its pixels grouped into colours
//                  with their share of the screen (paletteFromPixels; the
//                  screenshot is decoded in pipeline/design-palette.mjs)
//   pageBg         the colour behind the first screen (readPageBg), read in the
//                  light scheme the capture loads the page in
//   followsSystem  the same colour read again while the capture's dark mode
//                  check emulates a dark device: light in one and dark in the
//                  other means the page follows the device's setting
//   toggle         the label of a control that switches the theme, if any
//   contrast       every text block on the page against its background, by
//                  WCAG 2.x (4.5 to 1, or 3 to 1 for large text), after the
//                  scroll-through; a block on a picture or a gradient is counted
//                  as not checked, never guessed (contrastOf)
//   motion         CSS animation names, transitions, drawn canvases, playing
//                  videos, rules for visitors who ask for less motion, how much
//                  of the first screen keeps changing (the motion check's two
//                  frames, three seconds apart), and the parts that appear as
//                  the capture's scroll-through reaches them (startRevealWatch)
//
// Every failure is a reading stored as not measured with its reason; nothing
// here throws into the capture, and each step in the page is bounded.
//
// No module here needs Node: the profile's report (lib/profile-next/report.mjs)
// imports the rules below into the site's Worker. The screenshot is decoded in
// pipeline/design-palette.mjs.

/** The version of the reading (facts.design.v); scripts/remeasure-shard.mjs fills it in where it is missing. */
export const DESIGN_VERSION = 1;
/** The longest one reading in the page may take. */
export const READ_LIMIT_MS = 4000;
/** WCAG 2.x minimum contrast for normal text and for large text (1.4.3). */
export const NEED_NORMAL = 4.5;
export const NEED_LARGE = 3;
/** Large text by WCAG: 18 pt (24 px), or 14 pt (about 18.66 px) bold. */
export const LARGE_PX = 24;
export const LARGE_BOLD_PX = 18.66;
/** Text under this ratio to what reads as its background is not seen as drawn: not checked (contrastOf `unseen`). */
export const UNSEEN_RATIO = 1.1;
/** The most text blocks the contrast reading looks at. */
export const BLOCKS_MAX = 1500;
/** The most main colours kept. */
export const COLOURS_MAX = 7;
/** A colour under this share of the screen (%) is not a main colour. */
export const COLOUR_MIN_SHARE = 0.2;
/** Parts that appear as the scroll reaches them: at least this many make "parts appear as you scroll". */
export const REVEALED_MIN = 3;
/** At least this share of the first screen (%) changing between two frames three seconds apart is "keeps moving". */
export const ONGOING_MIN_PCT = 1;

/** `promise`, or a rejection once `ms` have passed. */
const within = (promise, ms, what) => {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`${what} took over ${ms} ms`)), ms)))]).finally(() => clearTimeout(timer));
};

// ---------------------------------------------------------------- in the page

/**
 * Runs in the page (page.evaluate): the colour behind the first screen. Points
 * across the window are each traced from the element on top down through its
 * ancestors to the first opaque background colour (semi-transparent ones laid
 * over it); a point that meets a picture or a gradient first counts for
 * nothing. The most common colour, as "#rrggbb", or null.
 */
export function readPageBg() {
  const W = window.innerWidth;
  const H = window.innerHeight;
  // Any CSS colour as [r, g, b, a] in sRGB: rgb() read directly, any other (oklch(), lab(), color(), as
  // Tailwind 4 writes them) painted on a 1 x 1 canvas of our own, never on the page. Null when not a colour.
  const cache = new Map();
  let ctx = null;
  const rgba = (s) => {
    const str = String(s ?? "").trim();
    if (!str || str === "transparent") return [0, 0, 0, 0];
    const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(str);
    if (m) return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] == null ? 1 : m[4].endsWith("%") ? parseFloat(m[4]) / 100 : parseFloat(m[4])];
    if (cache.has(str)) return cache.get(str);
    let out = null;
    try {
      ctx ??= new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true });
      ctx.fillStyle = "#010203";
      ctx.fillStyle = str;
      if (ctx.fillStyle !== "#010203") {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillRect(0, 0, 1, 1);
        const d = ctx.getImageData(0, 0, 1, 1).data;
        out = [d[0], d[1], d[2], Math.round((d[3] / 255) * 1000) / 1000];
      }
    } catch {
      out = null;
    }
    cache.set(str, out);
    return out;
  };
  const over = (top, under) => {
    const a = top[3];
    return [0, 1, 2].map((i) => top[i] * a + under[i] * (1 - a)).concat(1);
  };
  // The canvas behind everything: the root's background, or the body's when the root has none (CSS propagates it).
  const root = document.documentElement;
  const rootBg = rgba(getComputedStyle(root).backgroundColor);
  const rootSet = Boolean(rootBg && rootBg[3] > 0);
  const canvasEl = rootSet ? root : document.body;
  const counts = new Map();
  for (let gy = 1; gy <= 5; gy++) {
    for (let gx = 1; gx <= 5; gx++) {
      const x = (W * gx) / 6;
      const y = (H * gy) / 6;
      const layers = [];
      let picture = false;
      let reached = false;
      for (let el = document.elementFromPoint(x, y); el; el = el.parentElement) {
        if (el === root || (el === document.body && !rootSet)) break;
        const st = getComputedStyle(el);
        if (/^(IMG|VIDEO|CANVAS|IFRAME|PICTURE)$/.test(el.tagName) || (st.backgroundImage && st.backgroundImage !== "none")) {
          picture = true;
          break;
        }
        const c = rgba(st.backgroundColor);
        if (c && c[3] > 0) {
          layers.push(c);
          if (c[3] >= 0.999) {
            reached = true;
            break;
          }
        }
      }
      if (!reached && !picture && canvasEl) {
        const st = getComputedStyle(canvasEl);
        if (st.backgroundImage && st.backgroundImage !== "none") picture = true;
        const c = rgba(st.backgroundColor);
        if (c && c[3] > 0) layers.push(c);
      }
      if (picture) continue;
      let col = [255, 255, 255, 1];
      for (const l of layers.reverse()) col = over(l, col);
      const hex = `#${col
        .slice(0, 3)
        .map((v) => Math.round(v).toString(16).padStart(2, "0"))
        .join("")}`;
      counts.set(hex, (counts.get(hex) ?? 0) + 1);
    }
  }
  let best = null;
  for (const [hex, n] of counts) if (!best || n > best[1]) best = [hex, n];
  return best ? best[0] : null;
}

/**
 * Runs in the page (page.evaluateHandle), before the capture's scroll-through:
 * the parts below the first screen that are hidden (transparent or invisible,
 * but laid out) and hold something to see, and a light timer that notes each
 * one that shows while the scroll-through passes it. Returns an object kept in
 * the page: { hidden, revealed: Set, stop() }. It reads styles only; it
 * changes nothing on the page, and it stops itself after 90 seconds.
 */
export function startRevealWatch() {
  const H = window.innerHeight;
  const hidden = [];
  const inSet = new Set();
  const all = document.body ? document.body.getElementsByTagName("*") : [];
  const n = Math.min(all.length, 6000);
  const isHidden = (st) => Number(st.opacity) < 0.05 || st.visibility === "hidden";
  for (let i = 0; i < n && hidden.length < 400; i++) {
    const el = all[i];
    if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|svg|path)$/i.test(el.tagName)) continue;
    const st = getComputedStyle(el);
    if (st.display === "none" || !isHidden(st)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8 || r.top + window.scrollY < H) continue;
    if (!(el.textContent || "").trim() && !el.querySelector("img, svg, video, canvas, picture")) continue;
    // Only the outermost hidden part counts.
    let a = el.parentElement;
    let nested = false;
    for (let k = 0; a && k < 40; k++, a = a.parentElement) {
      if (inSet.has(a)) {
        nested = true;
        break;
      }
    }
    if (nested) continue;
    inSet.add(el);
    hidden.push(el);
  }
  // Everything faded (a word lit as the scroll reaches it, an item dimmed until it is the current one) and
  // every hidden part: the clearest each is seen while the scroll-through passes, which the contrast reads.
  const faded = [...hidden];
  for (let i = 0; i < n && faded.length < 1200; i++) {
    const el = all[i];
    if (inSet.has(el) || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|svg|path)$/i.test(el.tagName)) continue;
    const op = Number(getComputedStyle(el).opacity);
    if (op >= 0.05 && op < 0.95) faded.push(el);
  }
  const clearest = new Map();
  const revealed = new Set();
  const tick = () => {
    for (const el of faded) {
      const st = getComputedStyle(el);
      if (st.display === "none" || st.visibility === "hidden") continue;
      const op = Number(st.opacity);
      if (op > (clearest.get(el) ?? 0)) clearest.set(el, op);
      if (op >= 0.5 && inSet.has(el)) revealed.add(el);
    }
  };
  const timer = faded.length ? setInterval(tick, 200) : null;
  const stopAt = setTimeout(() => timer && clearInterval(timer), 90000);
  return {
    hidden: hidden.length,
    revealed,
    clearest,
    stop() {
      tick();
      if (timer) clearInterval(timer);
      clearTimeout(stopAt);
      return { hidden: hidden.length, revealed: revealed.size };
    },
  };
}

/**
 * Runs in the page (page.evaluate), after the scroll-through, with the reveal
 * watch (or null): the text blocks with their colours and backgrounds, the
 * theme switch, the animation and the rules for less motion. Nothing on the
 * page is changed or pressed. Colours are returned as [r, g, b, a].
 *
 * A block is an element holding text of its own. Its background is traced
 * from it up through its ancestors to the first opaque background colour; a
 * picture or a gradient met on the way, or a picture, video or canvas laid
 * over that background under the text, makes it a block on a picture
 * ("image"), which is not checked, as is one under a ::before or ::after that
 * paints over most of an element. Opacity on the way fades the text, each at
 * the clearest the watch saw it during the scroll-through (words lit as the
 * scroll reaches them, a part that hides again when scrolled away); a block
 * that is hidden and was never seen is skipped.
 */
export function readDesignPage({ watch = null, blocksMax = 1500 } = {}) {
  // Any CSS colour as [r, g, b, a] in sRGB (as readPageBg: a canvas of our own for oklch() and the like).
  const cache = new Map();
  let ctx = null;
  const rgba = (s) => {
    const str = String(s ?? "").trim();
    if (!str || str === "transparent") return [0, 0, 0, 0];
    const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(str);
    if (m) return [Number(m[1]), Number(m[2]), Number(m[3]), Math.round((m[4] == null ? 1 : m[4].endsWith("%") ? parseFloat(m[4]) / 100 : parseFloat(m[4])) * 1000) / 1000];
    if (cache.has(str)) return cache.get(str);
    let out = null;
    try {
      ctx ??= new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true });
      ctx.fillStyle = "#010203";
      ctx.fillStyle = str;
      if (ctx.fillStyle !== "#010203") {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillRect(0, 0, 1, 1);
        const d = ctx.getImageData(0, 0, 1, 1).data;
        out = [d[0], d[1], d[2], Math.round((d[3] / 255) * 1000) / 1000];
      }
    } catch {
      out = null;
    }
    cache.set(str, out);
    return out;
  };
  // A ::before or ::after that paints a background over most of an element (a panel, a veil, a picture):
  // what is under that element's text cannot be told from its styles.
  const pseudoCover = (el) => {
    const box = el.getBoundingClientRect();
    for (const which of ["::before", "::after"]) {
      const ps = getComputedStyle(el, which);
      if (!ps.content || ps.content === "none" || ps.display === "none") continue;
      const bg = rgba(ps.backgroundColor);
      if (!(ps.backgroundImage && ps.backgroundImage !== "none") && !(bg && bg[3] > 0)) continue;
      const w = parseFloat(ps.width);
      const h = parseFloat(ps.height);
      if (w >= box.width * 0.5 && h >= box.height * 0.5) return true;
    }
    return false;
  };
  const revealedSet = watch && watch.revealed instanceof Set ? watch.revealed : new Set();
  const clearest = watch && watch.clearest instanceof Map ? watch.clearest : new Map();
  const reveal = watch && typeof watch.stop === "function" ? watch.stop() : null;
  const styles = new Map();
  const style = (el) => {
    let st = styles.get(el);
    if (!st) styles.set(el, (st = getComputedStyle(el)));
    return st;
  };

  // One pass over the elements: animation, transitions, and what paints a picture.
  const all = document.body ? document.body.getElementsByTagName("*") : [];
  const n = Math.min(all.length, 8000);
  const names = new Set();
  let animated = 0;
  let transitions = 0;
  let canvases = 0;
  let videos = 0;
  const painters = [];
  const sizeOf = (r) => r.width * r.height;
  for (let i = 0; i < n; i++) {
    const el = all[i];
    const st = style(el);
    if (st.display === "none") continue;
    if (st.animationName && st.animationName !== "none") {
      animated++;
      for (const nm of st.animationName.split(",")) if (nm.trim() && nm.trim() !== "none") names.add(nm.trim());
    }
    if (st.transitionDuration && st.transitionDuration.split(",").some((d) => parseFloat(d) > 0) && st.transitionProperty !== "none") transitions++;
    const tag = el.tagName;
    const media = /^(IMG|VIDEO|CANVAS|PICTURE|IFRAME)$/.test(tag) || (tag.toLowerCase() === "svg" && el.parentElement?.closest("svg") == null);
    const bgImage = st.backgroundImage && st.backgroundImage !== "none";
    if (!media && !bgImage) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || Number(st.opacity) < 0.05 || st.visibility === "hidden") continue;
    if (tag === "CANVAS" && r.width >= 100 && r.height >= 100) canvases++;
    if (tag === "VIDEO" && r.width >= 100 && r.height >= 60 && (el.autoplay || !el.paused)) videos++;
    if (painters.length < 800) painters.push({ el, r: { left: r.left, top: r.top, right: r.right, bottom: r.bottom } });
  }
  try {
    for (const a of document.getAnimations ? document.getAnimations() : []) if (a.animationName) names.add(a.animationName);
  } catch {
    // no animations to list
  }

  // The rules for visitors who ask for less motion, and whether the page's colours follow the device in its CSS.
  let reducedMotionRules = 0;
  let colorSchemeRules = 0;
  let sheetsUnread = 0;
  const walkRules = (rules, depth) => {
    if (!rules || depth > 6) return;
    for (const rule of rules) {
      const cond = rule.conditionText ?? rule.media?.mediaText ?? "";
      if (/prefers-reduced-motion/i.test(cond)) reducedMotionRules++;
      if (/prefers-color-scheme/i.test(cond)) colorSchemeRules++;
      if (rule.styleSheet) {
        try {
          walkRules(rule.styleSheet.cssRules, depth + 1);
        } catch {
          sheetsUnread++;
        }
      }
      if (rule.cssRules) walkRules(rule.cssRules, depth + 1);
    }
  };
  for (const sheet of [...document.styleSheets, ...(document.adoptedStyleSheets ?? [])]) {
    try {
      walkRules(sheet.cssRules, 0);
    } catch {
      sheetsUnread++;
    }
  }

  // A control that switches between light and dark, found and never pressed.
  const clean = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
  const THEME_WORDS = /\b(theme|dark ?mode|light ?mode|night ?mode|day ?mode|colou?r ?(scheme|mode)|(switch|toggle|change) to (dark|light))\b/i;
  const THEME_HOOK = /(theme|dark-?mode|light-?mode|color-?mode|colou?r-?scheme)[-_]?(toggle|switch|switcher|button|btn)|(toggle|switch)[-_]?(theme|dark|mode)/i;
  let toggle = null;
  for (const el of document.querySelectorAll("button, [role=button], [role=switch], input[type=checkbox], a:not([href]), a[href='#'], a[href^='javascript']")) {
    const label = clean(el.getAttribute("aria-label") || el.getAttribute("title") || el.innerText || el.textContent || el.querySelector("title")?.textContent || "");
    const hook = `${el.id || ""} ${typeof el.className === "string" ? el.className : el.getAttribute("class") || ""} ${el.getAttribute("data-theme-toggle") != null ? "theme-toggle" : ""}`;
    if ((label && label.length <= 60 && THEME_WORDS.test(label)) || THEME_HOOK.test(hook)) {
      toggle = (label && label.length <= 60 ? label : "a theme switch").slice(0, 60);
      break;
    }
  }

  // The text blocks.
  const blocks = [];
  const seenEls = new Set();
  const covers = new Map();
  // The box each ancestor clips its content to (overflow other than visible, a clip or a clip-path), or null.
  const clipBoxes = new Map();
  const clipBoxOf = (a) => {
    if (clipBoxes.has(a)) return clipBoxes.get(a);
    const sa = style(a);
    const clips =
      a !== document.documentElement &&
      a !== document.body &&
      (sa.overflowX !== "visible" || sa.overflowY !== "visible" || (sa.clip && sa.clip !== "auto") || (sa.clipPath && sa.clipPath !== "none"));
    const box = clips ? a.getBoundingClientRect() : null;
    clipBoxes.set(a, box);
    return box;
  };
  const unclipped = (r, el) => {
    let [l, t, rt, b] = [r.left, r.top, r.right, r.bottom];
    for (let a = el.parentElement; a && rt - l > 1 && b - t > 1; a = a.parentElement) {
      const box = clipBoxOf(a);
      if (box) [l, t, rt, b] = [Math.max(l, box.left), Math.max(t, box.top), Math.min(rt, box.right), Math.min(b, box.bottom)];
    }
    return rt - l > 1 && b - t > 1;
  };
  const walker = document.body ? document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT) : null;
  let visited = 0;
  while (walker && walker.nextNode() && blocks.length < blocksMax && visited < 40000) {
    visited++;
    const node = walker.currentNode;
    if (!/[\p{L}\p{N}]/u.test(node.nodeValue || "")) continue;
    const el = node.parentElement;
    if (!el || seenEls.has(el)) continue;
    seenEls.add(el);
    if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|TITLE|OPTION)$/.test(el.tagName) || el.closest("svg")) continue;
    const st = style(el);
    if (st.display === "none") continue;
    if (st.visibility === "hidden") {
      // Hidden, unless inside a part the watch saw shown during the scroll-through (it hides again when scrolled away).
      let shown = false;
      for (let a = el; a && !shown && revealedSet.size; a = a.parentElement) shown = revealedSet.has(a);
      if (!shown) continue;
    }
    const r = el.getBoundingClientRect();
    // Laid out and on the page: a 1 px "visually hidden" label and text moved off the page are not seen.
    if (r.width <= 2 || r.height <= 2 || r.right <= 0 || r.bottom + window.scrollY <= 0 || r.left >= document.documentElement.scrollWidth) continue;
    // Nor is text clipped away by an ancestor (a closed accordion, a slide outside its carousel's frame).
    if (!unclipped(r, el)) continue;
    const text = clean([...el.childNodes].filter((c) => c.nodeType === 3).map((c) => c.nodeValue).join(" ")).slice(0, 80);
    const px = parseFloat(st.fontSize) || 0;
    const weight = Number(st.fontWeight) || (st.fontWeight === "bold" ? 700 : 400);
    // The colour the text is painted in (-webkit-text-fill-color, which is the colour unless set).
    const fg = rgba(st.webkitTextFillColor) ?? rgba(st.color);
    // Text painted with a background (gradient text) or blended with what is under it has no one colour.
    const clip = `${st.backgroundClip || ""} ${st.webkitBackgroundClip || ""}`;
    let image = /text/.test(clip) || Boolean(st.mixBlendMode && st.mixBlendMode !== "normal");
    // Text drawn fully transparent (and not as gradient text) is not seen.
    if (!image && (!fg || fg[3] === 0)) continue;
    // Up through the ancestors: the fade on the way, the background layers, a picture.
    let fade = 1;
    let hiddenFade = false;
    const layers = [];
    let base = null;
    for (let a = el; a && !image; a = a.parentElement) {
      const sa = style(a);
      // Read at the clearest the watch saw it while the scroll passed (a part shown as the scroll reaches it, then
      // hidden or dimmed again); a part never seen is not read.
      const now = Number(sa.opacity);
      const op = Math.max(now, clearest.get(a) ?? 0);
      if (op < 0.05) {
        fade = 0;
        break;
      }
      if (op > now + 0.01) hiddenFade = true;
      if (sa.backgroundImage && sa.backgroundImage !== "none") {
        image = true;
        break;
      }
      let covered = covers.get(a);
      if (covered === undefined) covers.set(a, (covered = pseudoCover(a)));
      if (covered) {
        image = true;
        break;
      }
      const c = rgba(sa.backgroundColor);
      if (c && c[3] > 0) {
        layers.push(c);
        // The element that gives the opaque background fades its text and background together: no fade from it.
        if (c[3] >= 0.999) {
          base = a;
          break;
        }
      }
      fade *= op;
    }
    if (fade === 0) continue;
    if (!image) {
      // A picture, video, canvas or background picture laid over the background, under at least a third of the text.
      const area = sizeOf(r);
      for (const p of painters) {
        if (p.el === el || el.contains(p.el) || p.el.contains(el)) continue;
        if (base && !base.contains(p.el)) continue;
        const w = Math.min(r.right, p.r.right) - Math.max(r.left, p.r.left);
        const h = Math.min(r.bottom, p.r.bottom) - Math.max(r.top, p.r.top);
        if (w > 0 && h > 0 && w * h >= area / 3) {
          image = true;
          break;
        }
      }
    }
    blocks.push(image ? { text, px, weight, image: true } : { text, px, weight, fg, fade: Math.round(fade * 1000) / 1000, layers, ...(hiddenFade ? { revealed: true } : {}) });
  }

  return {
    blocks,
    toggle,
    colorSchemeRules,
    motion: {
      cssAnimations: [...names].slice(0, 20),
      cssAnimationCount: animated,
      transitions,
      canvases,
      videos,
      reducedMotionRules,
      sheetsUnread,
      hiddenUntilRevealed: reveal ? reveal.hidden : null,
      revealedOnScroll: reveal ? reveal.revealed : null,
    },
  };
}

// ---------------------------------------------------------------- pure

const hexOf = (rgb) => `#${rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("")}`;

/** "#rrggbb" to [r, g, b], or null. */
export function rgbOf(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex ?? "").trim());
  if (!m) return null;
  return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
}

/** WCAG 2.x relative luminance of [r, g, b] (0 to 255). */
export function luminance([r, g, b]) {
  const lin = (v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG 2.x contrast ratio of two [r, g, b] colours. */
export function contrastRatio(a, b) {
  const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

/** [r, g, b, a] laid over an opaque [r, g, b]. */
const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3]));

/** A page colour reads as dark when its luminance is under this (the preview's rule). */
export const DARK_LUMINANCE = 0.2;
export const isDarkHex = (hex) => {
  const c = rgbOf(hex);
  return c ? luminance(c) < DARK_LUMINANCE : null;
};

/** The minimum ratio for a block of text, by WCAG 2.x: 3 to 1 for large text, 4.5 to 1 otherwise. */
export const needFor = (px, weight) => (px >= LARGE_PX || (px >= LARGE_BOLD_PX && weight >= 700) ? NEED_LARGE : NEED_NORMAL);

/** A ratio as shown: two decimals at most, never rounded up (4.499 is 4.49, not 4.5). */
export const ratioShown = (r) => Math.floor(r * 100) / 100;

/**
 * The contrast of the page's text blocks (readDesignPage's `blocks`), by WCAG
 * 2.x: { checked, failed, unknown, unseen, worst }. `unknown`: blocks on a
 * picture or a gradient, not checked. `unseen`: blocks drawn in what reads
 * as their background's own colour (under UNSEEN_RATIO): text no visitor
 * sees, or text on something the styles do not show (a picture drawn by a
 * script); neither checked nor counted as failing. `worst`: the failing block
 * furthest under its minimum, { ratio, fg, bg, text, need }, or null. The
 * background is the layers laid over white (the browser's own page colour);
 * the text's colour is laid over that with its own transparency and the fade
 * above it.
 */
export function contrastOf(blocks) {
  let checked = 0;
  let failed = 0;
  let unknown = 0;
  let unseen = 0;
  let worst = null;
  for (const b of Array.isArray(blocks) ? blocks : []) {
    if (b?.image) {
      unknown++;
      continue;
    }
    if (!Array.isArray(b?.fg) || !Array.isArray(b?.layers)) continue;
    let bg = [255, 255, 255];
    for (const l of [...b.layers].reverse()) bg = over(l, bg);
    const alpha = (b.fg[3] ?? 1) * (typeof b.fade === "number" ? b.fade : 1);
    if (alpha <= 0) continue;
    const fg = over([b.fg[0], b.fg[1], b.fg[2], alpha], bg);
    const ratio = contrastRatio(fg, bg);
    const need = needFor(Number(b.px) || 0, Number(b.weight) || 400);
    if (ratio < UNSEEN_RATIO) {
      unseen++;
      continue;
    }
    checked++;
    if (ratio >= need) continue;
    failed++;
    if (!worst || ratio / need < worst.ratio / worst.need) worst = { ratio, fg: hexOf(fg), bg: hexOf(bg), text: String(b.text ?? ""), need };
  }
  return { checked, failed, unknown, unseen, worst: worst ? { ...worst, ratio: ratioShown(worst.ratio) } : null };
}

/**
 * The main colours of a screen's pixels (RGB, 3 bytes each; pipeline/design-palette.mjs
 * paletteOf decodes a screenshot into them): the pixels grouped into colours
 * close enough to read as one, each { hex, share } (share in % of the screen,
 * one decimal), largest first, at most COLOURS_MAX, none under COLOUR_MIN_SHARE.
 */
export function paletteFromPixels(data, { max = COLOURS_MAX, minShare = COLOUR_MIN_SHARE } = {}) {
  const total = Math.floor(data.length / 3);
  if (!total) return [];
  const buckets = new Map();
  for (let i = 0; i < data.length; i += 3) {
    const k = ((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4);
    let b = buckets.get(k);
    if (!b) buckets.set(k, (b = { n: 0, r: 0, g: 0, b: 0 }));
    b.n++;
    b.r += data[i];
    b.g += data[i + 1];
    b.b += data[i + 2];
  }
  // Largest buckets first, each joined to a colour already found when close to it (about 28 apart).
  const groups = [];
  for (const b of [...buckets.values()].sort((x, y) => y.n - x.n)) {
    const mean = [b.r / b.n, b.g / b.n, b.b / b.n];
    const g = groups.find((x) => Math.hypot(x.mean[0] - mean[0], x.mean[1] - mean[1], x.mean[2] - mean[2]) < 28);
    if (g) g.n += b.n;
    else groups.push({ n: b.n, mean });
  }
  // Each colour is shown as its largest part (a page's #f5f6f7, not that pulled toward the text's edges).
  return groups
    .map((g) => ({ hex: hexOf(g.mean), share: Math.round((g.n / total) * 1000) / 10 }))
    .filter((c) => c.share >= minShare)
    .sort((a, b) => b.share - a.share)
    .slice(0, max);
}

/** A reading that could not be made: { v, state: "not-measured", reason, at }. */
export const notMeasured = (reason, at = new Date()) => ({ v: DESIGN_VERSION, state: "not-measured", reason: String(reason ?? "unknown").slice(0, 160), at: at.toISOString() });

/**
 * One capture's facts.design from its raw readings (pure):
 *   page          readDesignPage's answer, or { error }
 *   colours       paletteOf's answer, or null
 *   pageBg        readPageBg's answer in the light scheme, or null
 *   pageBgDark    the same while a dark device is emulated, or null
 *   ongoing       the share (0 to 1) of the first screen that changed between
 *                 the motion check's two frames, or null
 *   darkShift     the capture's dark mode check (its screen changed when a dark
 *                 device was emulated), or null: whether the page follows the
 *                 device when a picture or gradient hides the colour behind it,
 *                 and only on a screen that holds still (a moving one changes anyway)
 */
export function designOf({ page, colours = null, pageBg = null, pageBgDark = null, ongoing = null, darkShift = null, at = new Date() }) {
  if (!page || page.error) return notMeasured(page?.error ?? "not read", at);
  const light = isDarkHex(pageBg);
  const dark = isDarkHex(pageBgDark);
  const still = typeof ongoing === "number" && ongoing * 100 <= ONGOING_MIN_PCT;
  const byScreen = typeof darkShift === "boolean" && still ? darkShift : null;
  const m = page.motion ?? {};
  return {
    v: DESIGN_VERSION,
    state: "measured",
    at: at.toISOString(),
    colours: Array.isArray(colours) && colours.length ? colours : null,
    pageBg: pageBg ?? null,
    pageBgDark: pageBgDark ?? null,
    // Light in the light scheme and dark in the dark one (or the other way round): it follows the device.
    followsSystem: light == null || dark == null ? byScreen : light !== dark,
    toggle: page.toggle ?? null,
    contrast: contrastOf(page.blocks),
    motion: {
      ongoingChangedPct: typeof ongoing === "number" && Number.isFinite(ongoing) ? Math.round(ongoing * 1000) / 10 : null,
      cssAnimations: Array.isArray(m.cssAnimations) ? m.cssAnimations : [],
      cssAnimationCount: Number(m.cssAnimationCount) || 0,
      transitions: Number(m.transitions) || 0,
      hiddenUntilRevealed: m.hiddenUntilRevealed ?? null,
      revealedOnScroll: m.revealedOnScroll ?? null,
      canvases: Number(m.canvases) || 0,
      videos: Number(m.videos) || 0,
      reducedMotionRules: Number(m.reducedMotionRules) || 0,
      sheetsUnread: Number(m.sheetsUnread) || 0,
    },
  };
}

/**
 * The kinds of animation a reading found, in the card's words (the owner's
 * round 7 preview): parts that appear as you scroll, text that rises in as the
 * page opens, a spinning effect, a shimmer effect, a drawn animation, video,
 * and a screen that keeps moving while you watch.
 */
export function animationKinds(motion) {
  const mo = motion ?? {};
  const kinds = [];
  if ((Number(mo.revealedOnScroll) || 0) >= REVEALED_MIN) kinds.push("parts appear as you scroll");
  const names = (Array.isArray(mo.cssAnimations) ? mo.cssAnimations : []).join(" ");
  if (/rise|fade|slide|[-_]in\b/i.test(names) || /[a-z]In\b/.test(names)) kinds.push("text rises in as the page opens");
  if (/\bspin/i.test(names)) kinds.push("a spinning effect");
  if (/shimmer|shine|glow/i.test(names)) kinds.push("a shimmer effect");
  if (Number(mo.canvases) > 0) kinds.push("a drawn animation");
  if (Number(mo.videos) > 0) kinds.push("video");
  if ((Number(mo.ongoingChangedPct) || 0) > ONGOING_MIN_PCT) kinds.push("keeps moving while you watch");
  return kinds;
}

/**
 * The stored facts' design with a new capture's reading: a measured reading
 * replaces the stored one; one that could not be measured keeps a stored
 * measured reading (with its own date), else stores why it could not.
 */
export function withDesign(stored, next) {
  const prev = stored && typeof stored === "object" && Number(stored.v) === DESIGN_VERSION && stored.state === "measured" ? stored : null;
  if (next?.state === "measured" || !prev) return next ?? prev ?? null;
  return prev;
}

// ---------------------------------------------------------------- in the browser

/**
 * Starts the reveal watch on `page` (startRevealWatch), before the
 * scroll-through: a handle to it, or null. Never throws.
 * @param {import("playwright").Page} page
 */
export async function watchReveals(page) {
  try {
    return await within(page.evaluateHandle(startRevealWatch), READ_LIMIT_MS, "the reveal watch");
  } catch {
    return null;
  }
}

/** The colour behind the first screen now (readPageBg), or null. Never throws. */
export async function pageBgNow(page) {
  try {
    return await within(page.evaluate(readPageBg), 2000, "reading the page colour");
  } catch {
    return null;
  }
}

/**
 * The page's design reading (readDesignPage) after the scroll-through, with
 * the reveal watch's handle (stopped by it, then released): { ...raw } or
 * { error }. Never throws.
 * @param {import("playwright").Page} page
 * @param {import("playwright").JSHandle | null} watch
 */
export async function readDesign(page, watch) {
  try {
    return await within(page.evaluate(readDesignPage, { watch, blocksMax: BLOCKS_MAX }), READ_LIMIT_MS, "reading the design");
  } catch (e) {
    return { error: `the page could not be read (${String(e?.message ?? e).split("\n")[0].slice(0, 80)})` };
  } finally {
    if (watch) await within(watch.dispose(), 1000, "releasing the reveal watch").catch(() => {});
  }
}
