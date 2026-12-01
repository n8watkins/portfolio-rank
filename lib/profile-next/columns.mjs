// How the report's cards sit in two columns on a wide screen (760 px and up),
// chosen on the server so the taller column is as short as it can be: no card
// ends in a deep empty band, and the shorter column does not trail off.
//
// `estimateCardHeight` guesses how tall a card renders at the two-column width
// from its data alone (row counts, link rows with and without an address line,
// chip rows, fix-strip lines, the palette, the gauge block). The numbers in
// HEIGHT were fitted against real renders at 1280 px (tests/profile-next-columns
// .test.mjs keeps a table of cards with the heights measured in a browser, and
// holds the estimate to them). `chooseColumns` tries every assignment of the
// cards to the two columns and keeps the one with the smallest tallest column;
// among assignments that are as good within TIE_PX it keeps the one closest to
// the owner's preferred placement, so a near tie never flips the page around.
import { FIX_STRIP_CARDS } from "./report.mjs";

/** The owner's preferred placement: these cards on the left, any other on the right. */
export const PREFERRED_LEFT = ["basics", "writing", "mobile"];

/** Two assignments whose taller columns differ by less than this many px count as tied (the estimate's own error is about this size). */
export const TIE_PX = 16;

/** Pixel measurements of a card at the two-column width (about 540 px wide), from real renders. */
export const HEIGHT = {
  /** The card's own border, plus its head (icon and name). */
  head: 55,
  /** The body's padding top and bottom, and the gap between its parts. */
  bodyPad: 24,
  gap: 10,
  /** A row (a design, writing, or project row without an address line), and one with an address line under it. */
  row: 39,
  rowAddr: 58,
  /** The fix strip: its padding, a line, the gap between two fixes; characters per line at 13.5 px. */
  fixPad: 16,
  fixLine: 19,
  fixGap: 4,
  fixChars: 74,
  /** A line of a small note (13 px), and the characters that fit on one. */
  noteLine: 18,
  noteChars: 86,
  /** The palette strip with its percentages. */
  palette: 44,
  /** The chips of Basics: a chip row, the gap between rows, the width of a chip beyond its text, a character, the usable width. */
  chipRow: 32,
  chipGap: 8,
  chipExtra: 78,
  chipChar: 6.6,
  chipWidth: 535,
  chipSpace: 10,
  /** The Explain summary under the chips. */
  explain: 37,
  /** The links head of Projects (squares and count). */
  linksHead: 20,
  /** A link's name takes what its verdict word leaves of nameBox px (a character of the word is wordChar px, of the name nameChar px) and wraps (two lines at most), each extra line adding nameLine. */
  nameBox: 470,
  wordChar: 6.6,
  nameChar: 7.3,
  nameLine: 20,
  /** The speed ring's block, and the list beside it: a row, and its padding. */
  gauge: 107,
  scoreRow: 39,
  scoreListPad: 3,
};

/** How many lines `text` takes at `perLine` characters a line (at least one). */
const lines = (text, perLine) => Math.max(1, Math.ceil(String(text ?? "").length / perLine));

/** Basics: the rows of chips wrap in the card's width. */
function chipRows(items) {
  let rows = items.length ? 1 : 0;
  let used = 0;
  for (const i of items) {
    const w = HEIGHT.chipExtra + HEIGHT.chipChar * String(i.chip ?? "").length;
    if (!used) used = w;
    else if (used + HEIGHT.chipSpace + w > HEIGHT.chipWidth) {
      rows++;
      used = w;
    } else used += HEIGHT.chipSpace + w;
  }
  return rows;
}

/**
 * How tall a card renders at the two-column width, in px, from its data.
 * @param {{ id: string, kind: string, data: Record<string, any>, findings?: { fix: string }[], notice?: string | null }} card
 */
export function estimateCardHeight(card) {
  const H = HEIGHT;
  const data = card.data ?? {};
  const parts = [];
  if (FIX_STRIP_CARDS.includes(card.id) && card.findings?.length) {
    const n = card.findings.reduce((sum, f) => sum + lines(f.fix, H.fixChars), 0);
    parts.push(H.fixPad + n * H.fixLine + (card.findings.length - 1) * H.fixGap);
  }
  const rows = (list) => (list?.length ?? 0) * H.row;
  const note = (text) => lines(text, H.noteChars) * H.noteLine;
  if (card.kind === "basics") {
    const items = data.items ?? [];
    parts.push(chipRows(items) * H.chipRow + Math.max(0, chipRows(items) - 1) * H.chipGap);
    parts.push(H.explain);
  } else if (card.kind === "design") {
    if ((data.colours?.length ?? 0) > 0) parts.push(H.palette);
    parts.push(rows(data.rows));
  } else if (card.kind === "writing") {
    parts.push(rows(data.rows));
  } else if (card.kind === "projects") {
    const links = data.links;
    if (links) {
      parts.push(H.linksHead);
      for (const n of links.notes ?? []) parts.push(note(n));
      if (card.notice) parts.push(note(`${card.notice}. It is not counted as a fix, because enough project links load.`));
      if (links.rule) parts.push(note(`Passes at ${links.min} or more project links that load.`));
      if (links.items?.length) {
        const rowsH = links.items.map((l) => (l.name !== l.address ? H.rowAddr : H.row) + (Math.min(2, lines(l.name, (H.nameBox - H.wordChar * String(l.word ?? "").length) / H.nameChar)) - 1) * H.nameLine);
        parts.push(10 + rowsH.reduce((a, b) => a + b, 0));
      }
    }
    if (data.builtWith) parts.push(H.row);
  } else if (card.kind === "lighthouse") {
    parts.push(Math.max(H.gauge, (data.rows?.length ?? 0) * H.scoreRow + H.scoreListPad));
    parts.push(note("Google Lighthouse, 0 to 100; 90 and up is good. Run on 23 Nov 2026. Run this test yourself"));
  } else if (card.kind === "first5") {
    parts.push(note(data.caption));
    parts.push(H.row + (data.rows?.length ?? 0) * (H.row + 14));
    for (const n of data.notes ?? []) parts.push(note(n));
  }
  return H.head + H.bodyPad + parts.reduce((a, b) => a + b, 0) + Math.max(0, parts.length - 1) * H.gap;
}

/**
 * Splits `cards` (in the order they show) into [left, right]: every assignment
 * is tried (at most 2^n), the smallest tallest column wins, and among those
 * within TIE_PX of it the one with the fewest cards off their preferred side
 * (PREFERRED_LEFT) wins, then the smaller tallest column. Each column keeps the
 * cards' own order.
 * @template {{ id: string }} C
 * @param {C[]} cards
 * @param {(card: C) => number} [estimate]
 * @returns {[C[], C[]]}
 */
export function chooseColumns(cards, estimate = estimateCardHeight) {
  const n = cards.length;
  const heights = cards.map((c) => estimate(/** @type {any} */ (c)));
  const gap = 18;
  const wantLeft = cards.map((c) => PREFERRED_LEFT.includes(c.id));
  let best = null;
  const tried = [];
  for (let mask = 0; mask < 1 << n; mask++) {
    // Bit i set: card i goes right.
    let left = 0;
    let right = 0;
    let nl = 0;
    let nr = 0;
    let off = 0;
    for (let i = 0; i < n; i++) {
      const right_ = Boolean(mask & (1 << i));
      if (right_) {
        right += heights[i];
        nr++;
      } else {
        left += heights[i];
        nl++;
      }
      if (right_ === wantLeft[i]) off++;
    }
    const tall = Math.max(left + Math.max(0, nl - 1) * gap, right + Math.max(0, nr - 1) * gap);
    tried.push({ mask, tall, off });
  }
  const min = Math.min(...tried.map((t) => t.tall));
  for (const t of tried) {
    if (t.tall > min + TIE_PX) continue;
    if (!best || t.off < best.off || (t.off === best.off && t.tall < best.tall)) best = t;
  }
  const mask = best?.mask ?? 0;
  return [cards.filter((_, i) => !(mask & (1 << i))), cards.filter((_, i) => Boolean(mask & (1 << i)))];
}
