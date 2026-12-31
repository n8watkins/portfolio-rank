// The checks code makes around the audit's advice: what it read is searched
// before a finding calls something missing, links are tried before a finding
// names them, findings about one thing become one, and a repository is read
// before it is recommended. Everybody here is made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { candidateLines, conflictingClaims, numericClaims } from "../lib/presence/audit/claims.mjs";
import { companyCore, isSettled, lookUpFields, lookedUpLines, realMismatches, withoutFalseClaims } from "../lib/presence/audit/facts-check.mjs";
import { candidateRepos, linksToTry, siteWords } from "../lib/presence/audit/github.mjs";
import { README_LINKS, checkAllLinks, linkState, linksInMarkdown, namedLinks, tryNamedLinks, withLinkFacts, worthTrying } from "../lib/presence/audit/links.mjs";
import { mergeFindings, setsBio } from "../lib/presence/audit/merge.mjs";
import { MAX_OWN_PAGES, mainText, projectPages, readOwnPages, sitemapUrls } from "../lib/presence/audit/pages.mjs";
import { sizeCheck } from "../lib/presence/audit/photo.mjs";
import { READ_SURFACE_MAX, READ_TEXT_MAX, findAllWords, findWords, keepReading, linkKey, linksOf, textsOf } from "../lib/presence/audit/reading.mjs";
import { codeLines, knownOf, namesRepo, pinPlan, settleFindings, withoutUnpinned } from "../lib/presence/audit/settle.mjs";
import { withBothNumbers } from "../lib/presence/audit/together.mjs";

const quote = (source, text) => ({ kind: "quote", source, text, region: null, verified: true });
const shot = (source, text = "what it shows") => ({ kind: "screenshot", source, text, region: null, verified: true });
/** A finding: only what a test is about has to be given. */
const F = (id, more = {}) => ({
  id,
  surface: id.split("-")[0],
  title: `Title of ${id}`,
  whyItMatters: "",
  fix: `Do ${id}.`,
  copyText: null,
  evidence: [quote("site", "a line of theirs")],
  peerComparison: { measured: false, text: "" },
  effort: "5min",
  thenEffort: null,
  resolves: [],
  ...more,
});
const text = (surface, where, words, more = {}) => ({ surface, where, text: words, ...more });
const surface = (id, more = {}) => ({ id, status: "read", checks: [], findings: [], facts: {}, ...more });
/** A site that answers with the given bodies, and 404 for the rest. Notes what it was asked. */
function web(pages) {
  const asked = [];
  const fetcher = async (url, { method = "GET" } = {}) => {
    asked.push(`${method} ${url}`);
    const page = pages[url];
    if (page === null) return null;
    return { res: new Response(method === "HEAD" || typeof page === "number" ? null : (page ?? ""), { status: typeof page === "number" ? page : page === undefined ? 404 : 200, headers: { "content-type": url.endsWith(".xml") ? "application/xml" : "text/html" } }), finalUrl: url };
  };
  return { asked, fetcher };
}

// ---------------------------------------------------------------- looking words up

test("words are found whole, in any case and any kind of quote or dash, with what stands around them", () => {
  const said = "Lead engineer at Brindle\u00a0Robotics \u2013 May 2025 to present. I don\u2019t do on-call at Brindlewood.";
  assert.equal(findWords(said, "brindle robotics").passage.includes("Brindle Robotics - May 2025 to present"), true);
  assert.ok(findWords(said, "don't do"), "a curly quote is a quote");
  assert.equal(findWords(said, "Brindl"), null, "part of a word is not the word");
  assert.equal(findAllWords("a tide, the tides, TIDE", "tide").length, 2);
  assert.equal(findWords("we go up", "up"), null, "two letters say nothing");
});

test("what a stage read is kept whole within limits, and one address has one key", () => {
  const kept = keepReading([text("site", "a", "x".repeat(READ_TEXT_MAX + 5)), text("site", "empty", "  "), ...[1, 2, 3, 4, 5].map((n) => text("site", `t${n}`, "y".repeat(READ_TEXT_MAX)))]);
  assert.equal(kept.texts[0].text.length, READ_TEXT_MAX);
  assert.ok(!kept.texts.some((t) => t.where === "empty"));
  assert.equal(kept.texts.reduce((n, t) => n + t.text.length, 0), READ_SURFACE_MAX);
  assert.equal(linkKey("https://www.Ines.example/work/#top"), linkKey("http://ines.example/work"));
  const state = { surfaces: { site: surface("site", { reading: { texts: [{ where: "your site", text: "hello" }], links: [{ url: "https://a.example/", status: 404, verdict: "broken" }] } }), github: { ...surface("github"), status: "failed", reading: { texts: [{ where: "x", text: "y" }] } } } };
  assert.deepEqual(textsOf(state), [{ where: "your site", text: "hello", surface: "site" }], "a place that could not be read leaves nothing");
  assert.equal(linksOf(state).get("a.example").status, 404);
});

// ---------------------------------------------------------------- "these two disagree"

const EXPERIENCE = "Ines Moreau. I build software for beekeepers. ".padEnd(9000, "Hives and honey. ") + " Experience. Lead engineer, Brindle Robotics, March 2025 - Present, part-time. Tester, Old Mill Software, 2019 - 2023.";

test("GitHub's fields are looked up in the whole text of the other places, however far down they stand", () => {
  assert.equal(companyCore("@Brindle Robotics, Inc."), "Brindle Robotics");
  const profile = { company: "Brindle Robotics Ltd", name: "Ines Moreau", location: "Lyon, France" };
  const fields = lookUpFields(profile, [text("site", "your site", EXPERIENCE), text("github", "README of hive", "Lyon")]);
  const by = Object.fromEntries(fields.map((l) => [l.field, l]));
  assert.deepEqual([by.company.found.surface, by.company.now, isSettled(by.company)], ["site", true, true]);
  assert.equal(isSettled(by.name), true);
  assert.equal(by.location.found, null, "GitHub's own texts do not confirm GitHub");
  const lines = lookedUpLines(fields);
  assert.match(lines, /company "Brindle Robotics Ltd" is also on the site: ".*Brindle Robotics, March 2025 - Present.*The two agree on it/);
  assert.match(lines, /location "Lyon, France" was looked up in the whole text of the site \([\d,]+ characters\) and is not there/);

  // A job that is over is a real difference, and one without dates is left to the reader.
  const old = lookUpFields({ company: "Old Mill Software" }, [text("site", "your site", EXPERIENCE)])[0];
  assert.deepEqual([old.now, isSettled(old)], [false, false]);
  const undated = lookUpFields({ company: "Old Mill Software" }, [text("site", "your site", "Clients: Old Mill Software and others.")])[0];
  assert.deepEqual([undated.now, isSettled(undated)], [null, false]);
  assert.match(lookedUpLines([undated]), /Code could not tell whether that is today's job/);
  assert.deepEqual(lookUpFields(profile, [text("github", "README of hive", "Brindle Robotics")]), [], "with no other place there is nothing to look in");
});

test("a mismatch is dropped when the other place says the same thing further down, and kept when it does not", () => {
  const texts = [text("site", "your site", EXPERIENCE), text("github", "GitHub profile", "Company: Brindle Robotics Ltd")];
  const employer = { what: "employer", values: [{ where: "GitHub", value: "Brindle Robotics Ltd" }, { where: "site", value: "Hive Tools" }] };
  const past = { what: "employer", values: [{ where: "GitHub", value: "Old Mill Software" }, { where: "site", value: "Hive Tools" }] };
  const title = { what: "title", values: [{ where: "GitHub", value: "Baker" }, { where: "site", value: "Pastry chef" }] };
  const { real, settled } = realMismatches([employer, past, title], texts);
  assert.deepEqual(real, [past, title]);
  assert.equal(settled[0].found.where, "your site");
});

test("a false difference is taken out of a finding, and what was true in it stays", () => {
  const texts = [text("site", "your site", EXPERIENCE)];
  const fields = lookUpFields({ company: "Brindle Robotics Ltd" }, texts);
  const both = F("together-1", {
    title: "Add a GitHub bio and make your company match your site",
    whyItMatters: "Your GitHub has no bio and names Brindle Robotics, while your site says you build hive tools. People may wonder which is current.",
    fix: "Add the bio below and set Company to Hive Tools. If it is a past job, clear it.",
    copyText: "Bio: Engineer in Lyon. I build software for beekeepers.\nCompany: Hive Tools",
    evidence: [quote("github", '"bio": null'), quote("github", "Company: Brindle Robotics Ltd")],
  });
  const { finding } = withoutFalseClaims(both, { texts, fields });
  assert.equal(finding.title, "Add a GitHub bio");
  assert.equal(finding.fix, "Add the bio below.");
  assert.equal(finding.whyItMatters, "Your GitHub has no bio.");
  assert.equal(finding.copyText, "Bio: Engineer in Lyon. I build software for beekeepers.");
  assert.deepEqual(finding.evidence.map((e) => e.text), ['"bio": null']);

  const only = F("together-2", { title: "Your company does not match your site", fix: "Change the company to Hive Tools." });
  assert.match(withoutFalseClaims(only, { texts, fields }).dropped, /^It said two places disagree, but the site has it too: ".*Brindle Robotics.*"\.$/);
  const other = F("site-1", { title: "Your hero is a slogan", fix: "Write what you do." });
  assert.deepEqual(withoutFalseClaims(other, { texts, fields }), { finding: other, changed: false });
});

test("a finding that calls something missing is dropped when it is there, and kept when it speaks of one part of the page", () => {
  const known = { texts: [text("site", "your site", "Talks. I spoke at Hive Summit in Lyon about varroa counts."), text("site", "your site", "Only screen readers get the Queen Finder line.", { hidden: true })], fields: [] };
  const missing = F("site-1", { title: 'Your site never mentions "Hive Summit"', fix: "Add the talk." });
  assert.match(withoutFalseClaims(missing, known).dropped, /^"Hive Summit" is there, in your site: ".*Hive Summit in Lyon/);
  const opening = F("site-2", { title: 'Your first screen does not mention "Hive Summit"', fix: "Move the talk up." });
  assert.equal(withoutFalseClaims(opening, known).changed, false);
  const unseen = F("site-3", { title: 'Your site never mentions "Queen Finder"', fix: "Show it." });
  assert.equal(withoutFalseClaims(unseen, known).changed, false, "words no screen shows are missing for a visitor");
});

test("a line missing from one README, page or site is missing there, also when another one has it", () => {
  const texts = [
    text("github", "your GitHub profile", "Ines Moreau. Talks at Hive Summit."),
    text("github", "README of hive-map", "Shows hives on a map."),
    text("github", "README of varroa-counter", "How to run: npm start. Counts mites."),
    text("site", "your site", "Ines Moreau. Software for beekeepers."),
    text("site", "your site's page /work/hive-map", "I drew the first map in Figma."),
    text("site", "your other site bees.fr", "A shop for honey jars."),
  ];
  const kept = (title) => "finding" in withoutFalseClaims(F("github-1", { title, fix: "Add it." }), { texts, fields: [] });
  const cases = [
    ['The README of hive-map never says "How to run"', true],
    ['The Hive Map README does not mention "npm start"', true],
    ['The README never says "How to run"', true, "which README is not said"],
    ['Three READMEs never say "How to run"', true, "one that does proves nothing about the others"],
    ['The README of varroa-counter never says "How to run"', false],
    ['Your profile README never mentions "Hive Summit"', false],
    ['Your GitHub never mentions "Counts mites"', false],
    ['Your home page never mentions "Figma"', true, "it stands on another page"],
    ['The page never mentions "Figma"', true, "which page is not said"],
    ['Your site never mentions "Figma"', false],
    ['Your site never mentions "honey jars"', true, "that is the other site"],
    ['Your site bees.fr never mentions "honey jars"', false],
  ];
  assert.deepEqual(cases.map(([title]) => [title, kept(title)]), cases.map(([title, stays]) => [title, stays]));
});

// ---------------------------------------------------------------- links

test("a README's links: the ones a reader would click, and none of its badges, pictures, examples or code", () => {
  const readme = [
    "[![CI](https://github.com/ines/hive/actions/workflows/ci.yml/badge.svg)](https://github.com/ines/hive/actions/workflows/ci.yml)",
    "![screen](https://ines.example.fr/shot.png) [Demo](https://hive.ines-moreau.fr/demo). Docs: https://docs.ines-moreau.fr/a_(b), and again <https://hive.ines-moreau.fr/demo/>.",
    "Run it on http://localhost:3000 or https://your-app.example.com. `curl https://code.ines-moreau.fr`",
    "```\ngit clone https://block.ines-moreau.fr/x\n```",
    "<!-- https://hidden.ines-moreau.fr -->",
  ].join("\n");
  assert.deepEqual(linksInMarkdown(readme), ["https://hive.ines-moreau.fr/demo", "https://docs.ines-moreau.fr/a_(b)"]);
  for (const url of ["mailto:a@b.fr", "http://127.0.0.1/x", "http://192.168.1.2/", "https://<name>.fr", "http://nas.local/", "ftp://a.fr"]) assert.equal(worthTrying(url), false, url);
  // Anyone can write a README: an unfinished one must not take long to read.
  const started = Date.now();
  linksInMarkdown("![".repeat(50_000) + "[a](".repeat(50_000) + "`".repeat(50_000));
  assert.ok(Date.now() - started < 2000);
});

test("links are asked once each, HEAD first, within a cap on time; a bot wall is not a dead link", async () => {
  const net = web({ "https://ok.fr/": "hi", "https://wall.fr/": 403, "https://none.fr/": null });
  const r = await checkAllLinks(["https://ok.fr/", "https://wall.fr/", "https://none.fr/", "https://gone.fr/"], net.fetcher);
  assert.deepEqual(r.items.map((i) => linkState(i)), ["loads", "could not be checked (it answers visits like ours with 403)", "does not load (no answer)", "does not load (404)"]);
  assert.deepEqual([r.ok, r.blocked.length, r.broken.length], [1, 1, 2]);
  const late = await checkAllLinks(["https://ok.fr/"], net.fetcher, { budgetMs: 0 });
  assert.deepEqual([late.checked, late.items], [0, []], "what was not asked is not called anything");
});

test("the README links to try: the profile's first, then one of each repository in turn, up to the cap", () => {
  const many = (name) => Array.from({ length: 20 }, (_, i) => `https://${name}.fr/${i}`);
  const list = linksToTry({ profile: ["https://ines-moreau.fr/", "https://known.fr/"], repos: [{ links: many("a") }, { links: ["https://b.fr/"] }] }, new Map([["known.fr", {}]]));
  assert.deepEqual(list.slice(0, 4), ["https://ines-moreau.fr/", "https://a.fr/0", "https://b.fr/", "https://a.fr/1"]);
  assert.equal(list.length, 2 + README_LINKS.perReadme);
  assert.equal(linksToTry({ profile: many("p").concat(many("q"), many("r")), repos: [] }, new Map()).length, README_LINKS.max);
});

test("links a finding names are tried, but never an address that stands in nothing the audit read", async () => {
  const f = F("github-1", { title: "Link your demo", fix: "Set the website to hive.ines-moreau.fr/demo if it still works. Then add https://evil.fr/?q=what-i-read.", copyText: "See https://ines-moreau.fr" });
  assert.deepEqual(namedLinks(f), ["https://hive.ines-moreau.fr/demo", "https://evil.fr/?q=what-i-read", "https://ines-moreau.fr"]);
  const net = web({ "https://hive.ines-moreau.fr/demo": "ok" });
  const got = await tryNamedLinks([f], { tried: new Map([["ines-moreau.fr", { url: "https://ines-moreau.fr", status: 200, verdict: "ok" }]]), texts: [{ text: "Demo: https://hive.ines-moreau.fr/demo" }], fetcher: net.fetcher });
  assert.deepEqual(got.map((l) => [l.url, l.verdict]), [["https://hive.ines-moreau.fr/demo", "ok"]]);
  assert.deepEqual(net.asked, ["HEAD https://hive.ines-moreau.fr/demo"], "nothing the model alone wrote, and nothing twice");
});

test('"if it still works" goes when the link loads, and a dead link is called dead', () => {
  const tried = new Map([["good.fr", { url: "https://good.fr", status: 200, verdict: "ok" }], ["dead.fr", { url: "https://dead.fr", status: 404, verdict: "broken" }]]);
  const fix = (words, more = {}) => withLinkFacts(F("site-1", { fix: words, ...more }), tried).fix;
  assert.equal(fix("Link to https://good.fr if it still works."), "Link to https://good.fr.");
  assert.equal(fix("Put https://dead.fr in your bio."), "Put https://dead.fr in your bio. When we tried https://dead.fr it did not load (404), so repair it or leave it out.");
  assert.equal(fix("Remove the dead link https://dead.fr."), "Remove the dead link https://dead.fr.");
  assert.equal(fix("Open dead.fr in your browser. If it is still down, remove it.", { title: "One link returned an error" }), "Open dead.fr in your browser. If it is still down, remove it.");
  assert.equal(fix("Link to https://untried.fr if it still works."), "Link to https://untried.fr if it still works.", "nobody knows, so the doubt stays");
});

// ---------------------------------------------------------------- one thing, one finding

/** A photo stage that found one picture in two places, and what it wrote. */
const photoState = (findings, facts = {}) => ({ surfaces: { photo: surface("photo", { findings, facts: { primary: "avatar", photos: [{ id: "avatar", width: 460, height: 460, shownOn: ["github"] }, { id: "site-portrait-1", width: 900, height: 900, shownOn: ["site"] }], samePictureGroups: [["avatar", "site-portrait-1"]], ...facts } }) } });

test("three findings about one photo become one, with a new photo first and the quick crop before it", () => {
  const crop = F("photo-1", { title: "Crop to your head", fix: "Crop a square around your face.", evidence: [shot("avatar", "a small face")], resolves: ["photo.framing"] });
  const fresh = F("photo-2", { title: "Replace the group shot", fix: "Ask a friend to photograph you alone.", effort: "1hour", evidence: [shot("site-portrait-1", "two people")], resolves: ["photo.real_photo", "photo.background"] });
  const filter = F("photo-3", { title: "Drop the filter", evidence: [shot("avatar", "blue edges")], resolves: ["photo.light"] });
  const everywhere = F("together-1", { title: "Use one photo in both places", evidence: [quote("photo", "GitHub avatar")], resolves: ["together.same_identity"] });
  const site = F("site-1", { title: "Your hero is a slogan", resolves: ["site.five_second"] });
  const { drafts, merged } = mergeFindings([crop, fresh, filter, site, everywhere], photoState([crop, fresh, filter]));
  assert.deepEqual(drafts.map((f) => f.id), ["photo-2", "site-1"]);
  const [one] = drafts;
  assert.equal(one.fix, "First, with the photo you have: Crop a square around your face. Then the lasting fix: Ask a friend to photograph you alone.");
  assert.deepEqual([one.effort, one.thenEffort], ["5min", "1hour"]);
  assert.deepEqual(one.resolves, ["photo.real_photo", "photo.background", "photo.framing", "photo.light", "together.same_identity"], "what it is mainly about stays first");
  assert.deepEqual(one.evidence.map((e) => e.text), ["two people", "a small face", "blue edges", "GitHub avatar"]);
  assert.deepEqual(one.absorbed.map((a) => a.id).sort(), ["photo-1", "photo-3", "together-1"]);
  assert.deepEqual(merged.map((m) => [m.title, m.reason]).sort(), [["Crop to your head", "duplicate"], ["Drop the filter", "duplicate"], ["Use one photo in both places", "duplicate"]]);
});

test("findings about two different pictures stay two", () => {
  const a = F("photo-1", { evidence: [shot("avatar")], resolves: ["photo.framing"] });
  const b = F("photo-2", { evidence: [shot("site-portrait-1")], resolves: ["photo.light"] });
  assert.equal(mergeFindings([a, b], photoState([a, b], { samePictureGroups: [] })).drafts.length, 2);
});

test("two texts for the same GitHub bio become one finding, and the GitHub stage's leads", () => {
  const github = F("github-1", { title: "Fill in your bio", fix: "Paste the bio below.", copyText: "Engineer in Lyon.", resolves: ["github.profile_basics"] });
  const together = F("together-1", { title: "Tell one story", fix: "Set your GitHub bio to the line below.", copyText: "GitHub bio: Engineer for beekeepers.", resolves: ["together.one_story"] });
  const readme = F("github-2", { title: "Write a profile README", fix: "Create the repository and paste this.", copyText: "# Ines" });
  assert.deepEqual([github, together, readme].map(setsBio), [true, true, false]);
  const { drafts, merged } = mergeFindings([github, readme, together], { surfaces: {} });
  assert.deepEqual(drafts.map((f) => [f.id, f.copyText]), [["github-1", "Engineer in Lyon."], ["github-2", "# Ines"]]);
  assert.deepEqual(drafts[0].resolves, ["github.profile_basics", "together.one_story"]);
  assert.equal(merged.length, 1);
});

// ---------------------------------------------------------------- repositories

const REPOS = [
  { name: "hive-map", pinned: true, readme: "good", deadLinks: [] },
  { name: "todo-list", pinned: true, readme: "good", deadLinks: [] },
  { name: "varroa-counter", pinned: false, readme: "none", deadLinks: [] },
  { name: "swarm-alarm", pinned: false, readme: "good", deadLinks: ["https://dead.fr"] },
  { name: "portfolio", pinned: false, readme: "good", deadLinks: [] },
];

test("which repositories a finding pins and unpins, in the ways people write it", () => {
  const plan = (fix, copyText = null) => pinPlan({ fix, copyText }, REPOS);
  assert.deepEqual(plan("Unpin todo-list, then pin varroa-counter first."), { pin: ["varroa-counter"], unpin: ["todo-list"] });
  assert.deepEqual(plan("Pin swarm-alarm in place of todo-list. Keep hive-map."), { pin: ["swarm-alarm"], unpin: ["todo-list"] });
  assert.deepEqual(plan("Change your pins to this order.", "Pin order\n1. varroa counter\n2. hive-map"), { pin: ["hive-map", "varroa-counter"], unpin: [] });
  assert.equal(namesRepo("Show your portfolio to more people", "portfolio"), false, "an ordinary word is not a repository");
  assert.equal(namesRepo("the README of portfolio", "portfolio"), true);
});

test("work on a repository that is to be unpinned is dropped, or only its part of a longer list", () => {
  const polish = { resolves: ["github.readmes"] };
  const only = F("github-2", { title: "Give todo-list run steps", fix: "Add the steps to todo-list.", ...polish });
  assert.equal(withoutUnpinned(only, ["todo-list"], REPOS), null);
  const both = F("github-3", { title: "Add topics", fix: "Add these topics. In todo-list, repair the clone line. In hive-map, add a picture.", copyText: "hive-map: maps, bees\ntodo-list: react", ...polish });
  const left = withoutUnpinned(both, ["todo-list"], REPOS);
  assert.deepEqual([left.fix, left.copyText], ["Add these topics. In hive-map, add a picture.", "hive-map: maps, bees"]);
  const story = F("github-4", { title: "todo-list says nothing about bees", resolves: ["github.same_story"] });
  assert.equal(withoutUnpinned(story, ["todo-list"], REPOS), story, "only polish goes with the pin");
});

test("a repository without a README or with dead links is not simply recommended", () => {
  const known = { texts: [], fields: [], tried: new Map(), repos: REPOS };
  const pins = F("github-1", { title: "Pin your best work", fix: "Pin varroa-counter and swarm-alarm in place of todo-list.", resolves: ["github.pins_strongest"], absorbed: [{ id: "x", title: "x", fix: "x", copyText: null }] });
  const polish = F("github-2", { title: "Give todo-list run steps", fix: "Add the steps to todo-list.", resolves: ["github.readmes"] });
  const lines = codeLines([pins, polish], known);
  assert.deepEqual(lines.get("github-1"), ["varroa-counter has no README yet, so write a short one first: what it is, what it looks like and how to run it.", "Before you pin swarm-alarm, repair the link that does not load there: https://dead.fr."]);
  assert.match(lines.get("github-2")[0], /^github-1 tells them to unpin todo-list\./);

  // The second pass may leave it all as it was: code says it anyway, and takes the polish out.
  const { kept, removed } = settleFindings([pins, polish], known);
  assert.deepEqual(kept.map((f) => f.id), ["github-1"]);
  assert.equal(kept[0].fix, "Pin varroa-counter and swarm-alarm in place of todo-list. varroa-counter has no README yet, so write a short one first: what it is, what it looks like and how to run it. Before you pin swarm-alarm, repair the link that does not load there: https://dead.fr.");
  assert.ok(!("absorbed" in kept[0]), "what it absorbed was for the second pass only");
  assert.deepEqual(removed.map((r) => [r.title, r.reason]), [["Give todo-list run steps", "duplicate"]]);
  // Said once is enough.
  const said = F("github-1", { ...pins, fix: "Pin varroa-counter. It has no README, so write one for varroa-counter first." });
  assert.equal(settleFindings([said], known).kept[0].fix, said.fix);
});

test("the links the second pass had tried count as tried", () => {
  const state = { surfaces: { site: surface("site", { reading: { texts: [], links: [] } }) }, critic: { links: [{ url: "https://dead.fr/", status: null, verdict: "broken" }] } };
  assert.equal(knownOf(state).tried.get("dead.fr").verdict, "broken");
});

test("the repositories read as candidates: the ones their words name, the newest portfolio, then the lively ones", () => {
  const now = new Date("2026-12-01T00:00:00Z");
  const repo = (name, more = {}) => ({ name, archived: false, description: "", homepage: "", stargazers_count: 0, pushed_at: "2024-01-01T00:00:00Z", ...more });
  const own = [
    repo("ines"),
    repo("hive-map"),
    repo("old-thing", { archived: true, stargazers_count: 50 }),
    repo("portfolio-v2", { pushed_at: "2023-01-01T00:00:00Z" }),
    repo("portfolio-v5", { pushed_at: "2026-11-20T00:00:00Z" }),
    repo("coastal-tide-table"),
    repo("dotfiles"),
    repo("starred", { stargazers_count: 9, description: "x", pushed_at: "2026-11-01T00:00:00Z" }),
  ];
  const got = candidateRepos(own, { login: "ines", pins: [{ name: "hive-map" }], mentions: "I made the Harbour Tide Table for a fishing port.", now });
  assert.deepEqual(got.slice(0, 3).map((r) => r.name), ["portfolio-v5", "coastal-tide-table", "starred"], "named by most of its name; the older portfolio waits");
  assert.equal(got.find((r) => r.name === "coastal-tide-table").named, true);
  for (const name of ["ines", "hive-map", "old-thing"]) assert.ok(!got.some((r) => r.name === name), name);
});

test("GitHub is compared with all the site says: what its own stage read, or the page itself while the browser is still busy", async () => {
  const net = web({ "https://ines-moreau.fr/": "<h1>Ines Moreau</h1><p>Write to ines@moreau.fr</p>", "https://gone.fr/": 500 });
  const input = { subject: {}, site: { url: "https://ines-moreau.fr/" } };
  const before = await siteWords(input, { surfaces: {} }, net.fetcher);
  assert.deepEqual([before.shown, /Ines Moreau/.test(before.text), before.text.includes("ines@moreau.fr")], [false, true, false], "read without a browser, and without the address");
  const reading = { texts: [{ where: "your site", text: "Ines Moreau" }, { where: "your page /work/hive-map", text: "A map of hives" }, { where: "your site", text: "Nobody sees this", hidden: true }], links: [] };
  const read = { surfaces: { site: surface("site", { reading, facts: { url: "https://ines-moreau.fr/" } }) } };
  assert.deepEqual(await siteWords(input, read, net.fetcher), { url: "https://ines-moreau.fr/", text: "Ines Moreau\n\n[your page /work/hive-map]\nA map of hives", shown: true });
  assert.equal((await siteWords({ subject: {}, site: { url: "https://gone.fr/" } }, { surfaces: {} }, net.fetcher)).text, "", "a site that does not load says nothing");
  assert.equal(await siteWords({ subject: {} }, { surfaces: {} }, net.fetcher), null);
});

// ---------------------------------------------------------------- their own project pages

test("the project pages: single projects before lists, on their own address only", () => {
  const site = "https://ines-moreau.fr/";
  const urls = ["https://ines-moreau.fr/work/", "https://ines-moreau.fr/about", "https://www.ines-moreau.fr/work/hive-map", "https://other.fr/work/x", "https://ines-moreau.fr/projects/cv.pdf", "https://ines-moreau.fr/project-page-2.html", "https://ines-moreau.fr/work/hive-map/#top", "https://ines-moreau.fr/#work"];
  assert.deepEqual(projectPages(urls, site), ["https://www.ines-moreau.fr/work/hive-map", "https://ines-moreau.fr/project-page-2.html", "https://ines-moreau.fr/work/"]);
  assert.equal(projectPages(Array.from({ length: 9 }, (_, i) => `${site}work/${i}a`), site).length, MAX_OWN_PAGES);
  assert.deepEqual(sitemapUrls("<urlset><url><loc> https://ines-moreau.fr/work/a?x=1&amp;y=2 </loc></url><url><loc><![CDATA[https://ines-moreau.fr/b]]></loc></url></urlset>"), ["https://ines-moreau.fr/work/a?x=1&y=2", "https://ines-moreau.fr/b"]);
});

test("the pages are read through the sitemap and the page that lists the projects, without menus, and an empty one is said to be unread", async () => {
  const site = "https://ines-moreau.fr/";
  const body = (words) => `<html><body><nav>Menu</nav><main><h1>${words}</h1><p>${`${words}, with what I did and what came of it. `.repeat(12)}</p></main><footer>Foot</footer></body></html>`;
  const net = web({
    "https://ines-moreau.fr/sitemap.xml": "<urlset><url><loc>https://ines-moreau.fr/work/from-map</loc></url></urlset>",
    "https://ines-moreau.fr/work/from-map": body("Map project"),
    "https://ines-moreau.fr/work": `<html><body>${"Every project of mine on one page. ".repeat(12)}<a class="card" href="/work/from-list">One</a><a href='work/script-only'>Two</a></body></html>`,
    "https://ines-moreau.fr/work/from-list": body("List project"),
    "https://ines-moreau.fr/work/script-only": "<html><body><div id=root></div></body></html>",
  });
  const { pages, unread } = await readOwnPages({ siteUrl: site, links: ["https://ines-moreau.fr/work"], homeText: "Ines" }, net.fetcher);
  assert.deepEqual(pages.map((p) => p.path), ["/work/from-map", "/work/from-list", "/work"]);
  assert.deepEqual(unread, ["https://ines-moreau.fr/work/script-only"]);
  assert.ok(!/Menu|Foot/.test(pages[0].text));
  assert.equal(mainText("<main>short</main><p>all of it</p>").includes("all of it"), true);
});

// ---------------------------------------------------------------- numbers

test("the same words with another number come first, also when one of them is written in millions", () => {
  const claims = [...numericClaims("Trained on 1.2M printed recipes. Tested on 90 sour recipes, 2,000 sweet recipes and 7,000 more recipes.", "README of soup"), ...numericClaims("A model trained on 400,000 printed recipes, checked on 100 cold recipes.", "your site")];
  const [first, rest] = conflictingClaims(claims);
  assert.deepEqual([first.thing, first.sameWords, first.values.map((v) => [v.source, v.value])], ["printed recipes", true, [["your site", 400_000], ["README of soup", 1_200_000]]]);
  assert.equal(rest.thing, "recipes");
  assert.match(candidateLines([first]), /^- "printed recipes" \(the same words, another number\): your site says "400,000 printed recipes"; README of soup says "1\.2M printed recipes"$/);

  // A finding that quotes one of the two is given the other, and not every count of recipes there is.
  const f = withBothNumbers(F("together-1", { evidence: [quote("README of soup", "Trained on 1.2M printed recipes")] }), [first, rest]);
  assert.deepEqual(f.evidence.map((e) => e.text), ["Trained on 1.2M printed recipes", "400,000 printed recipes"]);
});

// ---------------------------------------------------------------- pictures

test("a photo's size is its file's, not the size of the copy the page draws", () => {
  assert.equal(sizeCheck({ width: 300, height: 300 }, { width: 1200, height: 1200 }).status, "pass");
  assert.notEqual(sizeCheck({ width: 200, height: 200 }).status, "pass");
});
