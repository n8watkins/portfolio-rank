// @ts-check
// The words a page really shows. Its HTML holds more than that: panels that
// are closed, lines a script keeps for some visitors, text for screen readers.
// The audit once told someone to rewrite a line no visitor had ever seen, so
// the capture notes which words were on screen while the page was scrolled
// through, and only those can be quoted as being on the page (site.mjs).
//
// Between the two are words that are laid out and only cut off by the frame
// around them: the next slide of a slider, a panel that opens. A visitor gets
// there with a click or a swipe, so they count, with that said beside them.
//
// readWords runs in a Playwright page and only looks: it changes nothing but
// the scroll position, which it puts back.

/** @typedef {import("playwright").Page} Page */

/** At most this much is kept of the shown text and of the text no screen showed. */
export const WORDS_MAX = { text: 60_000, hidden: 10_000, lines: 150 };
/** How long each screen gets before it is read: many pages fade their sections in as they come into view. */
const SETTLE_MS = 200;

/**
 * Scrolls through the page once and splits its text into what was on screen
 * at some point, what is a click or a swipe away, and what no visitor sees.
 * @param {Page} page
 * @returns {Promise<{ shown: string, aside: string[], hidden: string[] }>}
 */
export function readWords(page) {
  return page.evaluate(async (settleMs) => {
    /** @type {Set<string>} */
    const seenText = new Set();
    /** @type {WeakSet<Node>} */
    const seen = new WeakSet();
    const texts = () => {
      const out = [];
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (w.nextNode()) {
        const el = w.currentNode.parentElement;
        if (!el || !w.currentNode.textContent?.trim() || el.closest("script, style, noscript, template, title, svg, iframe, object, select")) continue;
        out.push(/** @type {Text} */ (w.currentNode));
      }
      return out;
    };
    const flat = (/** @type {string | null} */ s) => (s ?? "").replace(/\s+/g, " ").trim();
    // How solid a computed colour is: the last part of rgba(r, g, b, a) or rgb(r g b / a).
    const alpha = (/** @type {string} */ col) => {
      if (!col || col === "transparent") return 0;
      const last = col.includes("/") ? col.split("/")[1] : /^rgba/i.test(col) ? col.split(",")[3] : null;
      const n = last == null ? 1 : parseFloat(last);
      return !Number.isFinite(n) ? 1 : last?.trim().endsWith("%") ? n / 100 : n;
    };
    const clips = (/** @type {string} */ o) => o === "hidden" || o === "clip";
    /** Is a text set in letters anyone could read, wherever it stands? */
    const legible = (/** @type {CSSStyleDeclaration} */ cs) => {
      if (parseFloat(cs.fontSize) < 3) return false;
      const clipText = cs.backgroundClip === "text" || cs.getPropertyValue("-webkit-background-clip") === "text";
      return clipText || alpha(cs.color) >= 0.1;
    };
    /** Inside a part the browser keeps folded, like a closed <details>? Its text still has a place in the layout. */
    const folded = (/** @type {Element} */ el) => {
      for (let e = /** @type {Element | null} */ (el); e; e = e.parentElement) if (getComputedStyle(e).display !== "contents") return !e.checkVisibility();
      return false;
    };
    const rectsOf = (/** @type {Text} */ node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return [...range.getClientRects()];
    };
    const look = () => {
      /** What the element's ancestors leave visible: their opacity, and the box they clip it to. */
      const cache = new Map();
      const around = (/** @type {Element | null} */ el) => {
        if (!el) return { opacity: 1, left: -Infinity, top: -Infinity, right: Infinity, bottom: Infinity };
        const known = cache.get(el);
        if (known) return known;
        /** @type {{ opacity: number, left: number, top: number, right: number, bottom: number }} */
        const up = around(el.parentElement);
        const cs = getComputedStyle(el);
        const box = { ...up, opacity: up.opacity * Number(cs.opacity) };
        // Scrolling down is how a page is read, also inside a box; what stands to the side of a box takes a swipe.
        if (el !== document.body && el !== document.documentElement && (cs.overflowX !== "visible" || clips(cs.overflowY))) {
          const b = el.getBoundingClientRect();
          if (cs.overflowX !== "visible") Object.assign(box, { left: Math.max(box.left, b.left), right: Math.min(box.right, b.right) });
          if (clips(cs.overflowY)) Object.assign(box, { top: Math.max(box.top, b.top), bottom: Math.min(box.bottom, b.bottom) });
        }
        cache.set(el, box);
        return box;
      };
      for (const node of texts()) {
        if (seen.has(node)) continue;
        const el = /** @type {Element} */ (node.parentElement);
        const cs = getComputedStyle(el);
        if (cs.visibility !== "visible" || !legible(cs) || folded(el)) continue;
        const box = around(el);
        if (box.opacity < 0.15) continue;
        const shown = rectsOf(node).some((r) => {
          const left = Math.max(r.left, box.left, -scrollX);
          const right = Math.min(r.right, box.right, innerWidth);
          const top = Math.max(r.top, box.top, -scrollY);
          const bottom = Math.min(r.bottom, box.bottom);
          return right - left > 2 && bottom - top > 2;
        });
        if (!shown) continue;
        seen.add(node);
        seenText.add(flat(node.textContent));
      }
    };
    // At once, also on a page that scrolls smoothly: its slide down would still be under way at every look.
    const goTo = (/** @type {number} */ top) => {
      scrollTo({ top, behavior: "instant" });
      return new Promise((r) => setTimeout(r, settleMs));
    };
    const step = Math.max(300, Math.round(innerHeight * 0.8));
    look();
    for (let y = 0, n = 0; y < document.documentElement.scrollHeight && n < 40; y += step, n++) {
      await goTo(y);
      look();
    }
    await goTo(0);
    look();

    const blockOf = (/** @type {Element | null} */ el) => {
      for (let e = el; e; e = e.parentElement) if (!/^(?:inline|contents|ruby)/.test(getComputedStyle(e).display)) return e;
      return null;
    };
    /** Parts a control opens: named by a button (aria-controls), a folded <details>, a tab's panel, a slide, a tooltip, a dialog. */
    const controlled = new Set([...document.querySelectorAll("[aria-controls], [popovertarget]")].flatMap((e) => `${e.getAttribute("aria-controls") ?? ""} ${e.getAttribute("popovertarget") ?? ""}`.split(/\s+/)).filter(Boolean));
    const opens = (/** @type {Element} */ e) => controlled.has(e.id) || e.matches("details:not([open]), [role=tabpanel], [role=tooltip], [role=dialog], dialog, [aria-roledescription=slide]");
    /** In such a part, and not switched off inside it as well (a line the page keeps for another case)? */
    const inClosedPart = (/** @type {Element} */ el) => {
      for (let e = /** @type {Element | null} */ (el); e && e !== document.body; e = e.parentElement) {
        if (opens(e)) return true;
        if (getComputedStyle(e).display === "none") return false;
      }
      return false;
    };
    /**
     * Drawn and only cut off by the frame around it (the rest of a slider)?
     * A frame of a pixel or two in both directions is text for screen
     * readers, and so is one that is clipped away.
     */
    const aClickAway = (/** @type {Text} */ node) => {
      const el = /** @type {Element} */ (node.parentElement);
      const own = getComputedStyle(el);
      if (!legible(own)) return false;
      if (inClosedPart(el)) return true;
      if (own.visibility !== "visible") return false;
      const rects = rectsOf(node).filter((r) => r.width > 2 && r.height > 2);
      if (!rects.length) return false;
      let cut = false;
      for (let e = /** @type {Element | null} */ (el); e && e !== document.body; e = e.parentElement) {
        const cs = getComputedStyle(e);
        if (Number(cs.opacity) < 0.15) return false;
        if (cs.clip !== "auto" || /^inset\(\s*(?:[5-9]\d|100)%/.test(cs.clipPath)) return false;
        if (cs.overflowX === "visible" && cs.overflowY === "visible") continue;
        const b = e.getBoundingClientRect();
        if (b.width <= 2 && b.height <= 2) return false;
        if (rects.every((r) => (cs.overflowX !== "visible" && (r.right <= b.left + 2 || r.left >= b.right - 2)) || (cs.overflowY !== "visible" && (r.bottom <= b.top + 2 || r.top >= b.bottom - 2)))) cut = true;
      }
      return cut;
    };
    // Between two pieces of one line: a space where the code has one, or where a sentence's mark is followed by a new word.
    const gap = (/** @type {Text} */ node, /** @type {string} */ before) => {
      const text = node.textContent ?? "";
      return /^\s/.test(text) || /\s$/.test(node.previousSibling?.textContent ?? "") || (/[.:;!?,)]$/.test(before) && /^\p{L}{2}/u.test(text)) ? " " : "";
    };
    let shown = "";
    /** @type {string[]} */
    const aside = [];
    /** @type {string[]} */
    const hidden = [];
    /** @type {Element | null} */
    let last = null;
    for (const node of texts()) {
      const text = flat(node.textContent);
      // Words seen earlier in an element a script has replaced since still count, once; a hidden copy of shown words is nothing new.
      if (!seen.has(node) && seenText.has(text) && shown.includes(text)) continue;
      if (seen.has(node) || seenText.has(text)) {
        const block = blockOf(node.parentElement);
        // Side by side in one line: together as they are, unless the code has a gap there.
        shown += (block !== last ? "\n" : gap(node, shown.trimEnd())) + (node.textContent ?? "").replace(/\s+/g, " ").trimStart();
        last = block;
      } else if (text.length >= 12) {
        const list = aClickAway(node) ? aside : hidden;
        if (!aside.includes(text) && !hidden.includes(text) && list.length < 400) list.push(text);
      }
    }
    return { shown: shown.trim(), aside, hidden };
  }, SETTLE_MS);
}

/** @typedef {{ shown: string, aside?: string[], hidden: string[] }} PageWords */

/**
 * The two visits as one: the words on a desktop screen, what only a phone
 * showed, what is a click away on a desktop, and what neither showed.
 * @param {PageWords | undefined} desktop
 * @param {PageWords | undefined} phone
 * @returns {import("./types").SiteCapture["words"]}
 */
export function wordsOf(desktop, phone) {
  if (!desktop?.shown.trim()) return undefined;
  const flat = (/** @type {string} */ s) => s.replace(/\s+/g, " ").trim().toLowerCase();
  const onDesktop = flat(desktop.shown);
  const onPhone = flat(phone?.shown ?? "");
  const capped = (/** @type {string[]} */ lines) => {
    let room = WORDS_MAX.hidden;
    return lines.slice(0, WORDS_MAX.lines).filter((l) => (room -= l.length) >= 0);
  };
  const phoneLines = [...new Set((phone?.shown ?? "").split("\n").map((l) => l.replace(/\s+/g, " ").trim()))];
  const aside = desktop.aside ?? [];
  const isAside = new Set(aside.map(flat));
  return {
    text: desktop.shown.replace(/[^\S\n]+/g, " ").slice(0, WORDS_MAX.text),
    phoneOnly: capped(phoneLines.filter((l) => l.length >= 12 && !onDesktop.includes(flat(l)) && !isAside.has(flat(l)))),
    aside: capped(aside.filter((l) => !onDesktop.includes(flat(l)))),
    hidden: capped(desktop.hidden.filter((l) => !onDesktop.includes(flat(l)) && !onPhone.includes(flat(l)))),
  };
}
