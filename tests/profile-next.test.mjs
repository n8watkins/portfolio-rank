// The profile (app/p/[slug], components/profile-next): its report and prompt
// (lib/profile-next/report.mjs), what its claim card says
// (lib/profile-next/claim-copy.mjs), the bands its place is said in
// (lib/profile-next/rank-band.mjs), and that it is the one profile, with no
// launch switch and no second page.
//
// Only measured facts become sections, nothing unmeasured shows as a
// placeholder, the product's own rules and counting are used (project links,
// the footer year), dates are when the results were saved, every
// recommendation is said once ("Ways to improve": a short command with no
// full stop, then one full sentence), whatever a section draws in red is one
// of its recommendations, failures come first, and the prompt is made from
// exactly the recommendations, the same way every time (no model).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { HEAVY_BYTES, HEAVY_REQUESTS, MAIN_BY_MS, conditionChips, dayOf, failuresFirst, fixPrompt, metricState, pageSpeedUrl, profileReport, scoreState, shareImageUrl } from "../lib/profile-next/report.mjs";
import { fixPrompt as promptAlone } from "../lib/profile-next/prompt.mjs";
import { claimCopy, claimIntro } from "../lib/profile-next/claim-copy.mjs";
import { claimsEnabled, codeClaimsEnabled } from "../lib/claims/flag.mjs";
import { RANK_BANDS, rankBand } from "../lib/profile-next/rank-band.mjs";
import { MIN_PROJECT_LINKS, projectLinksPass } from "../pipeline/facts.mjs";
import { STALE_FOOTER_YEARS } from "../pipeline/rubric.mjs";
import { makeReading, withReading } from "../pipeline/cookie-check.mjs";
import { methodSentence } from "../lib/psi-runs.mjs";
import { noWaysWords } from "../lib/profile-next/report.mjs";

const cookieFixtures = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "fixtures", "cookie-check", "readings.json"), "utf8"));
/** The stored cookie reading of one fixture case (tests/fixtures/cookie-check/readings.json), as facts.privacy. */
const privacy = (name) => withReading(null, makeReading({ ...cookieFixtures[name], at: new Date("2026-11-25T12:00:00Z") }));

const NOW = new Date("2026-11-25T12:00:00Z");
const URL_ = "https://jane.dev/";
// When the rows were saved (the cache table's `at`): the saved values carry no time of their own.
const INSPECT_AT = Date.parse("2026-11-20T10:00:00Z");
const PSI_AT = Date.parse("2026-11-23T09:30:00Z");

const inspect = (over = {}) => ({
  ok: true,
  finalUrl: "https://jane.dev/",
  https: true,
  customDomain: true,
  description: "Jane builds things.",
  ogImage: "https://jane.dev/og.png",
  ogImageLoads: true,
  githubUrl: "https://github.com/jane",
  hasResume: true,
  hasContact: true,
  copyrightYear: 2026,
  ...over,
});
const facts = (over = {}) => ({
  v: 4,
  final_url: "https://jane.dev/",
  own_domain: true,
  resume: true,
  github: true,
  contact: true,
  footer_year: 2026,
  builder: null,
  project_links: { checked: 5, ok: 5, broken: 0, blocked: 0 },
  measured_at: "2026-11-22T08:00:00Z",
  ...over,
});
const GOOD = { performance: 97, accessibility: 100, "best-practices": 96, seo: 100 };
const psi = (scores, over = {}) => ({ ok: true, scores, ...over });
const run = (over = {}) => profileReport({ url: URL_, inspectAt: INSPECT_AT, psiAt: PSI_AT, psiDesktopAt: PSI_AT, now: NOW, ...over });

const sec = (r, id) => r.sections.find((c) => c.id === id);
const tile = (r, id) => sec(r, "basics").data.tiles.find((i) => i.id === id);
const way = (r, id) => r.ways.find((w) => w.id === id);

/** The copy rule of "Ways to improve": the bold line is a short command with no full stop; the line under it is one full sentence. */
function assertWayCopy(w) {
  assert.match(w.title, /^[A-Z]/, `"${w.title}" starts with a capital`);
  assert.ok(!/[.:!?]$/.test(w.title), `"${w.title}" has no full stop`);
  assert.ok(!w.title.includes(": "), `"${w.title}" is one command`);
  assert.match(w.detail, /^[A-Z0-9“]/, `"${w.detail}" starts with a capital`);
  assert.match(w.detail, /\.$/, `"${w.detail}" ends with a full stop`);
}

test("a site with everything in place: three sections, all good, no ways to improve", () => {
  const r = run({ inspect: inspect(), facts: facts(), psi: psi(GOOD) });
  assert.deepEqual(r.sections.map((c) => [c.id, c.name, c.fixes]), [["basics", "Basics", 0], ["projects", "Projects", 0], ["speed", "Speed", 0]]);
  assert.deepEqual(r.ways, []);
  assert.equal(r.checkedOn, "23 Nov 2026", "the newest saved measurement shown");
  assert.match(r.prompt, /Nothing was found to fix\.$/);
  // GitHub is a button in the hero when found, so Basics has a tile for it only when it is missing.
  assert.equal(tile(r, "github"), undefined);
  assert.deepEqual(sec(r, "basics").data.tiles.map((i) => [i.id, i.label, i.st]), [
    ["resume", "Resume", "yes"],
    ["contact", "Contact", "yes"],
    ["desc", "Search text", "yes"],
    ["domain", "Own domain", "yes"],
    ["year", "Footer 2026", "yes"],
  ]);
  // The share image is one card with the picture in it, not a tile.
  assert.deepEqual(sec(r, "basics").data.share, { st: "yes", image: "https://jane.dev/og.png", text: "What chat and social apps show when someone posts jane.dev." });
});

test("the sections are First five seconds, Basics, Projects, Speed, Design; Writing is gone and the page's language is never checked", () => {
  const design = { state: "measured", at: "2026-11-24T06:00:00.000Z", colours: [{ hex: "#ffffff", share: 90 }], pageBg: "#ffffff", followsSystem: false };
  const writing = { state: "measured", at: "2026-11-24T06:00:00.000Z", words: 9000, paragraphs: 80, avgPara: 90, bodySize: 11, lineHeight: 1.1, charsPerLine: 90, smallTextShare: 60 };
  const langFix = { id: "html-has-lang", title: "The page doesn't say its language", tip: "Add lang.", category: "accessibility" };
  const r = run({ inspect: inspect(), facts: { ...facts(), first_five: PRARIT, design, writing }, psi: psi(GOOD, { fixes: [langFix] }) });
  assert.deepEqual(r.sections.map((c) => c.id), ["first5", "basics", "projects", "speed", "design"]);
  assert.deepEqual(r.ways, [], "a long home page in small text is no recommendation any more");
  const all = JSON.stringify(r);
  for (const gone of ["Writing", "words", "Body text", "paragraph", "language", "lang"]) assert.ok(!all.includes(gone), `no "${gone}"`);
});

test("dates are when the results were saved (the cache row's at), or the run's own time, never a made-up one", () => {
  const r = run({ inspect: inspect({ measuredAt: "2030-01-01T00:00:00Z" }), psi: psi({ performance: 97 }), facts: null });
  assert.equal(sec(r, "speed").data.devices[0].method, "One Lighthouse run on 23 Nov 2026.");
  assert.equal(r.checkedOn, "23 Nov 2026");
  // A result that says when it ran keeps its own day, and says how many runs were averaged (lib/psi-runs.mjs methodSentence).
  const two = psi({ performance: 97 }, { runs: 2, runsAttempted: 2, runScores: [96, 98], ranAt: "2026-11-24T03:00:00.000Z" });
  const averaged = run({ psi: two });
  assert.equal(sec(averaged, "speed").data.devices[0].method, `${methodSentence(two)}.`);
  assert.equal(sec(averaged, "speed").data.devices[0].method, "Two Lighthouse runs on 24 Nov 2026, averaged.");
  assert.equal(averaged.checkedOn, "24 Nov 2026");
  // Without a saved time there is no date.
  const none = profileReport({ url: URL_, psi: psi({ performance: 97 }), now: NOW });
  assert.equal(sec(none, "speed").data.devices[0].method, "One Lighthouse run.");
  assert.equal(none.checkedOn, null);
});

test("what is not measured is left out, never a placeholder; a section with nothing measured is left out", () => {
  // No polish check, no capture, no Lighthouse: no report at all.
  assert.deepEqual(run().sections, []);
  assert.equal(run().checkedOn, null);
  // A failed Lighthouse run and a failed polish check count as not measured, and their dates are not used.
  const unread = facts();
  delete unread.footer_year;
  const r = run({ inspect: { ok: false, error: "unreachable" }, facts: unread, psi: { ok: false, error: "timeout" } });
  assert.deepEqual(r.sections.map((c) => c.id), ["basics", "projects"]);
  assert.equal(r.checkedOn, "22 Nov 2026", "the facts' own time");
  // From the capture alone: resume, contact and the domain; no share image or description (only the polish check
  // reads them), and no footer year (never read).
  assert.deepEqual(sec(r, "basics").data.tiles.map((i) => i.id), ["resume", "contact", "domain"]);
  assert.equal(sec(r, "basics").data.share, null);
  // A footer read with no year in it is measured: "not shown", which is not a fault.
  const noYear = run({ facts: facts({ footer_year: null }) });
  assert.deepEqual([tile(noYear, "year").label, tile(noYear, "year").st, sec(noYear, "basics").fixes], ["Footer year not shown", "info", 0]);
  // Without project links or a builder, no Projects section.
  assert.equal(sec(run({ inspect: inspect(), facts: facts({ project_links: null }) }), "projects"), undefined);
  // "Built with" only when a builder was recognised.
  assert.equal(sec(run({ facts: facts() }), "projects").data.builtWith, null);
  assert.equal(sec(run({ facts: facts({ builder: "Framer" }) }), "projects").data.builtWith, "Framer");
});

test("the footer year follows the rubric's rule (STALE_FOOTER_YEARS), not a second cutoff", () => {
  const year = NOW.getUTCFullYear();
  const at = (y) => tile(run({ facts: facts({ footer_year: y }) }), "year").st;
  assert.equal(at(year - STALE_FOOTER_YEARS), "yes", "exactly the limit is fresh");
  assert.equal(at(year - STALE_FOOTER_YEARS - 1), "no");
});

test("ways to improve: each thing that falls short is said once, in the sections' order, a command and a sentence", () => {
  const r = run({
    inspect: inspect({ ogImage: null, ogImageLoads: false, description: "", customDomain: false, finalUrl: "https://jane.vercel.app/" }),
    facts: facts({ github: false, resume: false, contact: false, footer_year: 2021, final_url: "https://jane.vercel.app/", project_links: { checked: 0, ok: 0, broken: 0, blocked: 0 } }),
    psi: psi({ performance: 61, accessibility: 75, "best-practices": 81, seo: 92 }),
  });
  assert.deepEqual(r.ways.map((w) => [w.section, w.title]), [
    ["basics", "Link your GitHub profile from the home page"],
    ["basics", "Link your resume from the home page"],
    ["basics", "Add a way to reach you"],
    ["basics", "Add a share image"],
    ["basics", "Add a search description"],
    ["basics", "Move the site to a domain of your own"],
    ["basics", "Update the footer year"],
    ["projects", "Link at least 2 projects"],
    ["speed", "Raise your Lighthouse scores on mobile"],
  ]);
  for (const w of r.ways) assertWayCopy(w);
  assert.equal(new Set(r.ways.map((w) => w.id)).size, r.ways.length, "each has its own id");
  // A section's pill counts its ways; Lighthouse's low scores are one card that counts each score.
  assert.deepEqual(r.sections.map((c) => [c.id, c.fixes]), [["basics", 7], ["projects", 1], ["speed", 3]]);
  const lighthouse = way(r, "lighthouse");
  assert.deepEqual(lighthouse.scores, [
    { label: "Speed", value: 61, st: "warn" },
    { label: "Accessibility", value: 75, st: "warn" },
    { label: "Best practices", value: 81, st: "warn" },
  ]);
  assert.equal(lighthouse.count, 3);
  assert.equal(lighthouse.detail, "90 and up is good.");
  // Failures first in Basics: every failing tile before the first passing one.
  const states = sec(r, "basics").data.tiles.map((t) => t.st);
  assert.deepEqual(states, [...states].sort((a, b) => ["no", "warn", "info", "yes"].indexOf(a) - ["no", "warn", "info", "yes"].indexOf(b)));
  assert.equal(states[0], "no");
  // The missing share image leads its section as a failing card with no picture.
  assert.deepEqual(sec(r, "basics").data.share, { st: "no", image: null, text: "None set." });
  // A share image that is named but does not load is its own fix.
  const named = run({ inspect: inspect({ ogImageLoads: false }) });
  assert.deepEqual([way(named, "share").title, way(named, "share").detail], ["Fix the share image", "The page names one, but it does not load, so a posted link shows no picture."]);
  assert.equal(sec(named, "basics").data.share.image, null, "never a picture that does not load");
  // Not served over HTTPS is the fix before the domain.
  const plain = run({ inspect: inspect({ https: false }) });
  assert.deepEqual([way(plain, "https").title, tile(plain, "domain").label], ["Serve the site over HTTPS", "Not secure"]);
  // A share image at an http address is never drawn.
  assert.equal(sec(run({ inspect: inspect({ ogImage: "http://jane.dev/og.png" }) }), "basics").data.share.image, null);
  // A relative og:image ("/meta.png", as juliacodes.com writes it) is resolved against the page it was read on.
  assert.equal(sec(run({ inspect: inspect({ ogImage: "/meta.png", finalUrl: "https://www.juliacodes.com/" }) }), "basics").data.share.image, "https://www.juliacodes.com/meta.png");
});

test("shareImageUrl resolves relative addresses and keeps only https", () => {
  assert.equal(shareImageUrl("/meta.png", "https://www.juliacodes.com/"), "https://www.juliacodes.com/meta.png");
  assert.equal(shareImageUrl("og.png", "https://jane.dev/about/"), "https://jane.dev/about/og.png");
  assert.equal(shareImageUrl("https://cdn.jane.dev/og.png", "https://jane.dev/"), "https://cdn.jane.dev/og.png");
  assert.equal(shareImageUrl("/meta.png", "http://jane.dev/"), null);
  assert.equal(shareImageUrl("http://jane.dev/og.png", "https://jane.dev/"), null);
  assert.equal(shareImageUrl("/meta.png", null), null);
  assert.equal(shareImageUrl("", "https://jane.dev/"), null);
  assert.equal(shareImageUrl(null, "https://jane.dev/"), null);
});

test("failuresFirst: failures, then what needs a look, then information, then passes, each group in its own order", () => {
  const items = [{ id: 1, st: "yes" }, { id: 2, st: "info" }, { id: 3, st: "no" }, { id: 4, st: "warn" }, { id: 5, st: "no" }, { id: 6, st: "yes" }];
  assert.deepEqual(failuresFirst(items).map((i) => i.id), [3, 5, 4, 2, 1, 6]);
});

test("the prompt is deterministic: the same ways give the same text, numbered, with what done looks like", () => {
  const input = { inspect: inspect({ ogImage: null, ogImageLoads: false }), facts: facts({ resume: false, project_links: { checked: 0, ok: 0, broken: 0, blocked: 0, not_counted: 2 } }), psi: psi({ ...GOOD, performance: 61 }) };
  const a = run(input);
  assert.equal(a.prompt, run(input).prompt);
  assert.equal(a.url, URL_);
  const items = a.prompt.split("\n\n").slice(1);
  assert.equal(items.length, a.ways.length);
  assert.match(a.prompt, /^My portfolio at https:\/\/jane\.dev was checked on 23 Nov 2026\. Please make the changes below in its code\./);
  assert.match(items[0], /^1\. Link my resume\. .* Done when a link whose text or address says resume or CV is on the home page\.$/);
  assert.match(items[2], /^3\. Link my projects\. No project links were found in a projects section on the home page and its projects page \(2 other links on the page were not counted, as they are not in a projects section\)\. .* Done when at least 2 project links load\.$/);
  assert.match(items[3], /^4\. Raise my Lighthouse scores on mobile\. Speed is 61 of 100; 90 and up is good\. Run Lighthouse on mobile \(https:\/\/pagespeed\.web\.dev\/analysis\?url=https%3A%2F%2Fjane\.dev%2F&form_factor=mobile\) and fix what it lists, the largest first\. Done when each score is 90 or more\.$/);
  // The page builds the prompt of the ticked ways with the same function, which has no imports of its own.
  assert.equal(fixPrompt, promptAlone);
  assert.equal(promptAlone({ url: a.url, checkedOn: a.checkedOn, items: a.ways.map((w) => w.prompt) }), a.prompt);
  assert.equal(promptAlone({ url: a.url, checkedOn: a.checkedOn, items: [a.ways[1].prompt] }).split("\n\n").length, 2);
  assert.ok(!/^import /m.test(fs.readFileSync(path.join(import.meta.dirname, "..", "lib", "profile-next", "prompt.mjs"), "utf8")), "prompt.mjs imports nothing");
});

// ---------------------------------------------------------------- Projects

const LINK_ITEMS = [
  { url: "https://chess.example.dev/", name: "Chess engine", kind: "outbound", verdict: "ok" },
  { url: "https://github.com/jane/gone", name: null, kind: "outbound", verdict: "broken" },
  { url: "https://shop.example.dev/", name: "Shop", kind: "outbound", verdict: "blocked" },
  { url: "https://jane.dev/work/atlas", name: "Atlas", kind: "own page", verdict: "own_unverified" },
  { url: "https://uni.example.edu/", name: "My university", kind: "outbound", verdict: "not_counted" },
  { url: "javascript:alert(1)", name: "Bad", kind: "outbound", verdict: "ok" },
  { url: "https://old.example.dev/demo/", name: "View →", kind: "outbound", verdict: "broken" },
];

test("projects: the bar is two links that load (MIN_PROJECT_LINKS), by the product's own pass", () => {
  assert.equal(MIN_PROJECT_LINKS, 2);
  const links = (ok, broken = 0, blocked = 0) => ({ checked: ok + broken + blocked, ok, broken, blocked });
  // Two that load: all good.
  const two = run({ facts: facts({ project_links: links(2) }) });
  assert.equal(projectLinksPass(links(2), 4), true);
  assert.deepEqual([sec(two, "projects").fixes, sec(two, "projects").data.links.headline, sec(two, "projects").data.links.bar], [0, "2 of 2 load", "Two that load is the bar."]);
  // One that loads: short of the bar.
  const one = run({ facts: facts({ project_links: links(1) }) });
  assert.equal(projectLinksPass(links(1), 4), false);
  assert.deepEqual([way(one, "projects-few").title, way(one, "projects-few").detail], ["Link more projects", "One loads, and two is the least that counts."]);
  assert.equal(sec(one, "projects").data.links.headline, "1 of 1 loads");
  assert.match(way(one, "projects-few").prompt, /Only 1 project link on the home page and its projects page loads\. Link at least 2 projects, .* Done when at least 2 project links load\.$/);
  // None found: a failure card, not a bar.
  const none = run({ facts: facts({ project_links: links(0) }) });
  assert.deepEqual(sec(none, "projects").data.none, { title: "No project links", text: "Nothing on the home page or a projects page links to a project. Two that load is the bar.", notes: [] });
  assert.equal(sec(none, "projects").data.links, null);
  assert.deepEqual([way(none, "projects-none").title, way(none, "projects-none").detail], ["Link at least 2 projects", "No project links were found; each should go to a live demo or its repository."]);
  // A link that does not load is a recommendation even when two others load: a red card is never under "All good".
  const dead = run({ facts: facts({ project_links: links(3, 1) }) });
  assert.equal(projectLinksPass(links(3, 1), 4), true);
  assert.deepEqual([sec(dead, "projects").fixes, way(dead, "projects-broken").title, way(dead, "projects-broken").detail], [1, "Fix or remove the project link that does not load", "1 of the 4 project links checked did not load."]);
  const deadTwo = run({ facts: facts({ project_links: links(1, 2) }) });
  assert.equal(way(deadTwo, "projects-broken").title, "Fix or remove the 2 project links that do not load");
  assert.equal(way(deadTwo, "projects-few"), undefined, "said once: the broken links are the fix");
  for (const r of [one, none, dead, deadTwo]) for (const w of r.ways) assertWayCopy(w);
});

test("projects: a card per link, failures first, with the notes about what was left out and \"Built with\"", () => {
  const r = run({ facts: facts({ builder: "Framer", project_links: { checked: 5, ok: 1, broken: 2, blocked: 1, own_unverified: 1, items: LINK_ITEMS } }) });
  const p = sec(r, "projects").data;
  // A link behind a bot check is out of the total; one that could not be verified does not load.
  assert.deepEqual([p.links.ok, p.links.bad, p.links.blocked, p.links.tested, p.links.headline], [1, 3, 1, 4, "1 of 4 loads"]);
  // Failures first, then what needs a look, then information, then what loads. A generic name is replaced by the
  // address; only http and https addresses are listed; a link that was not counted is not listed.
  assert.deepEqual(p.links.items.map((l) => [l.name, l.address, l.word, l.st]), [
    ["github.com/jane/gone", "github.com/jane/gone", "Does not load", "no"],
    ["old.example.dev/demo", "old.example.dev/demo", "Does not load", "no"],
    ["Atlas", "jane.dev/work/atlas", "Could not be verified", "warn"],
    ["Shop", "shop.example.dev", "Behind a bot check", "info"],
    ["Chess engine", "chess.example.dev", "Loads", "yes"],
  ]);
  assert.deepEqual(p.links.notes, [
    "1 behind a bot check.",
    "1 of the site's own project pages could not be told apart from an empty page, so they were not counted.",
    "1 other link on the page was not counted.",
  ]);
  assert.equal(p.builtWith, "Framer");
  // Counts stored before the list was: the bar alone.
  const bare = run({ facts: facts({ project_links: { checked: 3, ok: 3, broken: 0, blocked: 0 } }) });
  assert.equal(sec(bare, "projects").data.links.items, null);
  // None found, with other links on the page that were not counted: the note under the failure card.
  const others = run({ facts: facts({ project_links: { checked: 0, ok: 0, broken: 0, blocked: 0, not_counted: 1 } }) });
  assert.deepEqual(sec(others, "projects").data.none.notes, ["1 other link on the page was not counted."]);
  // Every link behind a bot check: nothing could be checked, and nothing is a fix.
  const walled = run({ facts: facts({ project_links: { checked: 2, ok: 0, broken: 0, blocked: 2 } }) });
  assert.deepEqual([sec(walled, "projects").data.links.headline, sec(walled, "projects").fixes], ["None could be checked", 0]);
});

// ---------------------------------------------------------------- claim, origin, helpers

test("the claim card says only what /claim offers in the running configuration", () => {
  // The card says what /claim's own introduction says: one sentence, shared (claimIntro).
  const tools = claimCopy({ code: true });
  assert.equal(tools.can, claimIntro(true));
  assert.match(tools.can, /re-check it, hide its grade or remove it/);
  assert.match(tools.steps, /^To claim: sign in with GitHub\. A GitHub Pages site of your own account is verified at once; otherwise add a small file or one meta tag to your site and press Verify\.$/);
  // CLAIMS_ENABLED: the same offer, and the claim runs on the profile itself.
  const inline = claimCopy({ code: true, inline: true });
  assert.equal(inline.can, tools.can);
  assert.match(inline.steps, /^Sign in with GitHub to claim it right here\. A GitHub Pages site/);
  // The older flow: hiding the grade and removing the site need the code (the meta tag) even when the GitHub link
  // verified the claim (lib/games/claims.mjs hide_needs_meta, remove_needs_meta).
  const old = claimCopy({ code: false });
  assert.equal(old.can, "First prove it's yours: a link to your GitHub profile on the site, or a short code you add to the page. Then, with the code, you can hide its grade or remove it.");
  assert.ok(!/re-check|small file|GitHub Pages|verified at once/.test(`${old.can} ${old.steps}`), "nothing the older flow does not offer");
  const claims = fs.readFileSync(path.join(import.meta.dirname, "..", "lib", "games", "claims.mjs"), "utf8");
  assert.match(claims, /hide_needs_meta/);
  assert.match(claims, /remove_needs_meta/);
  // The claim page reads the same sentence and decides its flow by the same switch.
  const page = fs.readFileSync(path.join(import.meta.dirname, "..", "app", "claim", "page.tsx"), "utf8");
  assert.match(page, /\{claimIntro\(code\)\}/);
  assert.ok(!page.includes("First prove it's yours"), "not copied");
  assert.match(page, /const code = codeClaimsEnabled\(\);/);
  assert.match(page, /if \(code\) return <VerifyFlow/);
});

test("CLAIMS_ENABLED gates claims alone: on, claims by code and the re-check open too; GAMES_V2 has no say", () => {
  assert.equal(claimsEnabled({}), false, "off unless set");
  assert.equal(claimsEnabled({ CLAIMS_ENABLED: "false" }), false);
  assert.equal(claimsEnabled({ CLAIMS_ENABLED: "true" }), true);
  assert.equal(claimsEnabled({ CLAIMS_ENABLED: "TRUE" }), true);
  assert.equal(claimsEnabled({ CLAIMS_ENABLED: "1" }), false, "only the word true");
  assert.equal(claimsEnabled({ GAMES_V2: "true" }), false, "the games don't turn claims on");
  // Claims by code you deploy: with the claims, or with "Add your portfolio" (whose added sites are claimed the same way).
  assert.equal(codeClaimsEnabled({}), false);
  assert.equal(codeClaimsEnabled({ CLAIMS_ENABLED: "true" }), true);
  assert.equal(codeClaimsEnabled({ TOOLS_ENABLED: "true" }), true);
  assert.equal(codeClaimsEnabled({ GAMES_V2: "true" }), false);
  // Production has claims on since 2026-12-13 and the games on since 2026-12-14, each its own variable, and the build reads them like the other launch switches.
  const root = path.join(import.meta.dirname, "..");
  const wrangler = fs.readFileSync(path.join(root, "wrangler.jsonc"), "utf8");
  assert.match(wrangler, /"CLAIMS_ENABLED": "true"/);
  assert.match(wrangler, /"GAMES_V2": "true"/);
  assert.match(fs.readFileSync(path.join(root, "next.config.ts"), "utf8"), /\["GAMES_V2", "RANKING_V2", "TOOLS_ENABLED", "CLAIMS_ENABLED"\]/);
  // Every claim route and screen asks the flag, never GAMES_V2 (only the re-grade does).
  for (const f of ["app/api/owner/verify/route.ts", "app/api/recheck/route.ts", "app/claim/page.tsx", "lib/profile-next/load.ts"]) {
    const src = fs.readFileSync(path.join(root, f), "utf8");
    assert.match(src, /@\/lib\/claims\/flag\.mjs/, `${f} reads the flag`);
    assert.ok(!/gamesEnabled\(\)/.test(src) || f === "app/claim/page.tsx", `${f} doesn't ask the games`);
  }
});

test("the hourly check of a site that stops working asks the one profile, and the app drops that page's cached copies", () => {
  const root = path.join(import.meta.dirname, "..");
  const worker = fs.readFileSync(path.join(root, "worker", "index.ts"), "utf8");
  assert.match(worker, /const origin = async \(url: string\) => \(await app\.fetch\(new Request\(`\$\{env\.SITE_URL\}\/p\/\$\{encodeURIComponent\(url\)\}`\)/);
  const route = fs.readFileSync(path.join(root, "app", "api", "internal", "revalidate-profiles", "route.ts"), "utf8");
  assert.match(route, /revalidatePath\("\/p\/\[slug\]", "page"\)/);
  assert.ok(!route.includes("/next"));
});

test("the place beside the code score: five bands by place in the ranked list, their edges exact", () => {
  assert.deepEqual(RANK_BANDS.map((b) => b.label), ["Top 10%", "Top 25%", "Top half", "Bottom half", "Bottom 25%"]);
  const label = (place, total) => rankBand(place, total)?.label ?? null;
  // A list of 100: each edge and the place after it.
  assert.deepEqual(
    [1, 10, 11, 25, 26, 50, 51, 75, 76, 100].map((p) => label(p, 100)),
    ["Top 10%", "Top 10%", "Top 25%", "Top 25%", "Top half", "Top half", "Bottom half", "Bottom half", "Bottom 25%", "Bottom 25%"]
  );
  // A list whose size the shares do not divide: 2,086 (10% is 208.6, a quarter 521.5, half 1,043, three quarters
  // 1,564.5). A band's size is rounded up to a whole site: 209, 522, 1,043 and 1,565.
  assert.deepEqual(
    [209, 210, 522, 523, 1043, 1044, 1565, 1566, 2086].map((p) => label(p, 2086)),
    ["Top 10%", "Top 25%", "Top 25%", "Top half", "Top half", "Bottom half", "Bottom half", "Bottom 25%", "Bottom 25%"]
  );
  // The owner's example (2026-12-08): place 1,878 of 2,086 read "Top 91%"; it is in the bottom quarter.
  assert.deepEqual(rankBand(1878, 2086), { id: "bottom25", label: "Bottom 25%" });
  // Short lists: the first place is in the top band however short the list, and the last of two or more never is.
  assert.equal(label(1, 1), "Top 10%");
  assert.deepEqual([1, 2, 3, 4, 5].map((p) => label(p, 5)), ["Top 10%", "Top 25%", "Top half", "Bottom half", "Bottom 25%"]);
  assert.deepEqual([1, 2].map((p) => label(p, 2)), ["Top 10%", "Bottom half"]);
  // No place, no list, or a place outside it: no band.
  for (const [p, n] of [[null, 100], [5, null], [undefined, undefined], [0, 100], [101, 100], [1.5, 100], [1, 0]]) assert.equal(rankBand(p, n), null);
  // Every band has a colour of its own on the page, in the page's own tokens.
  const css = fs.readFileSync(path.join(import.meta.dirname, "..", "components", "profile-next", "profile-next.module.css"), "utf8");
  for (const b of RANK_BANDS) assert.match(css, new RegExp(`\\.band\\[data-rank-band="${b.id}"\\] \\{\\s*color: [^;]*var\\(--(?:color-up|warn|color-down)\\)`));
});

test("helpers: days in UTC, Lighthouse states, the PageSpeed link of each device", () => {
  assert.equal(dayOf("2026-01-05T23:59:00Z"), "5 Jan 2026");
  assert.equal(dayOf(Date.parse("2026-12-31T00:00:00Z")), "31 Dec 2026");
  assert.equal(dayOf(undefined), null);
  assert.deepEqual([95, 90, 89, 50, 49].map(scoreState), ["yes", "yes", "warn", "warn", "no"]);
  assert.equal(pageSpeedUrl("https://a.dev/x?y=1"), "https://pagespeed.web.dev/analysis?url=https%3A%2F%2Fa.dev%2Fx%3Fy%3D1&form_factor=mobile");
  assert.equal(pageSpeedUrl("https://a.dev/", "desktop"), "https://pagespeed.web.dev/analysis?url=https%3A%2F%2Fa.dev%2F&form_factor=desktop");
});

// ---------------------------------------------------------------- Basics: tracking

test("tracking in Basics: none is a yes, asking first is a yes, tracking before asking is the one fix, the rest is information", () => {
  const of = (name) => run({ facts: facts({ privacy: privacy(name) }) });
  const t = (name) => tile(of(name), "tracking");
  assert.deepEqual([t("none-plain").label, t("none-plain").st, t("none-plain").detail], ["No tracking", "yes", null]);
  assert.deepEqual([t("after-consent-tool").label, t("after-consent-tool").st], ["Asks before tracking", "yes"]);
  for (const name of ["no-consent-cookies", "no-consent-beacon-only", "with-banner-tracker-fires-anyway"]) {
    assert.deepEqual([t(name).label, t(name).st], ["Tracks before asking", "no"], name);
    assert.equal(sec(of(name), "basics").fixes, 1, name);
  }
  for (const [name, label] of [["region-only-tool-tracks", "Tracks without asking"], ["tool-no-banner-nothing-tracked", "No tracking seen"], ["youtube-embed", "Cookies from an embed"], ["linkedin-badge", "Cookies from a widget"], ["ad-creative-only", "Tracking from an ad"], ["ad-cookies-no-ad-served", "Advertising cookies"]]) {
    assert.deepEqual([t(name).label, t(name).st, sec(of(name), "basics").fixes], [label, "info", 0], name);
    // What is only information keeps the cookie check's own sentence, in the section.
    assert.match(t(name).detail.text, /^On our visit on 25 Nov 2026 from the United States, /, name);
  }
  // No reading: no tile, never a placeholder.
  assert.equal(tile(run({ facts: facts() }), "tracking"), undefined);
  assert.equal(tile(of("unknown-dom-unreadable"), "tracking"), undefined);
});

test("tracking in Basics: exactly what was seen sits in the section, and the recommendation says it once", () => {
  const r = run({ facts: facts({ privacy: privacy("no-consent-cookies") }) });
  const w = way(r, "tracking");
  assert.equal(w.title, "Ask before tracking visitors");
  assert.equal(w.detail, "Start Google Analytics and Hotjar only after the visitor agrees, or use analytics that set no cookies (such as Plausible or Cloudflare Web Analytics).");
  assertWayCopy(w);
  assert.match(w.prompt, /^Ask before tracking visitors\. On our visit on 25 Nov 2026 from the United States, Google Analytics and Hotjar set tracking cookies on the site's own domain as the page loaded, before anything was clicked\. No cookie banner offering a choice was found on the page\. Start Google Analytics and Hotjar only after the visitor agrees.* Done when no tracker runs and no tracking cookie is set until the visitor has agreed\.$/);
  // Which tracker set which cookie, before any click, when and from where, and what the page showed about cookies.
  const detail = sec(r, "basics").data.details.find((d) => d.id === "tracking");
  assert.equal(detail.title, "Sets tracking cookies before asking permission");
  assert.equal(detail.st, "no");
  assert.deepEqual(detail.rows, [
    { k: "Google Analytics", v: "Set the cookie _ga and sent data to www.google-analytics.com." },
    { k: "Hotjar", v: "Set the cookie _hjSessionUser_6380611 and sent data to metrics.hotjar.io." },
    { k: "When", v: "As the page loaded, before any click." },
    { k: "Our visit", v: "25 Nov 2026, from the United States." },
    { k: "Cookie banner", v: "None offering a choice was found." },
  ]);
  // The recommendation's sentence is not said again in the section.
  assert.ok(!JSON.stringify(sec(r, "basics").data).includes("only after the visitor agrees"));
  // A banner that was shown after the tracking had started, and a tracker seen by its request alone.
  const banner = sec(run({ facts: facts({ privacy: privacy("with-banner-tracker-fires-anyway") }) }), "basics").data.details.find((d) => d.id === "tracking");
  assert.equal(banner.rows.at(-1).v, "Shown, but the tracking had already started.");
  const beacon = sec(run({ facts: facts({ privacy: privacy("no-consent-beacon-only") }) }), "basics").data.details.find((d) => d.id === "tracking");
  assert.equal(beacon.title, "Tracks visitors before asking permission");
  assert.match(beacon.rows[0].v, /^Sent data to [a-z0-9.-]+\.$/);
  // A shared host says which address, in the section.
  const shared = run({ inspect: inspect({ customDomain: false, finalUrl: "https://jane.vercel.app/" }) });
  assert.deepEqual(sec(shared, "basics").data.details, [{ id: "domain", st: "no", title: "Shared host", text: "The address is jane.vercel.app, a shared host's.", rows: [] }]);
  assert.equal(tile(shared, "domain").label, "Shared host");
});

// ---------------------------------------------------------------- First five seconds

/** One view of facts.first_five (pipeline/first-five.mjs), measured. */
const view = (at5, { intro = false, at = "2026-11-24T06:00:00.000Z", applied = "x", main } = {}) => ({ state: "measured", at, applied, at5: { atMs: 5004, words: 40, ...at5 }, later: null, intro, ...(main ? { main } : {}) });
const firstFive = (mobile, desktop) => ({ v: 1, mobile, desktop });
const PRARIT = firstFive(view({ biggest: "Prarit Sidana", nameHit: "prarit", way: "Explore my work" }), view({ biggest: "Prarit Sidana", nameHit: "prarit", way: "Projects" }));
/** A stored Lighthouse result with its Largest Contentful Paint (ms) and how many runs it averages. */
const lh = (lcpMs, runs = 2) => ({ ok: true, scores: { ...GOOD }, runs, metrics: [{ id: "largest-contentful-paint", label: "Largest Contentful Paint", value: `${(lcpMs / 1000).toFixed(1)} s`, numeric: lcpMs, score: 0.95 }] });
const five = (r, id) => sec(r, "first5").data.views.find((v) => v.id === id);
const checkOf = (r, id, check) => five(r, id).checks.find((c) => c.id === check);

test("first five seconds: a Mobile card and a Desktop card, each with its chips, the biggest text and its checks, first among the sections", () => {
  const MOBILE = "412x823 at 1.75x; 562.5 ms latency, 1474.56 Kbps down, 675 Kbps up; CPU 4x slower";
  const DESKTOP = "1440x900 at 1x; no throttling";
  const ff = firstFive(view({ biggest: "Prarit Sidana", nameHit: "prarit", way: "Explore my work" }, { applied: MOBILE }), view({ biggest: "Prarit Sidana", nameHit: "prarit", way: "Projects" }, { applied: DESKTOP }));
  const r = run({ inspect: inspect(), facts: facts(), firstFive: ff, psi: psi(GOOD) });
  assert.deepEqual(r.sections.map((c) => c.id), ["first5", "basics", "projects", "speed"]);
  assert.deepEqual(sec(r, "first5").data.views.map((v) => [v.id, v.name, v.says]), [["mobile", "Mobile", "Prarit Sidana"], ["desktop", "Desktop", "Prarit Sidana"]]);
  // The connection as chips, from what the capture recorded it applied.
  assert.deepEqual(five(r, "mobile").chips.map((c) => c.text), ["412 × 823", "Slow 4G at 1.5 Mbps with 563 ms latency", "CPU 4× slower"]);
  assert.deepEqual(five(r, "desktop").chips.map((c) => c.text), ["1440 × 900", "Full speed"]);
  // Without a Lighthouse timing there are three checks; nothing is made up for the fourth.
  assert.deepEqual(five(r, "mobile").checks.map((c) => [c.label, c.value, c.st]), [
    ["Name on screen", "Yes", "yes"],
    ["Contact or work link on screen", "Yes", "yes"],
    ["Real page showing (not a loader or intro)", "Yes", "yes"],
  ]);
  assert.equal(sec(r, "first5").fixes, 0);
  assert.deepEqual(five(r, "mobile").pictures, []);
  assert.equal(r.checkedOn, "24 Nov 2026", "the first five seconds' own time is the newest");
  // A view with no record of what it applied gets what the capture is set to.
  assert.deepEqual(conditionChips("mobile", "x").map((c) => c.text), ["412 × 823", "Slow 4G at 1.5 Mbps with 563 ms latency", "CPU 4× slower"]);
  assert.deepEqual(conditionChips("desktop", undefined).map((c) => c.text), ["1440 × 900", "Full speed"]);
});

test("first five seconds: \"Main content loaded by 5 s\" comes from the stored Lighthouse LCP of each device, or from the capture's own reading", () => {
  assert.equal(MAIN_BY_MS, 5000);
  const r = run({ firstFive: PRARIT, psi: lh(10500), psiDesktop: lh(900) });
  assert.deepEqual([checkOf(r, "mobile", "main").label, checkOf(r, "mobile", "main").value, checkOf(r, "mobile", "main").st], ["Main content loaded by 5 s", "10.5 s", "no"]);
  assert.deepEqual([checkOf(r, "desktop", "main").value, checkOf(r, "desktop", "main").st], ["0.9 s", "yes"]);
  // The card says whose timing it is while it is Lighthouse's.
  assert.equal(five(r, "mobile").note, "The main content time is Lighthouse's, for now.");
  // The failing check leads its card, and is the section's one recommendation.
  assert.equal(five(r, "mobile").checks[0].id, "main");
  assert.deepEqual(r.ways.map((w) => [w.section, w.title, w.detail]), [["first5", "Slow first five seconds on mobile", "At five seconds the main content was not on screen yet; it appeared after 10.5 s."]]);
  assert.equal(sec(r, "first5").fixes, 1);
  // Exactly five seconds is in time.
  assert.equal(checkOf(run({ firstFive: PRARIT, psi: lh(5000) }), "mobile", "main").st, "yes");
  // The capture's own reading wins when it has one, and then nothing is said about Lighthouse.
  const own = firstFive(view({ biggest: "Prarit Sidana", nameHit: "prarit", way: "Work" }, { main: { lcpMs: 2140 } }), PRARIT.desktop);
  const mine = run({ firstFive: own, psi: lh(10500), psiDesktop: lh(900) });
  assert.deepEqual([checkOf(mine, "mobile", "main").value, checkOf(mine, "mobile", "main").st, five(mine, "mobile").note], ["2.1 s", "yes", null]);
  assert.equal(five(mine, "desktop").note, "The main content time is Lighthouse's, for now.");
  // Only one device has a timing: the other card has three checks.
  const half = run({ firstFive: PRARIT, psi: lh(3000) });
  assert.equal(checkOf(half, "desktop", "main"), undefined);
  // Late on both devices: one card for each.
  const both = run({ firstFive: PRARIT, psi: lh(10500), psiDesktop: lh(6100) });
  assert.deepEqual(both.ways.map((w) => [w.title, w.detail]), [["Slow first five seconds on mobile", "At five seconds the main content was not on screen yet; it appeared after 10.5 s."], ["Slow first five seconds on desktop", "At five seconds the main content was not on screen yet; it appeared after 6.1 s."]]);
  for (const w of [...r.ways, ...both.ways]) assertWayCopy(w);
});

test("first five seconds: a device with any failing check is one recommendation, with every missing item in its prompt", () => {
  const loader = view({ biggest: "Loading 87%", nameHit: null, way: null }, { intro: true });
  const ok = view({ biggest: "Hi, I'm Jane", nameHit: "jane", way: "Get in touch" });
  const r = run({ inspect: inspect(), facts: facts({ resume: false }), firstFive: firstFive(loader, ok) });
  assert.deepEqual(r.ways.map((w) => [w.section, w.title]), [
    ["first5", "Slow first five seconds on mobile"],
    ["basics", "Link your resume from the home page"],
  ]);
  for (const w of r.ways) assertWayCopy(w);
  // The count is the device cards (here one), not the failing checks (three).
  assert.equal(sec(r, "first5").fixes, 1);
  assert.equal(way(r, "first5-mobile").detail, "At five seconds your name, a contact or work link and the real page were not on screen yet; it was still loading or on an intro.");
  assert.match(way(r, "first5-mobile").prompt, /the biggest text there is "Loading 87%"/);
  assert.match(way(r, "first5-mobile").prompt, /no link or button to reach me/);
  assert.match(way(r, "first5-mobile").prompt, /still on an intro or still loading/);
  assert.deepEqual(five(r, "mobile").checks.map((c) => c.st), ["no", "no", "no"]);
  assert.deepEqual(five(r, "desktop").checks.map((c) => c.st), ["yes", "yes", "yes"]);
  // Nothing readable at five seconds: no quote.
  const blank = run({ firstFive: firstFive(view({ biggest: "", nameHit: null, way: "Work" }), ok) });
  assert.equal(five(blank, "mobile").says, null);
  assert.match(way(blank, "first5-mobile").prompt, /nothing readable shows there yet/);
  // Missing on the desktop alone, and on both.
  const desk = run({ firstFive: firstFive(ok, view({ biggest: "Welcome", nameHit: null, way: "Work" })) });
  assert.deepEqual(desk.ways.map((w) => w.title), ["Slow first five seconds on desktop"]);
  const both = run({ firstFive: firstFive(view({ biggest: "Welcome", nameHit: null, way: "Work" }), view({ biggest: "Welcome", nameHit: null, way: "Work" })) });
  assert.deepEqual(both.ways.map((w) => [w.title, w.detail]), [["Slow first five seconds on mobile", "At five seconds your name was not on screen yet."], ["Slow first five seconds on desktop", "At five seconds your name was not on screen yet."]]);
});

test("first five seconds: the pictures show only when the capture stored them and there is somewhere to serve them from", () => {
  const withPics = firstFive(
    view({ biggest: "Hi", nameHit: "jane", way: "Work", picture: { file: "v7/five-mobile-5s.avif", atMs: 5003, bytes: 9000 } }, { main: { lcpMs: 2140, picture: { file: "v7/five-mobile-main.avif", atMs: 2140, bytes: 8000 } } }),
    view({ biggest: "Hi", nameHit: "jane", way: "Work", picture: { file: "v7/five-desktop-5s.avif", atMs: 5001, bytes: 9000 } }),
  );
  const r = run({ firstFive: withPics, picturesBase: "https://images.example/abc123/" });
  assert.deepEqual(five(r, "mobile").pictures, [
    { src: "https://images.example/abc123/v7/five-mobile-5s.avif", label: "At 5 s", alt: "The first screen on mobile five seconds in." },
    { src: "https://images.example/abc123/v7/five-mobile-main.avif", label: "Main content, at 2.1 s", alt: "The first screen on mobile when its main content appeared." },
  ]);
  assert.deepEqual(five(r, "desktop").pictures.map((p) => p.label), ["At 5 s"]);
  // No images address: nothing is drawn.
  assert.deepEqual(five(run({ firstFive: withPics }), "mobile").pictures, []);
  // A file name that is not one of the capture's own is never turned into an address.
  for (const file of ["../secret.avif", "v7/hero.jpg", "https://evil.example/five-x.avif", "v7/five-a.avif?x=1", "v7/sub/five-a.avif"]) {
    const odd = firstFive(view({ biggest: "Hi", nameHit: "jane", way: "Work", picture: { file, atMs: 5000 } }), null);
    assert.deepEqual(five(run({ firstFive: odd, picturesBase: "https://images.example/abc123" }), "mobile").pictures, [], file);
  }
});

test("first five seconds: one picture when the main content was already showing at 5 s, a blank screen is said, and the main picture carries the row's time", () => {
  const base = "https://images.example/abc123";
  const at5 = { file: "v8/five-phone.avif", atMs: 5021, bytes: 9000 };
  const late = { lcpMs: 8800, settled: true, picture: { file: "v8/five-phone-main.avif", atMs: 9020, bytes: 9000 } };
  const pictures = (mobile) => five(run({ firstFive: firstFive(mobile, null), picturesBase: base }), "mobile").pictures;
  // The capture stores one file for both moments (main.sameAsAt5): it is drawn once, and says the main content is in it.
  const same = pictures(view({ biggest: "Hi", nameHit: "jane", way: "Work", picture: at5 }, { main: { lcpMs: 1840, settled: true, sameAsAt5: true, picture: at5 } }));
  assert.deepEqual(same, [{ src: `${base}/v8/five-phone.avif`, label: "At 5 s, main content showing", alt: "The first screen on mobile five seconds in." }]);
  // A screen still blank at five seconds: its picture is drawn, and the label says what it is.
  const blank = pictures(view({ biggest: null, nameHit: null, way: null, words: 0, picture: { ...at5, blank: true } }, { intro: true, main: late }));
  assert.deepEqual(blank.map((p) => [p.label, p.alt]), [
    ["At 5 s: blank screen", "The first screen on mobile five seconds in: still blank."],
    // The picture came 0.2 s after the main content; the label gives the main content's time, as the row beside it does.
    ["Main content, at 8.8 s", "The first screen on mobile when its main content appeared."],
  ]);
  const r = run({ firstFive: firstFive(view({ biggest: "Hi", nameHit: "jane", way: "Work", picture: at5 }, { main: late }), null), picturesBase: base });
  assert.equal(checkOf(r, "mobile", "main").value, "8.8 s");
  assert.equal(five(r, "mobile").pictures[1].label, `Main content, at ${checkOf(r, "mobile", "main").value}`);
  // A main-content moment with no time of its own (never stored so, but read safely): the picture's own time.
  assert.equal(pictures(view({ biggest: "Hi", picture: at5 }, { main: { picture: late.picture } }))[1].label, "Main content, at 9.0 s");
});

test("first five seconds: a view that was not measured says so and why; with neither measured there is no section", () => {
  const ok = view({ biggest: "Hi, I'm Jane", nameHit: "jane", way: "Get in touch" });
  const r = run({ firstFive: firstFive({ state: "not-measured", reason: "the page did not answer in time." }, ok) });
  assert.deepEqual(sec(r, "first5").data.views.map((v) => v.id), ["desktop"]);
  assert.deepEqual(sec(r, "first5").data.notes, ["Mobile was not measured: the page did not answer in time."]);
  assert.equal(sec(run({ firstFive: firstFive({ state: "not-measured", reason: "x" }, { state: "not-measured", reason: "y" }) }), "first5"), undefined);
  assert.equal(sec(run({ firstFive: null, facts: facts() }), "first5"), undefined);
  // The facts' own copy is read when none is given.
  assert.ok(sec(run({ facts: facts({ first_five: PRARIT }) }), "first5"));
});

// ---------------------------------------------------------------- Speed

const METRICS = [
  { id: "largest-contentful-paint", label: "Largest Contentful Paint", value: "10.5 s", score: 0.01, numeric: 10500 },
  { id: "first-contentful-paint", label: "First Contentful Paint", value: "2.9 s", score: 0.55, numeric: 2900 },
  { id: "total-blocking-time", label: "Total Blocking Time", value: "260 ms", score: 0.83, numeric: 260 },
  { id: "cumulative-layout-shift", label: "Cumulative Layout Shift", value: "0", score: 1, numeric: 0 },
  { id: "speed-index", label: "Speed Index", value: "5.4 s", score: 0.56, numeric: 5400 },
];
const fix = (id, savings) => ({ id, title: `stored title of ${id}`, tip: `Tip for ${id}.`, category: "performance", ...(savings ? { savings } : {}) });

test("speed: a tab for each device, four rings and five timings coloured by Google's thresholds, and how many runs were averaged", () => {
  const mobile = psi({ performance: 61, accessibility: 75, "best-practices": 81, seo: 92 }, { metrics: METRICS, runs: 2, runsAttempted: 2, runScores: [59, 63], ranAt: "2026-11-23T03:00:00.000Z" });
  const desktop = psi({ performance: 98, accessibility: 75, "best-practices": 81, seo: 92 }, { metrics: METRICS.map((m) => ({ ...m, score: 0.95 })), runs: 1, runsAttempted: 2, runScores: [98, null], ranAt: "2026-11-23T03:00:00.000Z" });
  const r = run({ psi: mobile, psiDesktop: desktop });
  const [m, d] = sec(r, "speed").data.devices;
  assert.deepEqual([m.id, m.name, d.id, d.name], ["mobile", "Mobile", "desktop", "Desktop"]);
  assert.deepEqual(m.scores.map((s) => [s.label, s.value, s.st]), [["Performance", 61, "warn"], ["Accessibility", 75, "warn"], ["Best practices", 81, "warn"], ["SEO", 92, "yes"]]);
  assert.deepEqual(m.metrics.map((x) => [x.label, x.value, x.st]), [
    ["Largest Contentful Paint", "10.5 s", "no"],
    ["First Contentful Paint", "2.9 s", "warn"],
    ["Total Blocking Time", "260 ms", "warn"],
    ["Cumulative Layout Shift", "0", "yes"],
    ["Speed Index", "5.4 s", "warn"],
  ]);
  assert.equal(m.method, "Two Lighthouse runs on 23 Nov 2026, averaged.");
  assert.equal(d.method, "One Lighthouse run on 23 Nov 2026.");
  assert.equal(m.how, "A Moto G Power on slow 4G, with the CPU 4× slower.");
  assert.equal(d.how, "A desktop on a fast connection, at full speed.");
  assert.equal(m.testUrl, pageSpeedUrl(URL_, "mobile"));
  assert.equal(d.testUrl, pageSpeedUrl(URL_, "desktop"));
  // Mobile's low scores are the one recommendation; desktop's are not said again.
  assert.deepEqual(r.ways.map((w) => w.title), ["Raise your Lighthouse scores on mobile"]);
  assert.equal(sec(r, "speed").fixes, 3);
  // Only desktop falls short: the card is desktop's.
  const deskOnly = run({ psi: psi(GOOD), psiDesktop: psi({ ...GOOD, performance: 70 }) });
  assert.deepEqual(deskOnly.ways.map((w) => [w.title, w.count]), [["Raise your Lighthouse scores on desktop", 1]]);
  // One device stored: one panel. Neither: no section.
  assert.deepEqual(sec(run({ psiDesktop: desktop }), "speed").data.devices.map((x) => x.id), ["desktop"]);
  assert.equal(sec(run({ psi: { ok: false, error: "timeout" } }), "speed"), undefined);
  // A timing with no Lighthouse score of its own is coloured by Google's limits; with nothing to go by it is neutral.
  assert.deepEqual([2500, 2501, 4000, 4001].map((numeric) => metricState({ id: "largest-contentful-paint", numeric })), ["yes", "warn", "warn", "no"]);
  assert.deepEqual([0.1, 0.11, 0.26].map((numeric) => metricState({ id: "cumulative-layout-shift", numeric })), ["yes", "warn", "no"]);
  assert.deepEqual([0.9, 0.89, 0.5, 0.49].map((score) => metricState({ id: "speed-index", score })), ["yes", "warn", "warn", "no"]);
  assert.equal(metricState({ id: "speed-index", value: "5.4 s" }), "info");
});

test("speed: \"What slows it down\" and \"Accessibility and search\" show the chosen findings, in order; the rest stays stored", () => {
  const stored = [
    // Stored but never shown.
    fix("legacy-javascript-insight"), fix("modern-http-insight"), fix("duplicated-javascript-insight"), fix("dom-size-insight"), fix("forced-reflow-insight"),
    fix("network-dependency-tree-insight"), fix("lcp-discovery-insight"), fix("font-display-insight"), fix("heading-order"), fix("list"), fix("landmark-one-main"),
    fix("aria-hidden-focus"), fix("robots-txt"), fix("canonical"), fix("link-text"), fix("bootup-time"), fix("mainthread-work-breakdown"), fix("html-has-lang"),
    fix("total-byte-weight"), fix("color-contrast"), fix("meta-description"),
    // Shown, given here out of order.
    fix("third-parties-insight"), fix("cls-culprits-insight"), fix("document-latency-insight"), fix("render-blocking-insight", "Est savings of 450 ms"), fix("cache-insight"), fix("image-delivery-insight", "Est savings of 1,200 KiB"),
    fix("viewport-insight"), fix("errors-in-console"), fix("is-crawlable"), fix("document-title"), fix("target-size"), fix("label"), fix("button-name"), fix("link-name"), fix("image-alt"),
  ];
  const r = run({ psi: psi({ ...GOOD, performance: 61 }, { fixes: stored, weight: { bytes: 4_200_000, requests: 132 } }) });
  const m = sec(r, "speed").data.devices[0];
  assert.deepEqual(m.slow.map((f) => [f.id, f.title]), [
    ["image-delivery-insight", "Images bigger than needed"],
    ["cache-insight", "Files not cached between visits"],
    ["heavy", "Heavy page"],
    ["render-blocking-insight", "Stylesheets and scripts hold up the first paint"],
    ["document-latency-insight", "Slow server"],
    ["cls-culprits-insight", "Layout jumps while loading"],
    ["third-parties-insight", "Third-party scripts"],
  ]);
  assert.deepEqual(m.access.map((f) => [f.id, f.title]), [
    ["image-alt", "Images without alt text"],
    ["link-name", "Links without names"],
    ["button-name", "Buttons without names"],
    ["label", "Form fields without labels"],
    ["target-size", "Small tap targets"],
    ["document-title", "No page title"],
    ["is-crawlable", "Hidden from search (noindex)"],
    ["errors-in-console", "Errors in the console"],
    ["viewport-insight", "Not set up for phones"],
  ]);
  // Each keeps the stored tip and Lighthouse's own estimate; the heavy page names its size and its requests.
  assert.deepEqual(m.slow[0], { id: "image-delivery-insight", title: "Images bigger than needed", savings: "Est savings of 1,200 KiB", tip: "Tip for image-delivery-insight." });
  assert.equal(m.slow[1].savings, null);
  assert.equal(m.slow[2].savings, "4.2 MB over 132 requests");
  // The prompt names what Lighthouse found on the device the card is about.
  assert.match(way(r, "lighthouse").prompt, /Lighthouse found: images bigger than needed \(Est savings of 1,200 KiB\); files not cached between visits; heavy page \(4\.2 MB over 132 requests\); .*; not set up for phones\. Run Lighthouse on mobile/);
  // The heavy page is flagged only over 3 MB or over 100 requests.
  assert.deepEqual([HEAVY_BYTES, HEAVY_REQUESTS], [3_000_000, 100]);
  const heavy = (weight) => sec(run({ psi: psi(GOOD, { weight }) }), "speed").data.devices[0].slow.map((f) => f.savings);
  assert.deepEqual(heavy({ bytes: 3_000_000, requests: 100 }), []);
  assert.deepEqual(heavy({ bytes: 3_000_001, requests: 12 }), ["3.0 MB over 12 requests"]);
  assert.deepEqual(heavy({ bytes: 900_000, requests: 101 }), ["0.9 MB over 101 requests"]);
  assert.deepEqual(heavy({ bytes: null, requests: 140 }), ["140 requests"]);
  assert.deepEqual(heavy({ bytes: null, requests: null }), []);
  // Nothing stored: nothing shown.
  assert.deepEqual([sec(run({ psi: psi(GOOD) }), "speed").data.devices[0].slow, sec(run({ psi: psi(GOOD) }), "speed").data.devices[0].access], [[], []]);
});

// ---------------------------------------------------------------- Design

const DESIGN = {
  v: 1,
  state: "measured",
  at: "2026-11-24T07:00:00.000Z",
  colours: [{ hex: "#141a23", share: 89.4 }, { hex: "#2c333b", share: 3.2 }, { hex: "#10b77f", share: 0.7 }, { hex: "not-a-colour", share: 5 }],
  pageBg: "#0e131b",
  followsSystem: false,
  toggle: "Switch to light theme",
  contrast: { checked: 48, failed: 1, unknown: 136, unseen: 0, worst: { ratio: 1.98, fg: "#ffffff", bg: "#25d366", text: "WhatsApp", need: 4.5 } },
  motion: { ongoingChangedPct: 0, cssAnimations: ["spin", "shimmer"], cssAnimationCount: 15, transitions: 28, hiddenUntilRevealed: 29, revealedOnScroll: 29, canvases: 0, videos: 0, reducedMotionRules: 4, sheetsUnread: 0 },
};
const designOf = (over = {}) => sec(run({ design: { ...DESIGN, ...over } }), "design").data;

test("design: the colour strip, text contrast with its worst pair and its details, light or dark, and motion, after the other sections", () => {
  const r = run({ inspect: inspect(), facts: facts(), psi: psi(GOOD), design: DESIGN });
  assert.deepEqual(r.sections.map((c) => c.id), ["basics", "projects", "speed", "design"]);
  const d = sec(r, "design").data;
  assert.deepEqual(d.colours, [{ hex: "#141a23", share: 89.4 }, { hex: "#2c333b", share: 3.2 }, { hex: "#10b77f", share: 0.7 }]);
  // How many fail out of how many, the worst text and its colours, and how many sit on pictures and were not checked.
  assert.deepEqual(d.contrast, {
    st: "no",
    headline: "1 of 48 text blocks fail",
    worst: { fg: "#ffffff", bg: "#25d366", ratio: "Worst 1.98 to 1, needs 4.5 to 1.", text: "“WhatsApp”, #ffffff on #25d366." },
    unchecked: "136 more sit on a picture or gradient and were not checked.",
  });
  assert.deepEqual(d.theme, { dark: true, other: true, text: "Has a light switch." });
  assert.deepEqual(d.motion, { word: "Animated", text: "Parts appear as you scroll, a spinning effect, a shimmer effect. Calms down for visitors who ask for less motion." });
  assert.deepEqual(r.ways.map((w) => [w.section, w.title, w.detail]), [["design", "Fix text contrast", "1 of the 48 text blocks falls below the minimum."]]);
  assertWayCopy(r.ways[0]);
  assert.match(r.ways[0].prompt, /the worst is the text "WhatsApp", #ffffff on #25d366, at 1\.98 to 1 where 4\.5 to 1 is needed/);
  assert.equal(r.checkedOn, "24 Nov 2026");
});

test("design: a site that follows the device says its contrast was checked in one look only, for now", () => {
  const follows = designOf({ pageBg: "#ffffff", toggle: null, followsSystem: true });
  assert.deepEqual(follows.theme, { dark: false, other: true, text: "Follows the device's setting. Contrast checked in light only, for now." });
  assert.deepEqual(designOf({ toggle: null, followsSystem: true }).theme, { dark: true, other: true, text: "Follows the device's setting. Contrast checked in dark only, for now." });
  assert.deepEqual(designOf({ pageBg: "#ffffff", toggle: null, followsSystem: false }).theme, { dark: false, other: false, text: "Light on every device; no switch found." });
  assert.deepEqual(designOf({ pageBg: "#ffffff", toggle: "Dark mode" }).theme, { dark: false, other: true, text: "Has a dark switch." });
  // Whether it follows the device unread: no sentence at all.
  assert.deepEqual(designOf({ toggle: null, followsSystem: null }).theme, { dark: true, other: false, text: null });
  // No background colour read: the screen's main colour decides.
  assert.equal(designOf({ pageBg: null }).theme.dark, true);
});

test("design: a page that passes, several blocks short, a block with no readable words, text all on pictures, and motion found or not", () => {
  const pass = designOf({ contrast: { checked: 12, failed: 0, unknown: 0 } });
  assert.deepEqual(pass.contrast, { st: "yes", headline: "All 12 text blocks pass", worst: null, unchecked: null });
  assert.deepEqual(sec(run({ design: { ...DESIGN, contrast: { checked: 12, failed: 0, unknown: 0 } } }), "design").fixes, 0);
  const many = run({ design: { ...DESIGN, contrast: { checked: 10, failed: 4, unknown: 1, worst: { ratio: 2.164, fg: "#b0b0b0", bg: "#ffffff", text: " · ", need: 4.5 } } } });
  assert.deepEqual(sec(many, "design").data.contrast, {
    st: "no",
    headline: "4 of 10 text blocks fail",
    worst: { fg: "#b0b0b0", bg: "#ffffff", ratio: "Worst 2.16 to 1, needs 4.5 to 1.", text: "A block with no readable words, #b0b0b0 on #ffffff." },
    unchecked: "1 more sits on a picture or gradient and was not checked.",
  });
  assert.equal(many.ways[0].detail, "4 of the 10 text blocks fall below the minimum.");
  assert.deepEqual(designOf({ contrast: { checked: 0, failed: 0, unknown: 7 } }).contrast, { st: "info", headline: "Not checked", worst: null, unchecked: "All 7 text blocks sit on a picture or gradient and were not checked." });
  assert.equal(designOf({ contrast: { checked: 0, failed: 0, unknown: 1 } }).contrast.unchecked, "The one text block sits on a picture or gradient and was not checked.");
  assert.equal(designOf({ contrast: { checked: 0, failed: 0, unknown: 0 } }).contrast, null);
  const still = { ...DESIGN.motion, cssAnimations: [], cssAnimationCount: 0, hiddenUntilRevealed: 0, revealedOnScroll: 0, transitions: 0, reducedMotionRules: 0 };
  assert.deepEqual(designOf({ motion: still }).motion, { word: "Still", text: "No animation was found." });
  assert.match(designOf({ motion: { ...DESIGN.motion, reducedMotionRules: 0 } }).motion.text, /No setting found for visitors who ask for less motion\.$/);
});

test("design: no section without a measured reading; the facts' own copy is read when none is given", () => {
  assert.equal(sec(run({ design: { state: "not-measured", reason: "x" } }), "design"), undefined);
  assert.equal(sec(run({ design: null, facts: facts() }), "design"), undefined);
  assert.ok(sec(run({ facts: facts({ design: DESIGN }) }), "design"));
  assert.equal(sec(run({ design: { state: "measured", colours: [], contrast: null, motion: null, pageBg: null } }), "design"), undefined);
});

test("whatever a section draws in red is one of its ways: a red mark never sits under \"All good\"", () => {
  const loader = view({ biggest: "Loading", nameHit: null, way: null }, { intro: true });
  const reports = [
    run({ inspect: inspect({ ogImage: null, ogImageLoads: false, description: "", https: false }), facts: facts({ github: false, resume: false, contact: false, footer_year: 2020, privacy: privacy("no-consent-cookies"), project_links: { checked: 4, ok: 3, broken: 1, blocked: 0, items: LINK_ITEMS } }), firstFive: firstFive(loader, loader), psi: lh(9000), psiDesktop: lh(7000), design: DESIGN }),
    run({ inspect: inspect(), facts: facts(), firstFive: PRARIT, psi: lh(1200), psiDesktop: lh(600), design: { ...DESIGN, contrast: { checked: 9, failed: 0, unknown: 0 } } }),
    run({ inspect: inspect({ customDomain: false }), facts: facts({ project_links: { checked: 0, ok: 0, broken: 0, blocked: 0 } }) }),
  ];
  /** How many things a section draws as failing. */
  const reds = (s) => {
    const d = s.data;
    if (s.id === "first5") return d.views.filter((v) => v.checks.some((c) => c.st === "no")).length;
    if (s.id === "basics") return d.tiles.filter((t) => t.st === "no").length + (d.share?.st === "no" ? 1 : 0);
    if (s.id === "projects") return (d.none ? 1 : 0) + (d.links?.bad > 0 ? 1 : 0);
    if (s.id === "design") return d.contrast?.st === "no" ? 1 : 0;
    return 0;
  };
  for (const r of reports) {
    for (const s of r.sections) {
      if (s.id === "speed") continue;
      assert.equal(s.fixes, reds(s), `${s.id}: ${s.fixes} to fix, ${reds(s)} drawn in red`);
    }
    assert.equal(r.sections.reduce((n, s) => n + s.fixes, 0), r.ways.reduce((n, w) => n + (w.count ?? 1), 0));
    for (const w of r.ways) assertWayCopy(w);
  }
  assert.ok(reports[0].ways.length >= 12 && reports[1].ways.length === 0);
});

test("it is the profile (owner, 2026-12-08): no launch switch, no second page, and the old address redirects for good", () => {
  const root = path.join(import.meta.dirname, "..");
  for (const f of ["wrangler.jsonc", "cloudflare-env.d.ts", "next.config.ts", "scripts/test-e2e.sh", "worker/index.ts"]) {
    assert.ok(!fs.readFileSync(path.join(root, f), "utf8").includes("PROFILE_NEXT"), `${f} has no PROFILE_NEXT`);
  }
  for (const gone of ["lib/profile-next/flag.ts", "lib/profile-next/origin.mjs", "app/p/[slug]/next", "app/p/[slug]/profile-v2.tsx"]) {
    assert.ok(!fs.existsSync(path.join(root, gone)), `${gone} is gone`);
  }
  const config = fs.readFileSync(path.join(root, "next.config.ts"), "utf8");
  assert.match(config, /\{ source: "\/p\/:slug\/next", destination: "\/p\/:slug", permanent: true \}/);
  assert.match(config, /\{ source: "\/p\/:slug\/next\/card", destination: "\/p\/:slug\/card", permanent: true \}/);
  // No header marks any profile address noindex: the page's own metadata decides (lib/profile-seo.ts indexable).
  assert.ok(!/source: "\/p\/[^"]*", headers: noindex/.test(config));
  // The page is the new profile whatever TOOLS_ENABLED says.
  const page = fs.readFileSync(path.join(root, "app", "p", "[slug]", "page.tsx"), "utf8");
  assert.match(page, /<ProfileNext d=\{d\}/);
  assert.ok(!page.includes("toolsEnabled"));
});

test("the right rail's newsletter card follows the blog's sign-up switch, never a constant of its own", () => {
  const dir = path.join(import.meta.dirname, "..", "components", "profile-next");
  const page = fs.readFileSync(path.join(dir, "ProfileNext.tsx"), "utf8");
  const rail = fs.readFileSync(path.join(dir, "Rail.tsx"), "utf8");
  assert.ok(!/NEWSLETTER_ON|TODO\(#345\)/.test(page), "no hard-coded switch left");
  assert.match(page, /<Rail \/>/);
  // NewsletterSignup itself asks GET /api/newsletter/status in the browser and renders nothing while it is off.
  assert.match(rail, /<NewsletterSignup form="sidebar" layout="stack"/);
  assert.ok(!/\bon\s*[:}]|if \(!on\)/.test(rail), "the card takes no on/off prop of its own");
});

test("no ways to improve: the heading does not say so while the Speed section still lists savings", () => {
  const clean = run({ inspect: inspect(), facts: facts(), psi: psi(GOOD) });
  assert.deepEqual(noWaysWords(clean.sections), { title: "Nothing to improve", note: null });
  const savings = run({ inspect: inspect(), facts: facts(), psi: psi(GOOD, { fixes: [{ id: "image-delivery-insight", title: "Images", tip: "Resize them.", category: "performance", savings: "Est savings of 499 KiB" }] }) });
  assert.deepEqual(savings.ways, [], "every check passes");
  assert.equal(sec(savings, "speed").data.devices[0].slow.length, 1, "and Speed lists the saving");
  assert.deepEqual(noWaysWords(savings.sections), { title: "Nothing you need to fix", note: "Speed, below, lists extra things you could do if you like." });
});
