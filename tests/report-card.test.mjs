// The report download's page (lib/report-card.mjs, app/report/print): the
// profile as a report card to keep. It is drawn from what the profile shows
// (lib/profile-next/load.ts NextProfile, with its report made by
// lib/profile-next/report.mjs profileReport, as here), so it has the name and
// address, both pictures, the tier and its place (provisional under 5 counted
// votes), the code score and its band, people's votes, every way to improve
// with why it matters and its instruction to copy, every measured section, and
// the day it was measured; never an AI letter or AI notes. It looks like the
// site on screen and turns into paper when printed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { profileReport } from "../lib/profile-next/report.mjs";
import { SECTION_BODY, renderReportCard, tierLines } from "../lib/report-card.mjs";

const URL_ = "https://jane.dev";
const NOW = new Date("2026-12-13T12:00:00Z");
const AT = Date.parse("2026-12-11T09:30:00Z");

const timings = (lcp, scores) =>
  [
    ["largest-contentful-paint", "Largest Contentful Paint", `${(lcp / 1000).toFixed(1)} s`, lcp],
    ["first-contentful-paint", "First Contentful Paint", "1.8 s", 1800],
    ["total-blocking-time", "Total Blocking Time", "180 ms", 180],
    ["cumulative-layout-shift", "Cumulative Layout Shift", "0.01", 0.01],
    ["speed-index", "Speed Index", "3.6 s", 3600],
  ].map(([id, label, value, numeric], i) => ({ id, label, value, score: scores[i], numeric }));

/** A rich site's saved checks, as the profile reads them. */
const richReport = () =>
  profileReport({
    url: URL_,
    now: NOW,
    inspect: { ok: true, finalUrl: URL_, https: true, customDomain: true, description: "A developer.", ogImage: "https://jane.dev/og.png", ogImageLoads: true, githubUrl: "https://github.com/jane", linkedinUrl: "https://www.linkedin.com/in/jane/", hasResume: true, hasContact: true, copyrightYear: 2026 },
    inspectAt: AT,
    facts: {
      v: 4,
      final_url: URL_,
      own_domain: true,
      resume: true,
      github: true,
      contact: true,
      footer_year: 2026,
      builder: "Astro",
      project_links: {
        checked: 3,
        ok: 2,
        broken: 1,
        blocked: 0,
        items: [
          { url: "https://a.example.dev/", name: "Chess engine", kind: "outbound", verdict: "ok" },
          { url: "https://b.example.dev/", name: "Weather", kind: "outbound", verdict: "ok" },
          { url: "https://c.example.dev/", name: "Old demo", kind: "outbound", verdict: "broken" },
        ],
      },
      measured_at: "2026-12-11T08:00:00Z",
    },
    psi: { ok: true, strategy: "mobile", scores: { performance: 61, accessibility: 96, seo: 100, "best-practices": 100 }, metrics: timings(3900, [0.5, 0.88, 0.86, 1, 0.86]), fixes: [{ id: "render-blocking-insight", title: "Render blocking", tip: "Inline the critical CSS.", category: "performance", savings: "Est savings of 300 ms" }], weight: { bytes: 900_000, requests: 30 } },
    psiAt: AT,
    psiDesktop: { ok: true, strategy: "desktop", scores: { performance: 97, accessibility: 96, seo: 100, "best-practices": 100 }, metrics: timings(900, [0.97, 0.99, 1, 1, 0.98]), fixes: [], weight: { bytes: 900_000, requests: 30 } },
    psiDesktopAt: AT,
  });

/** What loadNextProfile returns for a site: the profile, its tier and votes, its code score, pictures and report. */
const profile = (over = {}) => ({
  p: { url: URL_, visitUrl: URL_, path: `/p/${encodeURIComponent(URL_)}`, name: "Jane <Doe>", tagline: "Frontend engineer", domain: "jane.dev", hideGrade: false, listed: { name: "Jane", url: URL_ } },
  tier: { letter: "A", tier: "A", word: "Strong", votes: 14, elo: 1612, seeded: true, tiersShown: true, inFaceoffs: true },
  code: { points: "91.9", max: 100, tier: { tier: "A", letter: "A", band: { id: "top10", label: "Top 10%" }, of: 2086 } },
  shots: { desktop: { src: "/shots/k/hero.jpg", width: 1440, height: 900, tall: false }, phone: { src: "/shots/k/mobile.jpg", width: 390, height: 844, tall: false }, thumb: "/shots/k/hero.jpg" },
  socials: { github: "https://github.com/jane", linkedin: "https://www.linkedin.com/in/jane/", x: null },
  own: { image: "https://jane.dev/og.png", title: "Jane" },
  report: richReport(),
  claim: { can: "", steps: "" },
  recheck: false,
  hiddenByOwner: false,
  ...over,
});

const draw = (d, more = {}) => renderReportCard({ d, place: null, provisionalBelow: 5, votesNote: "Only people's votes move a place.", baseElo: 1500, siteUrl: "https://portfoliorank.dev", now: NOW, ...more });
const count = (text, part) => text.split(part).length - 1;

test("the report card has everything the profile shows: who, pictures, standing, ways, sections, when", () => {
  const d = profile();
  const html = draw(d);
  // Who and where, escaped.
  assert.ok(html.includes("Jane &lt;Doe&gt;") && !html.includes("Jane <Doe>"), "the name, escaped");
  assert.ok(html.includes("Frontend engineer") && html.includes(">jane.dev<"));
  // Both pictures.
  assert.ok(html.includes('src="/shots/k/hero.jpg"') && html.includes('src="/shots/k/mobile.jpg"'));
  // The standing: tier, code score and its band, people's votes with the ELO.
  assert.ok(html.includes('data-stat="tier"') && html.includes("Strong"));
  assert.ok(html.includes("91.9") && html.includes("Top 10%") && html.includes("of 2,086"));
  assert.ok(html.includes('data-stat="votes"') && html.includes("14 <span>votes so far</span>") && html.includes("ELO 1,612"));
  assert.ok(html.includes("Only people&#39;s votes move a place."));
  // The links: GitHub and LinkedIn.
  assert.ok(html.includes('href="https://github.com/jane"') && html.includes('href="https://www.linkedin.com/in/jane/"'));
  // Every way, with why it matters and its own instruction, each said once; and all of them as one prompt.
  const { ways, sections, prompt, checkedOn } = d.report;
  assert.ok(ways.length >= 2, "the rich site has things to fix");
  for (const [i, w] of ways.entries()) {
    assert.equal(count(html, `data-way="${w.id}"`), 1, w.id);
    assert.ok(html.includes(`<p id="prompt-${i + 1}">`), "an instruction to copy");
    const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
    assert.ok(html.includes(esc(w.detail)) && html.includes(esc(w.prompt)), `${w.id}: why and instruction`);
  }
  assert.ok(html.includes(`${ways.length} ways to improve`) && html.includes(`data-copy="all-prompt"`));
  assert.ok(html.includes(prompt.slice(0, 40).replace(/'/g, "&#39;")), "the whole prompt, to copy at once");
  // Every section, with its verdict.
  for (const s of sections) assert.equal(count(html, `data-section="${s.id}"`), 1, s.id);
  assert.ok(html.includes('data-device="mobile"') && html.includes('data-device="desktop"'), "both Lighthouse devices, not tabs");
  assert.ok(html.includes("Chess engine") && html.includes("Built with"));
  // When it was measured.
  assert.ok(checkedOn && html.includes(`Measured ${checkedOn}`));
  // Never an AI letter or notes.
  assert.ok(!/Gemini|AI grade|AI judge/i.test(html), "no AI report");
  assert.ok(html.includes("No AI wrote any of this."));
});

test("on screen it looks like the site; printed it is a paper layout, saved as a PDF by the browser", () => {
  const html = draw(profile());
  assert.ok(html.includes("--bg:#070709") && html.includes("--accent:#fbbf24"), "the site's colours");
  assert.ok(html.includes("@media print") && html.includes("@page") && html.includes("--bg:#fff"), "paper: white");
  assert.ok(/@media print\{[\s\S]*\.top,\.copy,[^{]*\{display:none!important\}/.test(html), "no navigation or buttons on paper");
  assert.ok(html.includes("break-inside:avoid"), "cards are not split across pages");
  assert.ok(html.includes('class="btn btn-gold print"') && html.includes('<script src="/report-print.js" defer></script>'), "Save as PDF is the browser's print");
  assert.ok(!/\son[a-z]+=/i.test(html), "no inline handlers (the CSP allows none)");
  assert.ok(html.includes('<meta name="robots" content="noindex">'));
});

test("a sparse site: only what was measured, no empty placeholders", () => {
  const report = profileReport({ url: URL_, now: NOW, facts: { v: 4, final_url: URL_, own_domain: true, resume: false, github: false, contact: true, footer_year: 2023, project_links: { checked: 1, ok: 1, broken: 0, blocked: 0 }, measured_at: "2026-12-09T08:00:00Z" } });
  const d = profile({
    report,
    code: { points: "48", max: 100, tier: null },
    shots: { desktop: { src: "/shots/s/hero.jpg", width: 1440, height: 900, tall: false }, phone: null, thumb: "/shots/s/hero.jpg" },
    socials: { github: null, linkedin: null, x: null },
    tier: { letter: "B", tier: "B", word: "Solid", votes: 2, elo: 1488, seeded: true, tiersShown: true, inFaceoffs: true },
  });
  const html = draw(d);
  assert.ok(html.includes('class="shots shots-desk"') && !html.includes("on a phone"), "no phone picture when there is none");
  assert.ok(!html.includes('data-section="speed"') && !html.includes('data-section="design"'), "unmeasured sections are left out");
  assert.ok(!html.includes('class="links"'), "no links row without GitHub or LinkedIn");
  assert.ok(html.includes("data-provisional") && html.includes("Provisional until 5 people&#39;s votes have counted."), "2 votes: provisional");
});

test("the tier and its place: shown with tiers on, provisional under the threshold, a top percentage when the ranking states it", () => {
  const t = { tier: "A", votes: 4, seeded: false };
  assert.deepEqual(tierLines({ tier: t, place: { top: 12, of: 2086 }, provisionalBelow: 5 }), {
    place: "Top 12% of 2,086 ranked portfolios",
    provisional: true,
    text: "Placed by people's votes in face-offs; they move it from here. Provisional until 5 people's votes have counted.",
  });
  assert.equal(tierLines({ tier: { ...t, votes: 5 }, place: null, provisionalBelow: 5 }).provisional, false);
  assert.equal(tierLines({ tier: { ...t, tier: null }, place: null, provisionalBelow: 5 }), null, "no tier (tiers off): nothing");
  // With tiers off the page shows the ELO and the votes, as today's profile does.
  const html = draw(profile({ tier: { letter: null, tier: null, word: null, votes: 3, elo: 1530, seeded: false, tiersShown: false, inFaceoffs: true } }));
  assert.ok(html.includes('<p class="k">ELO</p><p class="v">1530</p>') && !html.includes("data-provisional"));
  // The stored tier then sits beside the code score, with its band.
  assert.ok(html.includes('class="badge badge-sm badge-a"') && html.includes("Top 10%"));
  // A place the ranking states.
  assert.ok(draw(profile(), { place: { top: 12, of: 2086 } }).includes("Top 12% of 2,086 ranked portfolios"));
});

test("a ranked site whose letter is not shown in public reads as ranked: its ELO here, its tier beside the code score", () => {
  const below = { letter: null, tier: null, word: null, votes: 0, elo: 1079, seeded: true, tiersShown: true, ranked: true, inFaceoffs: true };
  const code = { points: "31", max: 100, tier: { tier: "C", letter: "C", band: { id: "bottom25", label: "Bottom 25%" }, of: 2086 } };
  /** The report card, and its tier box alone. */
  const card = (tier) => {
    const html = draw(profile({ tier, code }), { place: { top: 90, of: 2086 } });
    return { html, box: html.slice(html.indexOf('data-stat="tier"'), html.indexOf('data-stat="code"')) };
  };
  const ranked = card(below);
  assert.ok(ranked.box.includes('<p class="k">ELO</p><p class="v">1079</p>') && ranked.box.includes("data-provisional"), ranked.box);
  assert.ok(ranked.box.includes("Started here from the code measurements; people&#39;s votes move it from here."), ranked.box);
  assert.doesNotMatch(ranked.box, /Not ranked yet|No tier yet|Every site starts at|Top 90%/);
  assert.ok(ranked.html.includes('class="badge badge-sm badge-c"') && ranked.html.includes("Bottom 25%"), "the tier and its band, beside the code score");
  // A listed site with no place yet still says so.
  const waiting = card({ ...below, elo: 1500, ranked: false });
  assert.ok(waiting.box.includes('<p class="k">Tier</p><p class="v">No tier yet</p>') && waiting.box.includes("Not ranked yet. Its place will come from the code checks of its page;"), waiting.box);
  assert.ok(!waiting.box.includes("data-provisional"));
});

test("a hidden grade shows no report, and nothing unsafe reaches the page", () => {
  const hidden = draw(profile({ p: { ...profile().p, hideGrade: true }, report: null, code: null }));
  assert.ok(hidden.includes("The owner of this portfolio chose to hide its report.") && !hidden.includes("ways to improve") && !hidden.includes('data-stat="code"'));
  assert.ok(!draw(profile()).includes("data-hidden-grade"), "a shown grade has no private note");
  // The verified owner's own download (loadNextProfile(url, true)): the full report, marked as theirs alone.
  const own = draw(profile({ hiddenByOwner: true }));
  assert.ok(own.includes("data-hidden-grade") && own.includes("Only you can see this report"));
  assert.ok(own.includes("ways to improve") && own.includes('data-stat="code"') && own.includes('data-section="speed"'), "the owner's hidden grade: the full report");
  const bad = draw(profile({ socials: { github: "javascript:alert(1)", linkedin: null, x: null }, shots: { desktop: { src: "javascript:x", width: 1, height: 1, tall: false }, phone: null, thumb: "" } }));
  assert.ok(!bad.includes("javascript:"), "only web addresses are linked or shown");
});

test("every section kind the profile draws has a body here; an unknown kind still shows its name and ways", () => {
  assert.deepEqual(Object.keys(SECTION_BODY).sort(), ["basics", "design", "first5", "projects", "speed"]);
  const report = { ...richReport() };
  report.sections = [...report.sections, { id: "writing", name: "Writing", kind: "writing", data: {}, fixes: 1 }];
  report.ways = [...report.ways, { id: "writing-long", section: "writing", title: "Shorten the paragraphs", detail: "Long paragraphs are skipped.", prompt: "Shorten them." }];
  const html = draw(profile({ report }));
  assert.ok(html.includes('data-section="writing"') && html.includes("Shorten the paragraphs: Long paragraphs are skipped."));
});

test("a card with no ways to improve and savings under Speed says both without contradicting itself", () => {
  const good = { performance: 97, accessibility: 100, seo: 100, "best-practices": 100 };
  const scan = (fixes) => profileReport({ url: URL_, now: NOW, psi: { ok: true, strategy: "mobile", scores: good, metrics: [], fixes, weight: { bytes: 900_000, requests: 30 } }, psiAt: AT });
  const plain = draw(profile({ report: scan([]) }));
  assert.ok(plain.includes('class="none">Nothing to improve</h2>'));
  const html = draw(profile({ report: scan([{ id: "image-delivery-insight", title: "Images", tip: "Resize them.", category: "performance", savings: "Est savings of 499 KiB" }]) }));
  assert.ok(html.includes("What slows it down"), "the savings are listed");
  assert.ok(html.includes('class="none">Nothing you need to fix</h2>') && !html.includes("Nothing to improve"));
  assert.ok(html.includes("Speed, below, lists extra things you could do if you like."));
});

test("a card for a site not ranked yet says a person looks first, not that it will be graded", () => {
  const card = (added) => draw(profile({ tier: { inFaceoffs: false, tiersShown: true }, added }));
  for (const [added, says] of [
    [null, "It gets a rank only after a person has looked at it."],
    [{ review: "waiting" }, "It gets a rank only after a person has looked at it."],
    [{ review: "approved" }, "A person has looked at it. It joins the face-offs with the next daily list update."],
    [{ review: "declined" }, "It was not added to the face-offs."],
  ]) {
    const html = card(added);
    assert.ok(html.includes("Not ranked yet") && html.includes(says), says);
    assert.doesNotMatch(html, /graded\.<\/p>/);
  }
});
