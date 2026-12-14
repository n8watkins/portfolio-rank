// The builder's three designs in a real (headless) Chromium, drawn from the
// synthetic fixtures (lib/builder/render.mjs): no horizontal scroll from 360px
// up, text no smaller than 12px, every link reachable by keyboard with a
// visible focus ring, and no request leaves the page. Needs no running site.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { chromium } from "playwright";
import { renderPortfolio } from "../lib/builder/render.mjs";
import { DESIGNS } from "../lib/builder/schema.mjs";

const fixture = (name) => JSON.parse(fs.readFileSync(new URL(`../lib/builder/fixtures/${name}.json`, import.meta.url), "utf8"));
const FIXTURES = { complete: fixture("complete"), sparse: fixture("sparse"), conflicting: fixture("conflicting") };
// A draft built to break layouts: very long words, links and emails.
FIXTURES.long = {
  profile: { name: "Maximiliana Bartholomew-Featherstonehaugh", headline: "Supercalifragilisticexpialidocious".repeat(3), summary: "x".repeat(300) },
  projects: [{ title: "a-very-long-repository-name-without-any-spaces-at-all-to-wrap", summary: "y".repeat(200), url: `https://example.org/${"z".repeat(200)}`, tags: ["t".repeat(39)], visible: true }],
  experience: [{ title: "Principal".repeat(8), org: "Org".repeat(30), start: "2020-01", end: "Present", visible: true }],
  contact: [{ kind: "email", value: `${"m".repeat(60)}@example.org`, visible: true }, { kind: "website", value: `https://${"w".repeat(50)}.example.org/${"p".repeat(80)}`, visible: true }],
  skills: ["s".repeat(39)],
};

let browser;
before(async () => {
  browser = await chromium.launch({ headless: true, args: ["--mute-audio"] });
});
after(async () => {
  await browser?.close();
});

for (const width of [360, 390, 768, 1280]) {
  test(`every design fits ${width}px with nothing outside the page`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    const requests = [];
    page.on("request", (r) => {
      if (!r.url().startsWith("data:") && r.url() !== "about:blank") requests.push(r.url());
    });
    try {
      for (const [name, f] of Object.entries(FIXTURES)) {
        for (const design of DESIGNS) {
          await page.setContent(renderPortfolio(f, design), { waitUntil: "load" });
          const m = await page.evaluate(() => {
            const doc = document.documentElement;
            const sizes = [...document.querySelectorAll("body *")].filter((el) => el.childNodes.length && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())).map((el) => parseFloat(getComputedStyle(el).fontSize));
            return { scroll: doc.scrollWidth, client: doc.clientWidth, minFont: Math.min(...sizes) };
          });
          assert.ok(m.scroll <= m.client, `${name}/${design} at ${width}px scrolls sideways: ${m.scroll} > ${m.client}`);
          assert.ok(m.minFont >= 12, `${name}/${design} at ${width}px has ${m.minFont}px text`);
        }
      }
      assert.deepEqual(requests, [], "the page fetched something");
    } finally {
      await page.close();
    }
  });
}

test("keyboard: the skip link comes first, every link gets a visible focus ring", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  try {
    for (const design of DESIGNS) {
      await page.setContent(renderPortfolio(FIXTURES.complete, design));
      const links = await page.locator("a").count();
      await page.keyboard.press("Tab");
      assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Skip to content", design);
      for (let i = 1; i < links; i++) {
        await page.keyboard.press("Tab");
        const ring = await page.evaluate(() => {
          const s = getComputedStyle(document.activeElement);
          return { tag: document.activeElement.tagName, outline: s.outlineStyle, width: parseFloat(s.outlineWidth) };
        });
        assert.equal(ring.tag, "A", `${design}: tab stop ${i}`);
        assert.ok(ring.outline !== "none" && ring.width >= 2, `${design}: tab stop ${i} has no focus ring`);
      }
    }
  } finally {
    await page.close();
  }
});
