// @ts-check
// The words a page really shows. Its HTML holds more than that: panels that
// are closed, lines a script keeps for some visitors, text for screen readers.
// The audit once told someone to rewrite a line no visitor had ever seen, so
// the capture notes which words were on screen while the page was scrolled
// through, and only those can be quoted as being on the page (site.mjs).
//
// readWords runs in a Playwright page and only looks: it changes nothing but
// the scroll position, which it puts back.

/** @typedef {import("playwright").Page} Page */

/** At most this much is kept of the shown text and of the text no screen showed. */
export const WORDS_MAX = { text: 60_000, hidden: 10_000, lines: 150 };

/**
 * Scrolls through the page once and splits its text into what was on screen
 * at some point and what never was.
 * @param {Page} page
 * @returns {Promise<{ shown: string, hidden: string[] }>}
 */
export function readWords(page) {
  return page.evaluate(async () => {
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
        // A box that scrolls can be scrolled; one that only hides cannot.
        const clips = (/** @type {string} */ o) => o === "hidden" || o === "clip";
        if (el !== document.body && el !== document.documentElement && (clips(cs.overflowX) || clips(cs.overflowY))) {
          const b = el.getBoundingClientRect();
          if (clips(cs.overflowX)) Object.assign(box, { left: Math.max(box.left, b.left), right: Math.min(box.right, b.right) });
          if (clips(cs.overflowY)) Object.assign(box, { top: Math.max(box.top, b.top), bottom: Math.min(box.bottom, b.bottom) });
        }
        cache.set(el, box);
        return box;
      };
      for (const node of texts()) {
        if (seen.has(node)) continue;
        const el = /** @type {Element} */ (node.parentElement);
        const cs = getComputedStyle(el);
        if (cs.visibility !== "visible" || parseFloat(cs.fontSize) < 3) continue;
        const clipText = cs.backgroundClip === "text" || cs.getPropertyValue("-webkit-background-clip") === "text";
        if (!clipText && alpha(cs.color) < 0.1) continue;
        const box = around(el);
        if (box.opacity < 0.15) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        const shown = [...range.getClientRects()].some((r) => {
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
    const step = Math.max(300, Math.round(innerHeight * 0.8));
    look();
    for (let y = 0, n = 0; y < document.documentElement.scrollHeight && n < 40; y += step, n++) {
      scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 120));
      look();
    }
    scrollTo(0, 0);
    await new Promise((r) => setTimeout(r, 120));
    look();

    const blockOf = (/** @type {Element | null} */ el) => {
      for (let e = el; e; e = e.parentElement) if (!/^(?:inline|contents|ruby)/.test(getComputedStyle(e).display)) return e;
      return null;
    };
    let shown = "";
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
        shown += (block !== last ? "\n" : /^\s/.test(node.textContent ?? "") || /\s$/.test(node.previousSibling?.textContent ?? "") ? " " : "") + (node.textContent ?? "").replace(/\s+/g, " ").trimStart();
        last = block;
      } else if (text.length >= 12 && !hidden.includes(text) && hidden.length < 400) hidden.push(text);
    }
    return { shown: shown.trim(), hidden };
  });
}

/**
 * The two visits as one: the words on a desktop screen, what only a phone
 * showed, and what neither did.
 * @param {{ shown: string, hidden: string[] } | undefined} desktop
 * @param {{ shown: string, hidden: string[] } | undefined} phone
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
  return {
    text: desktop.shown.replace(/[^\S\n]+/g, " ").slice(0, WORDS_MAX.text),
    phoneOnly: capped(phoneLines.filter((l) => l.length >= 12 && !onDesktop.includes(flat(l)))),
    hidden: capped(desktop.hidden.filter((l) => !onDesktop.includes(flat(l)) && !onPhone.includes(flat(l)))),
  };
}
