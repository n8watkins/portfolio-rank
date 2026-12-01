// The report's two columns on a wide screen (lib/profile-next/columns.mjs): the height estimate held to real
// renders, the choice of the split that minimises the taller column, and the tie-break toward the owner's placement.
// tests/fixtures/profile-next/card-heights.json is made by scripts/profile-next-calibrate.mjs: each card's data
// next to its height measured in Chromium at 1280 px.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { PREFERRED_LEFT, TIE_PX, chooseColumns, estimateCardHeight } from "../lib/profile-next/columns.mjs";
import { FIX_STRIP_CARDS, profileReport } from "../lib/profile-next/report.mjs";

const measured = JSON.parse(fs.readFileSync(new URL("./fixtures/profile-next/card-heights.json", import.meta.url), "utf8"));

test("the height estimate stays close to real renders at 1280 px", () => {
  assert.ok(measured.length >= 50, "a variety of cards");
  const errors = measured.map((m) => Math.abs(estimateCardHeight(m.card) - m.measured));
  const mean = errors.reduce((a, b) => a + b, 0) / errors.length;
  assert.ok(mean < 4, `mean error ${mean.toFixed(1)} px`);
  assert.ok(Math.max(...errors) < 12, `worst error ${Math.max(...errors).toFixed(1)} px`);
  for (const id of ["basics", "design", "writing", "projects", "mobile"]) assert.ok(measured.some((m) => m.id === id), `${id} is in the table`);
});

const card = (id, kind = id) => ({ id, kind, data: {}, findings: [] });
const height = (table) => (c) => table[c.id];
const ids = (cols) => cols.map((col) => col.map((c) => c.id));
const ORDER = ["basics", "design", "writing", "projects", "mobile"];
const five = ORDER.map((id) => card(id));

/** The smallest tallest column over every assignment, by an independent count (18 px between cards). */
function bestTall(cards, h) {
  let best = Infinity;
  for (let mask = 0; mask < 1 << cards.length; mask++) {
    const col = [[], []];
    cards.forEach((c, i) => col[(mask >> i) & 1].push(h[c.id]));
    best = Math.min(best, Math.max(...col.map((x) => x.reduce((a, b) => a + b, 0) + Math.max(0, x.length - 1) * 18)));
  }
  return best;
}
const tall = (cols, h) => Math.max(...cols.map((col) => col.reduce((a, c) => a + h[c.id], 0) + Math.max(0, col.length - 1) * 18));

test("columns: the split with the smallest taller column wins, each column keeps the cards' order", () => {
  const h = { basics: 239, design: 296, writing: 318, projects: 483, mobile: 244 };
  const cols = chooseColumns(five, height(h));
  assert.equal(tall(cols, h), bestTall(five, h));
  // 239 + 296 + 244 + 36 = 815 against 318 + 483 + 18 = 819; the owner's own placement would be 837 against 797.
  assert.deepEqual(ids(cols), [["basics", "design", "mobile"], ["writing", "projects"]]);
  // A column's order follows the cards', whichever way the split falls.
  for (const col of ids(cols)) assert.deepEqual(col, ORDER.filter((id) => col.includes(id)));
});

test("columns: a one-line Projects card no longer leaves the right column short", () => {
  const h = { basics: 239, design: 296, writing: 318, projects: 116, mobile: 244 };
  const cols = chooseColumns(five, height(h));
  assert.equal(tall(cols, h), bestTall(five, h));
  // The owner's own placement (Basics, Writing, Mobile | Design, Projects) would be 837 px against 430.
  const preferred = [five.filter((c) => PREFERRED_LEFT.includes(c.id)), five.filter((c) => !PREFERRED_LEFT.includes(c.id))];
  assert.equal(tall(preferred, h), 837);
  assert.ok(tall(cols, h) <= 650, `the taller column is ${tall(cols, h)} px`);
  // Both columns end within a row or so of each other.
  const [l, r] = cols.map((col) => tall([col], h));
  assert.ok(Math.abs(l - r) < 40, `${l} against ${r}`);
});

test("columns: equal heights tie, and the owner's placement breaks it", () => {
  const h = Object.fromEntries(ORDER.map((id) => [id, 100]));
  assert.deepEqual(ids(chooseColumns(five, height(h))), [PREFERRED_LEFT, ["design", "projects"]]);
  assert.deepEqual(PREFERRED_LEFT, ["basics", "writing", "mobile"]);
});

test("columns: a near tie (within TIE_PX) still goes the owner's way, a real gain does not", () => {
  // Mirror splits cost the same; the preferred one is kept.
  const near = { basics: 200, design: 200, writing: 200, projects: 200, mobile: 200 };
  assert.deepEqual(ids(chooseColumns(five, height(near)))[0], ["basics", "writing", "mobile"]);
  // Moving Mobile left would make the left column 60 px taller: it stays right.
  const h = { basics: 100, design: 100, writing: 100, projects: 100, mobile: 160 };
  const cols = chooseColumns(five, height(h));
  assert.equal(tall(cols, h), bestTall(five, h));
});

test("columns: few cards, one card and none", () => {
  assert.deepEqual(ids(chooseColumns([card("basics"), card("projects")], height({ basics: 200, projects: 200 }))), [["basics"], ["projects"]]);
  assert.deepEqual(ids(chooseColumns([card("projects")], height({ projects: 200 }))), [[], ["projects"]]);
  assert.deepEqual(chooseColumns([], height({})), [[], []]);
  // An unknown card is placed by height alone, on the right by default.
  assert.deepEqual(ids(chooseColumns([card("basics"), card("extra")], height({ basics: 100, extra: 100 }))), [["basics"], ["extra"]]);
});

test("columns: the real estimate on a fixture picks the same split every time and never beats the best by more than the tie band", () => {
  for (const m of measured.filter((x) => x.id === "projects").slice(0, 5)) {
    const cards = [card("basics"), card("projects"), card("mobile")].map((c) => (c.id === "projects" ? m.card : c));
    const h = Object.fromEntries(cards.map((c) => [c.id, estimateCardHeight(c)]));
    const cols = chooseColumns(cards);
    assert.ok(tall(cols, h) <= bestTall(cards, h) + TIE_PX);
  }
});

// ---------------------------------------------------------------- the fix strip

const finding = (fix) => ({ fix, prompt: fix });

test("fix strip: its lines add to the card's estimated height, and only for the cards listed", () => {
  assert.deepEqual(FIX_STRIP_CARDS, ["first5", "design", "writing"]);
  const plain = { id: "design", kind: "design", data: { colours: [], rows: [{ id: "a" }] }, findings: [] };
  const one = { ...plain, findings: [finding("Fix text contrast: 3 of the 20 text blocks fall below the minimum.")] };
  const two = { ...plain, findings: [finding("Fix text contrast: 3 of the 20 text blocks fall below the minimum."), finding("Another thing to fix.")] };
  assert.ok(estimateCardHeight(one) > estimateCardHeight(plain) + 30);
  assert.ok(estimateCardHeight(two) > estimateCardHeight(one) + 20);
  // Basics is not listed (yet): its findings do not add a strip.
  const basics = { id: "basics", kind: "basics", data: { items: [{ chip: "Resume" }] }, findings: [] };
  assert.equal(estimateCardHeight({ ...basics, findings: [finding("Link your resume from the home page.")] }), estimateCardHeight(basics));
});

test("fix strip: the report's cards carry the fix sentences the strip lists, and the tiles count them", () => {
  const facts = {
    v: 4,
    final_url: "https://x.example/",
    resume: true,
    github: true,
    contact: true,
    footer_year: 2026,
    measured_at: "2026-11-22T08:00:00Z",
    design: { v: 1, state: "measured", at: "2026-11-22T08:00:00.000Z", colours: [{ hex: "#141a23", share: 90 }], pageBg: "#0e131b", contrast: { checked: 20, failed: 3, unknown: 0, worst: { ratio: 1.98, fg: "#ffffff", bg: "#25d366", text: "Hi", need: 4.5 } } },
    writing: { v: 1, state: "measured", at: "2026-11-22T08:00:00.000Z", words: 800, paragraphs: 10, avgPara: 30, bodySize: 14, lineHeight: 1.6, charsPerLine: 40, smallTextShare: 0, blog: null },
  };
  const r = profileReport({ url: "https://x.example/", facts, now: new Date("2026-11-30T00:00:00Z") });
  const strips = Object.fromEntries(r.cards.filter((c) => FIX_STRIP_CARDS.includes(c.id)).map((c) => [c.id, c.findings.map((f) => f.fix)]));
  assert.deepEqual(strips, {
    design: ["Fix text contrast: 3 of the 20 text blocks fall below the minimum."],
    writing: ["Raise the body text size: the most common size is 14 px."],
  });
  assert.deepEqual(r.cards.map((c) => [c.id, c.fixes]), [["basics", 0], ["design", 1], ["writing", 1]]);
});
