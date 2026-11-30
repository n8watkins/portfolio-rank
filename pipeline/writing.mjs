// The writing reading (facts.writing): how much the home page says, how long
// its paragraphs run, the size and spacing of its body text, how long its
// lines run on a phone, and whether it links a blog. The redesigned profile
// shows it (lib/profile-next/report.mjs writingCard); nothing grades or ranks
// by it.
//
// Everything is read on the capture's own visit (pipeline/capture.mjs
// captureOnce), never on a visit of its own, and nothing is pressed:
//
//   words           the home page's words, the facts' own count of the desktop
//                   reading (facts.words, pipeline/facts.mjs measureFacts),
//                   copied here so the card and its numbers come from one capture
//   avgPara         the average words in a paragraph: a visible <p>, or a block
//                   of running text (20 words or more with a sentence end), out
//                   of navigation, the footer and buttons (paragraphs)
//   bodySize        the most common text size of the paragraphs on the desktop
//                   page, by how much of their text is in it (px); on a page
//                   with no paragraphs, of all its visible text (bodyFrom)
//   lineHeight      the most common line height of that text at that size, as
//                   a multiple of the size ("normal" read from the drawn lines)
//   blog            a link the home page has to a blog ({ href, text }), by its
//                   words ("Blog", "Articles", "Writing") or its address (/blog,
//                   blog.<site>, Medium, Substack, dev.to, Hashnode), or null
//   charsPerLine    on the capture's phone view (the same page resized to 390
//                   wide): the characters in a line of a paragraph, the middle
//                   value over the paragraphs that wrap
//   smallTextShare  on the phone view: the share (%) of the words under 12 px,
//                   repeated text counted once
//
// Every failure is a reading stored as not measured with its reason; nothing
// here throws into the capture, and each step in the page is bounded.
//
// No module here needs Node: the profile's report (lib/profile-next/report.mjs)
// imports the rules below into the site's Worker.

/** The version of the reading (facts.writing.v); scripts/remeasure-shard.mjs fills it in where it is missing. */
export const WRITING_VERSION = 1;
/** The longest one reading in the page may take (each view). */
export const READ_LIMIT_MS = 4000;
/** The time the walk in the page gives itself before it stops with what it has. */
export const WALK_BUDGET_MS = 2000;
/** The most text nodes one reading looks at. */
export const NODES_MAX = 8000;
/** Comfortable body text: this size or larger (px), with a line height in this range. */
export const BODY_MIN_PX = 16;
export const LINE_HEIGHT_MIN = 1.4;
export const LINE_HEIGHT_MAX = 1.8;
/** A home page with more words than this is long. */
export const WORDS_MAX = 1000;
/** A paragraph of more words than this on average is long to scan on a phone. */
export const PARA_MAX = 60;
/** A comfortable line on a phone, in characters. */
export const LINE_MIN_CHARS = 30;
export const LINE_MAX_CHARS = 50;
/** Text under this size (px) is small on a phone. */
export const SMALL_PX = 12;
/** At least this share (%) of the words small on a phone makes "Make the text larger on mobile". */
export const SMALL_SHARE_MIN = 5;

/** `promise`, or a rejection once `ms` have passed. */
const within = (promise, ms, what) => {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`${what} took over ${ms} ms`)), ms)))]).finally(() => clearTimeout(timer));
};

// ---------------------------------------------------------------- in the page

/**
 * Runs in the page (page.evaluate): one reading of the page as it is drawn
 * now. Visible text nodes are walked once (at most `nodesMax`, and for at most
 * `budgetMs`), each counted by its letters under its element's text size and
 * line height, and grouped by the block it is set in, which makes the
 * paragraphs. `phone`: also the line length of the paragraphs (from their
 * drawn lines) and the share of small words. Never presses or changes
 * anything.
 * @returns {{ sizes: [number, number][], lineHeights: [string, number][], bodyFrom?: string, paragraphs: number[], charsPerLine: number[] | null, smallWords: number | null, allWords: number | null, blog: { href: string, text: string } | null, nodes: number, partial: boolean }}
 */
export function readWritingPage({ phone = false, nodesMax = 8000, budgetMs = 2000, smallPx = 12 } = {}) {
  const t0 = performance.now();
  const body = document.body;
  const out = { sizes: [], lineHeights: [], paragraphs: [], charsPerLine: phone ? [] : null, smallWords: phone ? 0 : null, allWords: phone ? 0 : null, blog: null, nodes: 0, partial: false };
  if (!body) return out;
  const styles = new Map();
  const style = (el) => {
    let st = styles.get(el);
    if (!st) styles.set(el, (st = getComputedStyle(el)));
    return st;
  };
  const shown = new Map();
  // Drawn and seen: not display none, not hidden, not faded out, not a 1 px "visually hidden" label.
  const isShown = (el) => {
    if (shown.has(el)) return shown.get(el);
    let ok = true;
    if (typeof el.checkVisibility === "function") ok = el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    else {
      const st = style(el);
      ok = st.display !== "none" && st.visibility !== "hidden" && Number(st.opacity) !== 0;
    }
    if (ok) {
      const r = el.getBoundingClientRect();
      ok = r.width > 2 && r.height > 2;
    }
    shown.set(el, ok);
    return ok;
  };
  const SKIP = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|SVG|CODE|PRE|TEXTAREA|SELECT|OPTION)$/;
  const INLINE = /^(inline|inline-block|inline-flex|inline-grid|contents|ruby)$/;
  // The block a text is set in: the nearest element that is not inline.
  const blockOf = (el) => {
    for (let e = el; e && e !== body; e = e.parentElement) if (!INLINE.test(style(e).display)) return e;
    return body;
  };
  // Not running text: navigation, the footer, controls and headings.
  const outOfProse = (el) => Boolean(el.closest('nav, footer, header, button, label, h1, h2, h3, h4, h5, h6, [role="navigation"], [role="contentinfo"], [role="button"], [role="banner"]'));
  const wordsIn = (s) => (s.match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu) ?? []).length;
  const letters = (s) => s.replace(/\s+/g, "").length;
  const add = (m, k, w) => m.set(k, (m.get(k) ?? 0) + w);
  const sizes = new Map();
  const lineHeights = new Map();
  const blocks = new Map();
  const seenText = new Set();
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (out.nodes >= nodesMax || performance.now() - t0 > budgetMs) {
      out.partial = true;
      break;
    }
    const text = n.nodeValue ?? "";
    if (!text.trim()) continue;
    const el = n.parentElement;
    if (!el || SKIP.test(el.tagName.toUpperCase()) || el.closest("svg, code, pre, textarea, select")) continue;
    out.nodes++;
    if (!isShown(el)) continue;
    const st = style(el);
    const px = parseFloat(st.fontSize);
    if (!Number.isFinite(px) || px <= 0) continue;
    const weight = letters(text);
    const size = Math.round(px * 10) / 10;
    const lh = parseFloat(st.lineHeight);
    const block = blockOf(el);
    let b = blocks.get(block);
    if (!b) blocks.set(block, (b = { text: "", px, normal: !Number.isFinite(lh), sizes: new Map(), lineHeights: new Map() }));
    b.text += text;
    add(b.sizes, size, weight);
    // "normal" is the font's own spacing: read from the drawn lines of the paragraph below, when it wraps.
    if (Number.isFinite(lh)) add(b.lineHeights, `${size}|${Math.round((lh / px) * 100) / 100}`, weight);
    if (phone) {
      const key = text.replace(/\s+/g, " ").trim().toLowerCase();
      if (!seenText.has(key)) {
        seenText.add(key);
        const w = wordsIn(text);
        out.allWords += w;
        if (px < smallPx) out.smallWords += w;
      }
    }
  }
  // Paragraphs: a <p>, or a block of running text, out of navigation, the footer, controls and headings.
  const paragraphs = [];
  for (const [el, b] of blocks) {
    if (el === body) continue;
    const words = wordsIn(b.text);
    const isP = el.tagName === "P" || el.tagName === "BLOCKQUOTE";
    if (words < (isP ? 5 : 20) || (!isP && !/[.!?。](\s|$)/.test(b.text))) continue;
    if (outOfProse(el)) continue;
    paragraphs.push({ el, words, text: b.text, px: b.px, normal: b.normal, b });
  }
  out.paragraphs = paragraphs.map((p) => p.words);
  // The body text is the paragraphs' text; on a page with none, all the visible text.
  const bodyBlocks = paragraphs.length ? paragraphs.map((p) => p.b) : [...blocks.values()];
  out.bodyFrom = paragraphs.length ? "paragraphs" : "all text";
  for (const b of bodyBlocks) {
    for (const [k, w] of b.sizes) add(sizes, k, w);
    for (const [k, w] of b.lineHeights) add(lineHeights, k, w);
  }
  // The drawn lines of a paragraph: its text's boxes grouped by line, with each line's width.
  const linesOf = (el, px) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
    const lines = [];
    for (const r of rects) {
      const line = lines.find((l) => Math.abs(l.top - r.top) < px * 0.6);
      if (line) {
        line.left = Math.min(line.left, r.left);
        line.right = Math.max(line.right, r.right);
      } else lines.push({ top: r.top, left: r.left, right: r.right });
    }
    return lines.sort((a, b) => a.top - b.top);
  };
  for (const p of paragraphs) {
    if (performance.now() - t0 > budgetMs) {
      out.partial = true;
      break;
    }
    if (!phone && !p.normal) continue;
    const lines = linesOf(p.el, p.px);
    if (lines.length < 2) continue;
    if (p.normal) {
      // A "normal" line height: the drawn distance between lines, as a multiple of the size.
      const gaps = lines.slice(1).map((l, i) => l.top - lines[i].top).filter((g) => g > 0);
      if (gaps.length) {
        const gap = gaps.sort((a, b) => a - b)[Math.floor(gaps.length / 2)];
        add(lineHeights, `${Math.round(p.px * 10) / 10}|${Math.round((gap / p.px) * 100) / 100}`, letters(p.text));
      }
    }
    if (phone) {
      // Characters in a full line: the last line counts for its share of the widest.
      const widest = Math.max(...lines.map((l) => l.right - l.left));
      const last = lines[lines.length - 1];
      const share = widest > 0 ? Math.min(1, (last.right - last.left) / widest) : 1;
      const chars = p.text.replace(/\s+/g, " ").trim().length;
      out.charsPerLine.push(Math.round((chars / (lines.length - 1 + share)) * 10) / 10);
    }
  }
  out.sizes = [...sizes].sort((a, b) => b[1] - a[1]).slice(0, 12);
  out.lineHeights = [...lineHeights].map(([k, w]) => [k, w]).sort((a, b) => b[1] - a[1]).slice(0, 24);
  if (!phone) {
    // A blog: a link by its words, or by its address.
    const SOCIAL = /(^|\.)(github\.com|linkedin\.com|twitter\.com|x\.com|instagram\.com|facebook\.com|youtube\.com|dribbble\.com|behance\.net)$/i;
    const BLOG_HOST = /(^|\.)(medium\.com|substack\.com|dev\.to|hashnode\.dev|hashnode\.com|ghost\.io|bearblog\.dev|blogspot\.com|wordpress\.com|tumblr\.com|write\.as)$/i;
    const BLOG_WORDS = /^(?:(?:my|the|read(?: my| the)?|visit(?: my)?)\s+)?(?:blog|blogs|articles|writing|writings|posts|essays|journal)(?:\s+posts?)?$/i;
    const BLOG_PATH = /^\/(?:blog|blogs|posts|articles|writing|writings|essays)(?:\/|$)/i;
    const home = location.hostname.replace(/^www\./, "").toLowerCase();
    let best = null;
    for (const a of document.querySelectorAll("a[href]")) {
      let u;
      try {
        u = new URL(a.getAttribute("href"), location.href);
      } catch {
        continue;
      }
      if (!/^https?:$/.test(u.protocol)) continue;
      const host = u.hostname.replace(/^www\./, "").toLowerCase();
      if (SOCIAL.test(host)) continue;
      const label = (a.innerText || a.textContent || a.getAttribute("aria-label") || a.title || "").replace(/\s+/g, " ").trim();
      const same = host === home;
      // A link back to this page or the site's root ("Posts" to "/#posts") is a section of it, not a blog.
      if (same && (u.pathname.replace(/\/+$/, "") === "" || u.pathname.replace(/\/+$/, "") === location.pathname.replace(/\/+$/, ""))) continue;
      const blogHost = BLOG_HOST.test(host) || /^blog\./.test(host);
      const byWords = label.length <= 30 && BLOG_WORDS.test(label);
      const root = same && /^\/(?:blog|blogs|posts|articles|writing|writings|essays)\/?$/i.test(u.pathname);
      const byPath = same && BLOG_PATH.test(u.pathname);
      // The best first: named a blog, then the blog's own page, a blog host, then a post under /blog.
      const rank = byWords ? 0 : root ? 1 : blogHost ? 2 : byPath ? 3 : null;
      if (rank == null || (best && best.rank <= rank)) continue;
      u.hash = "";
      best = { rank, href: u.href, text: label.slice(0, 60) };
      if (rank === 0) break;
    }
    out.blog = best ? { href: best.href, text: best.text } : null;
  }
  return out;
}

// ---------------------------------------------------------------- pure rules

const round = (n, d = 0) => Math.round(n * 10 ** d) / 10 ** d;

/** The middle value of a list of numbers, or null. */
export function median(values) {
  const v = (Array.isArray(values) ? values : []).filter((x) => typeof x === "number" && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

/** The most common text size of a reading's sizes ([px, letters]), or null. */
export function bodySizeOf(sizes) {
  const best = (Array.isArray(sizes) ? sizes : []).filter(([px, w]) => Number(px) > 0 && Number(w) > 0).sort((a, b) => b[1] - a[1])[0];
  return best ? Number(best[0]) : null;
}

/** The most common line height (a multiple of the size) of the text at `px`, from a reading's lineHeights (["px|ratio", letters]), or null. */
export function lineHeightOf(lineHeights, px) {
  const at = (Array.isArray(lineHeights) ? lineHeights : [])
    .map(([k, w]) => [String(k).split("|").map(Number), Number(w)])
    .filter(([[size, ratio], w]) => size === px && ratio > 0 && w > 0)
    .sort((a, b) => b[1] - a[1])[0];
  return at ? at[0][1] : null;
}

/** Whether body text of `px` with line height `lh` is comfortable to read: 16 px or larger, line height 1.4 to 1.8 (when known). */
export const comfortable = (px, lh) => px >= BODY_MIN_PX && (lh == null || (lh >= LINE_HEIGHT_MIN && lh <= LINE_HEIGHT_MAX));

/** A reading that could not be made: { v, state: "not-measured", reason, at }. */
export const notMeasured = (reason, at = new Date()) => ({ v: WRITING_VERSION, state: "not-measured", reason: String(reason ?? "unknown").slice(0, 160), at: at.toISOString() });

/**
 * One capture's facts.writing from its raw readings (pure):
 *   page   readWritingPage's answer on the desktop page, or { error }
 *   phone  its answer on the phone view (phone: true), { error }, or null
 *          (no phone view)
 *   words  the facts' own count of the home page's words (facts.words)
 */
export function writingOf({ page, phone = null, words = null, at = new Date() }) {
  if (!page || page.error) return notMeasured(page?.error ?? "not read", at);
  const bodySize = bodySizeOf(page.sizes);
  const lh = bodySize == null ? null : lineHeightOf(page.lineHeights, bodySize);
  const paras = (Array.isArray(page.paragraphs) ? page.paragraphs : []).filter((n) => Number(n) > 0);
  const phoneOk = phone && !phone.error;
  const cpl = phoneOk ? median(phone.charsPerLine) : null;
  const all = phoneOk ? Number(phone.allWords) || 0 : 0;
  const blog = page.blog && typeof page.blog.href === "string" && /^https?:\/\//i.test(page.blog.href) ? { href: page.blog.href.slice(0, 300), text: String(page.blog.text ?? "").slice(0, 60) } : null;
  return {
    v: WRITING_VERSION,
    state: "measured",
    at: at.toISOString(),
    words: typeof words === "number" && Number.isFinite(words) ? words : null,
    paragraphs: paras.length,
    avgPara: paras.length ? Math.round(paras.reduce((a, b) => a + b, 0) / paras.length) : null,
    bodySize,
    lineHeight: lh == null ? null : round(lh, 2),
    bodyFrom: page.bodyFrom === "paragraphs" || page.bodyFrom === "all text" ? page.bodyFrom : null,
    charsPerLine: cpl == null ? null : Math.round(cpl),
    smallTextShare: phoneOk && all > 0 ? round(((Number(phone.smallWords) || 0) / all) * 100, 1) : null,
    blog,
    // Why the phone's part is missing, when it is.
    ...(phoneOk ? {} : { phone: phone?.error ? String(phone.error).slice(0, 160) : "no phone view" }),
    ...(page.partial || phone?.partial ? { partial: true } : {}),
  };
}

/**
 * The stored facts' writing reading with a new capture's: a measured reading
 * replaces the stored one; one that could not be measured keeps a stored
 * measured reading (with its own date), else stores why it could not.
 */
export function withWriting(stored, next) {
  const prev = stored && typeof stored === "object" && Number(stored.v) === WRITING_VERSION && stored.state === "measured" ? stored : null;
  if (next?.state === "measured" || !prev) return next ?? prev ?? null;
  return prev;
}

// ---------------------------------------------------------------- in the browser

/**
 * The writing reading of `page` as it is drawn now (readWritingPage), bounded:
 * the raw answer, or { error }. Never throws.
 * @param {import("playwright").Page} page
 * @param {{ phone?: boolean }} [opts]
 */
export async function readWriting(page, { phone = false } = {}) {
  try {
    return await within(page.evaluate(readWritingPage, { phone, nodesMax: NODES_MAX, budgetMs: WALK_BUDGET_MS, smallPx: SMALL_PX }), READ_LIMIT_MS, "reading the writing");
  } catch (e) {
    return { error: `the page could not be read (${String(e?.message ?? e).split("\n")[0].slice(0, 80)})` };
  }
}
