// The discovery pipeline (pipeline/discovery, docs/DISCOVERY.md) on a
// throwaway in-memory database, with stand-ins for every source and every
// page: normalize, the seen-check, the filter, the watermark and one whole
// run. No network, and no Gemini. The route, the listing and the trial are
// in tests/discovery-listing.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@libsql/client";
import { DISCOVERY_TABLES, addFound, ensureDiscoveryTables, queue, reopenDue, seenKey, seenMany, seenNotes, settle } from "../lib/discovery/sites.mjs";
import { extractLinks, normalizeCandidate } from "../pipeline/discovery/normalize.mjs";
import { filterPage, noteLabels, notesOf, pageLanguage } from "../pipeline/discovery/filter.mjs";
import { fieldOf, techHits } from "../pipeline/discovery/scope.mjs";
import { isDue, moveWatermark, readWatermark } from "../pipeline/discovery/watermark.mjs";
import { checkPage, englishVersion, evidenceOf, judgePage, parsePage, readmeTemplate, robotsBlocksRoot } from "../pipeline/discovery/check.mjs";
import { confidence, signalsOf } from "../pipeline/discovery/confidence.mjs";
import { route } from "../pipeline/discovery/route.mjs";
import { plan } from "../pipeline/discovery/sources/github.mjs";
import { postLinks } from "../pipeline/discovery/sources/hn.mjs";
import { dataJsUrls, isADevUrl, readIsADev, yamlUrl } from "../pipeline/discovery/sources/lists.mjs";
import { SOURCES, discoveryCaps, foundRows, markdownSummary, newItems, runDiscovery } from "../pipeline/discovery/run.mjs";
import { checkReason, pilotVerdict, sourceOf } from "../scripts/discovery-import.mjs";

const fresh = async () => {
  const db = createClient({ url: ":memory:" });
  await db.batch(DISCOVERY_TABLES, "write");
  return db;
};
const NOW = new Date("2026-11-13T22:00:00Z");

// ---------------------------------------------------------------- normalize

test("normalize: one spelling per site, platforms and private hosts refused", () => {
  const n = (u, o) => normalizeCandidate(u, o);
  for (const u of ["jane.dev", "http://www.Jane.dev/", "https://jane.dev/index.html", "https://jane.dev/?utm_source=x#top", "https://jane.dev/."]) {
    assert.deepEqual([n(u).ok, n(u).url, n(u).key], [true, "https://jane.dev/", "jane.dev"], u);
  }
  assert.equal(n("https://jane.github.io/portfolio/").url, "https://jane.github.io/portfolio");
  assert.equal(n("https://blog.jane.dev/posts/1", { root: true }).url, "https://blog.jane.dev/");
  for (const u of ["https://github.com/jane", "https://www.linkedin.com/in/jane", "https://linktr.ee/jane", "https://jane.notion.site/x", "https://medium.com/@jane", "https://crates.io/crates/x"]) assert.deepEqual(n(u), { ok: false, reason: "platform" }, u);
  for (const u of ["http://localhost:3000", "http://10.0.0.1/", "ftp://jane.dev", "", "not a url"]) assert.equal(n(u).ok, false, u);
});

test("normalize: links in Hacker News text are decoded and a roundup gives none", () => {
  const html = 'My site: <a href="https:&#x2F;&#x2F;jane.dev&#x2F;work">https:&#x2F;&#x2F;jane.dev&#x2F;work</a>. Code at https://github.com/jane.';
  assert.deepEqual(extractLinks(html), ["https://jane.dev/work", "https://github.com/jane"]);
  assert.deepEqual(postLinks(html), ["https://jane.dev/"]);
  assert.deepEqual(postLinks("https://a.dev https://b.dev https://c.dev"), []);
});

// ---------------------------------------------------------------- seen-check

test("seen-check: one indexed read per address, and existing rows are never overwritten", async () => {
  const db = await fresh();
  const items = [
    { url: "https://jane.dev/", source: "github", context: { repo: "jane/site" } },
    { url: "https://sam.dev/", source: "hn" },
  ];
  assert.equal(await addFound(db, items, { now: NOW }), 2);
  assert.equal(await addFound(db, [{ url: "https://www.jane.dev", source: "hn" }], { now: NOW }), 0);
  const seen = await seenMany(db, ["https://jane.dev", "https://nobody.dev/", "https://SAM.dev/"]);
  assert.deepEqual([...seen.entries()].sort(), [[seenKey("https://jane.dev/"), "found"], [seenKey("https://sam.dev/"), "found"]].sort());
  const q = await queue(db, "found", 10);
  assert.equal(q.length, 2);
  assert.deepEqual(q.find((r) => r.source === "github").work, { repo: "jane/site" });
  // The query plan reads the primary key, not the table.
  const planRows = (await db.execute({ sql: "EXPLAIN QUERY PLAN SELECT CAST(id AS TEXT) AS k, status FROM discovery_sites WHERE id IN (?, ?)", args: [1n, 2n] })).rows;
  assert.match(planRows.map((r) => String(r.detail)).join(" "), /INTEGER PRIMARY KEY/);
  await assert.rejects(addFound(db, [{ url: "https://x.dev/", source: "somewhere" }]));
});

test("seen-check: the list, the run and the seen-set each filter new items; hosts many people posted are marked", async () => {
  const db = await fresh();
  await addFound(db, [{ url: "https://old.dev/", source: "hn" }], { now: NOW });
  const listed = new Set(["listed.dev"]);
  const items = [
    { url: "https://listed.dev/", source: "github" },
    { url: "https://old.dev/", source: "github" },
    { url: "https://new.dev/", source: "github" },
    { url: "https://new.dev/", source: "github" },
    ...["a", "b", "c"].map((author) => ({ url: "https://library.dev/", source: "hn", author })),
  ];
  const out = await newItems(db, items, { listed });
  assert.deepEqual(out.map((i) => [i.url, Boolean(i.context?.sharedLink)]), [["https://new.dev/", false], ["https://library.dev/", true]]);
});

test("settle: a drop keeps its address (owner, 2026-12-14); a rechecked one comes back later, and after three failures is never looked at again", async () => {
  const db = await fresh();
  await addFound(db, ["tmpl", "dead", "keep"].map((s) => ({ url: `https://${s}.dev/`, source: "github", context: { repo: `x/${s}` } })), { now: NOW });
  const key = (s) => seenKey(`https://${s}.dev/`);
  await settle(db, [
    { key: key("tmpl"), status: "dropped", reason: "not_portfolio" },
    { key: key("dead"), status: "dropped", reason: "dead" },
    { key: key("keep"), status: "pending", work: { evidence: { title: "Keep" } } },
  ], { now: NOW });
  const rows = async () => (await db.execute("SELECT CAST(id AS TEXT) AS k, status, reason, url, recheck_at, tries FROM discovery_sites")).rows;
  const row = async (s) => (await rows()).find((r) => r.k === key(s));
  assert.deepEqual([(await row("tmpl")).url, (await row("tmpl")).recheck_at], ["https://tmpl.dev/", null]);
  assert.deepEqual([(await row("dead")).url, (await row("dead")).recheck_at], ["https://dead.dev/", "2027-02-11T22:00:00.000Z"]);
  // Working data goes with a drop, stays with a row still in the pipeline.
  const work = (await db.execute("SELECT COUNT(*) AS n FROM discovery_work")).rows[0].n;
  assert.equal(Number(work), 1);
  assert.deepEqual((await queue(db, "pending", 5))[0].work, { evidence: { title: "Keep" } });
  // Not due yet; then due: back to found. Each new failure waits longer, the third forgets it.
  assert.equal(await reopenDue(db, { now: NOW }), 0);
  const later = new Date("2027-02-12T00:00:00Z");
  assert.equal(await reopenDue(db, { now: later }), 1);
  assert.equal((await row("dead")).status, "found");
  await settle(db, [{ key: key("dead"), status: "dropped", reason: "dead" }], { now: later });
  assert.equal((await row("dead")).recheck_at, "2027-08-11T00:00:00.000Z");
  await reopenDue(db, { now: new Date("2027-09-01T00:00:00Z") });
  await settle(db, [{ key: key("dead"), status: "dropped", reason: "dead" }], { now: new Date("2027-09-01T00:00:00Z") });
  assert.deepEqual([(await row("dead")).url, (await row("dead")).recheck_at, Number((await row("dead")).tries)], ["https://dead.dev/", null, 3]);
});

// ---------------------------------------------------------------- filter

// Fixtures for the rules of 2026-12-13, one per kind of site the owner named.
const FIX = {
  dev: { title: "Jane Rivera | Software Engineer", description: "I build web apps with React and TypeScript.", text: "Hi, I'm Jane. I am a software engineer based in Austin. My projects and experience are below." },
  videoEditor: { title: "Sam Ortiz | Video Editor", description: "Video editor and colorist for documentaries and brands.", text: "Showreel. Selected work cut in Premiere Pro and DaVinci Resolve. Contact.", workLinks: ["vimeo"] },
  motion: { title: "Lea Brandt - Motion Designer", description: "Motion graphics and 3D animation in After Effects and Blender.", text: "Selected work and case studies." },
  pm: { title: "Priya Nair | Technical Project Manager", description: "Project management for software teams: agile delivery, scrum, roadmaps.", text: "Case studies of launches I led." },
  designer: { title: "Ana Kim | Product Designer", description: "UX and UI design for fintech apps.", text: "Case studies made in Figma.", workLinks: ["dribbble"] },
  data: { title: "Omar Haddad, Data Analyst", description: "Data analysis and dashboards in Power BI, Tableau and SQL.", text: "Projects." },
  qa: { title: "Lin Wu | QA Engineer", description: "Quality assurance and test automation.", text: "My work and experience." },
  spanish: { lang: "es", title: "María López | Desarrolladora", description: "Soy desarrolladora web con experiencia en proyectos para empresas", text: "Mis proyectos y contacto" },
  blog: { title: "Tom's Blog", description: "Thoughts on React, TypeScript and the web.", text: "Latest posts. Why I moved to Vite. Notes on CSS." },
  photographer: { title: "Ann Lee", description: "Wedding photographer in Ohio", text: "Book a session" },
};

test("filter: technical portfolios of every field pass with their field; template and language are notes", () => {
  const keep = (e) => {
    const f = filterPage(e);
    assert.equal(f.keep, true, `${e.title}: ${f.detail}`);
    return f;
  };
  assert.deepEqual(keep({ ...FIX.dev, lang: "en" }), { keep: true, priority: "normal", field: "software", notes: {}, trialRules: [] });
  // A video editor or a designer is not marked down for having no GitHub: their Vimeo or Dribbble counts.
  assert.equal(keep(FIX.videoEditor).field, "video");
  assert.equal(keep({ ...FIX.videoEditor, description: "", text: "Reel", title: "Sam Ortiz" }).field, "other");
  assert.equal(keep(FIX.motion).field, "motion_3d");
  assert.equal(keep(FIX.pm).field, "management");
  assert.equal(keep(FIX.designer).field, "design");
  assert.equal(keep(FIX.data).field, "data");
  assert.equal(keep(FIX.qa).field, "qa");
  // Not English: kept, with the language and whether an English version is linked.
  assert.deepEqual(keep(FIX.spanish).notes, { language: "es", englishVersion: null });
  assert.deepEqual(keep({ ...FIX.spanish, englishVersion: "hreflang" }).notes, { language: "es", englishVersion: "hreflang" });
  assert.equal(keep({ lang: "en", title: "João | Desenvolvedor", description: "Sou desenvolvedor com experiência em projetos web para empresas", text: "Meus projetos e contato" }).notes.language, "pt");
  assert.equal(keep({ title: "張偉 | 工程師", description: "我是一名軟件工程師，喜歡構建網站和應用程式", text: "我的項目" }).notes.language, "non-latin");
  // A template found by the code checks rides along as a note.
  assert.deepEqual(keep({ ...FIX.dev, template: "page:html5 up" }).notes, { template: "page:html5 up" });
  // Language detection itself is unchanged.
  assert.equal(pageLanguage({ lang: "de", title: "Max Muster", description: "", text: "React TypeScript" }), "de");
  assert.equal(pageLanguage({ lang: "ja", ...FIX.dev }), "en");
  assert.equal(keep({ title: "Bo Chen | Embedded engineer", description: "Firmware and FPGA work", text: "robotics projects" }).priority, "low");
});

test("filter: blogs, non-technical work, products and placeholders are left out, each with its reason", () => {
  const drop = (e) => {
    const f = filterPage(e);
    return f.keep ? "kept" : `${f.reason}:${f.detail}`;
  };
  assert.equal(drop(FIX.blog), "not_portfolio:blog_only");
  // A blog that also shows the person's work is a portfolio.
  assert.equal(drop({ ...FIX.blog, text: "My projects and experience. Latest posts." }), "kept");
  assert.equal(drop(FIX.photographer), "not_portfolio:not_technical");
  // A photographer who also edits video is technical work.
  assert.equal(drop({ ...FIX.photographer, description: "Wedding photographer and video editor in Ohio" }), "kept");
  assert.equal(drop({ title: "Ann Lee", description: "Hello", text: "Welcome to my corner" }), "not_portfolio:no_tech_signal");
  assert.equal(drop({ title: "Acme Analyzer - free SEO checker", description: "", text: "Try our tool" }), "not_portfolio:product");
  assert.equal(drop({ title: "My Portfolio", description: "Track stocks and dividends in one place", text: "asset allocation" }), "not_portfolio:investing");
  // Placeholder text is an unfinished page, looked at again later.
  assert.equal(drop({ title: "Ann Lee", description: "your name here, developer", text: "" }), "empty:placeholder_text");
});

test("scope: field words count in any language, and the field with the most words wins", () => {
  assert.equal(techHits("Desarrolladora web, React"), 2);
  assert.equal(techHits("разработчик"), 1);
  assert.equal(fieldOf("Software engineer: React, TypeScript, Node. Some CSS animation."), "software");
  assert.equal(fieldOf("Video editor. Premiere, DaVinci, showreel."), "video");
  assert.equal(fieldOf("Entwickler"), "software");
  // A designer's page in Russian, found in the dry run.
  assert.equal(fieldOf("Данил Гладков — Портфолио графического дизайнера"), "design");
  assert.equal(fieldOf("Hello"), null);
});

test("notes: coarse labels for the run summary", () => {
  assert.deepEqual(noteLabels({}), []);
  assert.deepEqual(noteLabels({ language: "es", englishVersion: null, template: "readme" }), ["template", "not_english", "no_english_version"]);
  assert.deepEqual(noteLabels({ language: "es", englishVersion: "link" }), ["not_english"]);
  assert.deepEqual(notesOf({ ...FIX.dev, template: null }), {});
});

// ---------------------------------------------------------------- code checks

const page = (body, head = "<title>Jane Rivera | Developer</title>") => `<!doctype html><html lang="en"><head>${head}</head><body>${body}</body></html>`;
const LONG = "I'm Jane Rivera, a software engineer. ".repeat(30);

test("code checks: dead, parked, empty and non-portfolio pages are dropped with a reason; a template is a note", () => {
  const base = { status: 200, type: "text/html", url: "https://jane.dev/", finalUrl: "https://jane.dev/" };
  const j = (o) => judgePage({ ...base, html: page(LONG + '<a href="https://github.com/jane">GitHub</a>'), ...o });
  assert.equal(j({}).reason, null);
  assert.equal(j({}).template, null);
  assert.deepEqual(j({ status: 404 }), { reason: "dead", detail: "http_404" });
  // A bot checkpoint hides the page from code: it goes to the owner, who can open it.
  assert.deepEqual(j({ status: 403, html: "<title>Just a moment...</title>" }), { reason: null, checkpoint: true });
  assert.deepEqual(j({ status: 429, html: "<title>Vercel Security Checkpoint</title>We're verifying your browser" }), { reason: null, checkpoint: true });
  assert.deepEqual(j({ status: 429, html: "Too many requests" }), { reason: "blocked", detail: "http_429" });
  assert.equal(j({ finalUrl: "https://www.linkedin.com/in/jane" }).detail, "redirects_to_platform");
  assert.equal(j({ html: page("This domain is for sale", "<title>jane.dev - domain for sale</title>") }).reason, "parked");
  assert.equal(j({ html: page("Hi") }).reason, "empty");
  assert.equal(j({ html: page("<div id=root></div><script src=a.js></script>", "<title>Vite + React</title>") }).detail, "default_title_js_shell");
  // Demo text left in is an unfinished page, looked at again later.
  assert.deepEqual(j({ html: page(LONG + " Lorem ipsum dolor sit amet") }), { reason: "empty", detail: "lorem_ipsum" });
  // Built from a template: passes, with the template noted.
  assert.deepEqual([j({ html: page(LONG + " Template by HTML Codex") }).reason, j({ html: page(LONG + " Template by HTML Codex") }).template], [null, "page:html codex"]);
  assert.equal(j({ readme: "This site was forked from a portfolio template by someone." }).template, "readme");
  assert.equal(j({ context: { description: "My portfolio template", topics: [] } }).template, "repo");
  // A template's own demo, found in the dry run: the address says so.
  assert.equal(j({ url: "https://portfolio-template.sohab.dev/", finalUrl: "https://portfolio-template.sohab.dev/" }).template, "address");
  assert.equal(j({ html: page("Our company sells shoes and socks to customers worldwide. ".repeat(10), "<title>Shoe Shop</title>") }).detail, "no_portfolio_words");
  // A dark theme is not a template credit.
  assert.equal(readmeTemplate("Built with a dark theme toggle"), null);
});

test("code checks: a video editor with a Vimeo and no GitHub is a portfolio", () => {
  const html = page("I'm Sam Ortiz. I cut documentaries and brand films in Premiere Pro and DaVinci Resolve. ".repeat(6) + '<a href="https://vimeo.com/samortiz">Vimeo</a>', "<title>Sam Ortiz | Video Editor</title>");
  const r = judgePage({ status: 200, type: "text/html", html, url: "https://sam.film/", finalUrl: "https://sam.film/" });
  assert.equal(r.reason, null);
  assert.deepEqual(r.page.workLinks, ["vimeo"]);
  assert.equal(filterPage({ ...r.page, template: r.template }).field, "video");
  // Behance has another ending than the rest.
  assert.deepEqual(parsePage('<a href="https://www.behance.net/samortiz">Behance</a>', "https://sam.film/").workLinks, ["behance"]);
  // Without the work link or any work words it is not a portfolio.
  const bare = page("I'm Sam Ortiz. I like long walks and good coffee in the city. ".repeat(6), "<title>Sam Ortiz</title>");
  assert.equal(judgePage({ status: 200, type: "text/html", html: bare, url: "https://sam.film/", finalUrl: "https://sam.film/" }).detail, "no_portfolio_words");
});

test("code checks: a page not in English says whether it offers an English version", () => {
  const base = "https://maria.dev/";
  assert.equal(englishVersion('<link rel="alternate" hreflang="en" href="https://maria.dev/en/">', base), "hreflang");
  assert.equal(englishVersion('<a href="/en/">EN</a>', base), "link");
  assert.equal(englishVersion('<a href="https://maria.dev/?lang=en">x</a>', base), "link");
  assert.equal(englishVersion('<a href="https://en.maria.dev/">x</a>', base), "link");
  assert.equal(englishVersion("<button>English</button>", base), "switch");
  assert.equal(englishVersion('<select><option value="es">ES</option><option value="en">EN</option></select>', base), "switch");
  assert.equal(englishVersion('<a href="/proyectos">Proyectos</a><a href="https://other.dev/en/">x</a>', base), null);
  // /enterprise is not /en.
  assert.equal(englishVersion('<a href="/enterprise">x</a>', base), null);
});

test("code checks: robots.txt blocks only a disallow-all for us or for everyone", () => {
  assert.equal(robotsBlocksRoot("User-agent: *\nDisallow: /"), true);
  assert.equal(robotsBlocksRoot("User-agent: *\nDisallow: /admin"), false);
  assert.equal(robotsBlocksRoot("User-agent: PortfolioRankBot\nAllow: /\n\nUser-agent: *\nDisallow: /"), false);
  assert.equal(robotsBlocksRoot(""), false);
});

// ---------------------------------------------------------------- the owner's name (docs/DISCOVERY.md, "How a name is read")

/** What the checks make of one made-up page: its verdict, and the name they read on it. */
const judged = (title, { url = "https://example-site.dev/", ...o } = {}) => judgePage({ status: 200, type: "text/html", html: madeUp(title, o), url, finalUrl: url });
const madeUp = (title, { h1 = "", text = "", head = "", foot = "", more = 40, links = '<a href="https://github.com/someone">GitHub</a>' }) =>
  page(`${h1 && `<h1>${h1}</h1>`}<p>${text} Projects, experience and a way to get in touch are below. ${"This page shows some work. ".repeat(more)}</p>${links}<footer>${foot}</footer>`, `<title>${title}</title>${head}`);
/** The address has the one-word name in it. */
const nilo = { url: "https://nilo.dev/" };
/** Enough words that what stands before them is not at the end of the page, or after them not in its first words. */
const maps = "Maps of old harbours. ".repeat(27);
/** Each row: the name to read (null for none), the title, and what else the page has. */
const reads = (rows) => {
  for (const [name, title, o] of rows) assert.equal(judged(title, o).person, name, `${title} ${JSON.stringify(o ?? {})}`);
};

test("names: a job title or a topic beside the name is not the name", () => {
  reads([
    ["Nilo", "Nilo | Signal Systems & Map Projects", { h1: "Hi, I'm Nilo!" }],
    ["Nilo", "Nilo \u2014 Developer & Theme Maker", { h1: "NILO", ...nilo }],
    ["Nilo", "Nilo \u2014 Gardener. Runner. Compiler Builder. Student.", nilo],
    ["Mira Tanaka", "Tanaka | Soil Sensor Researcher, Engineer & Map Enthusiast", { h1: "Mira Tanaka" }],
    ["Nilo04", "nilo04 Level Design Specialist", { h1: "Hi, I'm nilo04", url: "https://nilo04.dev/" }],
    // Nothing on the page says whose it is: no name, and the owner looks at it.
    [null, "Portfolio", { h1: "Theme Maker" }],
    [null, "Marine Geology | Portfolio"],
    [null, "Kubernetes | Portfolio"],
    [null, "Terraform | Portfolio", { url: "https://terraform-lab.dev/" }],
    [null, "Co-Founder | Portfolio"],
    [null, "Nilo \u2014 Harbour Cranes & Tide Tables", { h1: "Nilo", ...nilo }],
    [null, "Web Developer | San Francisco"],
    [null, "B.Arch | Portfolio", { url: "https://b-arch.dev/" }],
    [null, "Soil Researcher | Portfolio"],
    [null, "Skip Ahead | Portfolio"],
    // The title is a role and a place, or still the build tool's own: the heading has the name.
    ["Mira Tanaka", "Software Engineer in Porto", { h1: "Mira Tanaka" }],
    ["Mira Tanaka", "Vite + React", { h1: "Mira Tanaka" }],
    ["Mira Tanaka", "Document", { h1: "Mira Tanaka" }],
    // In other languages: a computer engineer, a programmer, my projects, about me.
    [null, "Ingeniera Informática | Portafolio"],
    [null, "Lập Trình Viên | Portfolio"],
    [null, "Portfolio", { h1: "Meine Projekte" }],
    [null, "Обо Мне | Портфолио"],
    [null, "Freie Webentwicklerin | Portfolio"],
    [null, "Arquitecta de Software | Portfolio"],
    ["Nilo", "Nilo | Ingeniera Informática", nilo],
    ["Mira Tanaka", "Ingeniera Informática | Mira Tanaka", { h1: "Mira Tanaka" }],
  ]);
});

test("names: a slogan, a product and an error page have no name", () => {
  reads([
    [null, "report-deck - Turn Any Report Into Slides", { h1: "report-deck", url: "https://report-deck.dev/" }],
    [null, "Orion QX \u2014 Components for web apps", { h1: "Orion QX", url: "https://orion-qx.dev/", foot: "© 2026 Orion QX" }],
    [null, "The Quiet Foxes | Winter League", { h1: "Onward Through The Snow", url: "https://quiet-foxes.dev/" }],
    [null, "Portfolio", { h1: "Making Colours Sing" }],
    [null, "Host Not Found", { h1: "Error 404" }],
    [null, "My Canvas", { h1: "My Canvas" }],
    [null, "Privacy Policy | Portfolio"],
    [null, "Access Denied"],
    [null, "Do More | Portfolio"],
    [null, "DO MORE | Portfolio"],
    [null, "Explore | Portfolio"],
    [null, "QX | Portfolio"],
    [null, "Merlin's Harbour"],
    [null, "Merlin's Harbour", { url: "https://merlin.dev/" }],
    [null, "Orion Vega Lyra Cygnus Draco Aquila | Portfolio"],
    [null, "Portfolio", { text: "I'm Keen on maps." }],
    [null, "Portfolio", { h1: "I'm Obsessed With Maps" }],
    [null, "Portfolio", { h1: "I'm Super Excited To Share My Maps" }],
    [null, "Portfolio", { h1: "I'm Enamoured With Maps" }],
    [null, "Portfolio", { h1: "I'm A Harbour Wrangler" }],
    [null, "Portfolio", { h1: "I'm Mira's Assistant" }],
    // "Nilo" in the title and after "I'm": the heading is a slogan, not the name in full.
    ["Nilo", "Nilo | Developer", { h1: "Bold Moves", text: "Hi, I'm Nilo.", ...nilo }],
    ["Mira Tanaka", "Lantern | Developer", { h1: "Mira Tanaka", url: "https://lantern.dev/" }],
    [null, "Portfolio", { h1: "Soy Una Persona Curiosa" }],
    // The title and the introduction name two different things: a third place decides, or the owner.
    [null, "Copper Lantern | Web developer", { h1: "Hi, I'm Mira Tanaka" }],
    ["Mira Tanaka", "Copper Lantern | Web developer", { h1: "Hi, I'm Mira Tanaka", foot: `© 2026 Mira Tanaka. ${maps}` }],
    ["Mira Tanaka", "Copper Lantern | Web developer", { h1: "Hi, I'm Mira Tanaka", url: "https://miratanaka.dev/" }],
    // Works, front end; "between mountains and sea"; "hello, I'm a student".
    [null, "作品 | 前端"],
    [null, "山海之间"],
    [null, "Portfolio", { h1: "你好，我是一名学生" }],
  ]);
});

test("names: a greeting, the site's ending and \"portfolio\" are not part of the name", () => {
  reads([
    ["Nilo", "Nilo \u2014 Web Developer", { h1: "I’m Nilo, a maker of maps." }],
    ["Nilo", "Home", { h1: "Hey Friends! I am Nilo and I draw maps" }],
    ["Nilo", "NILO | Portfolio", { h1: "Hi, I'm Nilo" }],
    ["Nilo", "Nilo.gg", { h1: "Hey, I'm Nilo" }],
    ["Nilo", "Nilo.dev | Software Engineer", nilo],
    ["Nilo", "Nilo's Porfolio", nilo],
    ["Nilo", "It's Nilo's Website", nilo],
    ["Nilo", "Nilo's Little Corner", nilo],
    ["Nilo", "Nilo's Site", { head: `<meta name="description" content="Maps and tools by Nilo">` }],
    ["Nilos", "Nilos' Portfolio", { url: "https://nilos.dev/" }],
    ["Nilo", "Nilo | Portofolio", nilo],
    ["Mira Tanaka", "Portfolio of Mira Tanaka"],
    ["Mira Tanaka", "The Personal Website of Mira Tanaka"],
    ["Mira Tanaka", "The Official Mira Tanaka Website"],
    ["Mira Tanaka", "Mira Tanaka Portfolio v2.0"],
    ["Mira Tanaka", "Mira Tanaka-Portfolio"],
    ["Mira Tanaka", "Mira Tanaka портфолио"],
    ["Mira Tanaka", "Portafolio Profesional de Mira Tanaka"],
    ["Mira Tanaka", "Mira Tanakas Portfolio", { h1: "Mira Tanaka" }],
    ["Mira Tanaka", "miratanaka.dev | Mira Tanaka"],
    ["Mira Tanaka", "Portfolio", { text: "Hi, I'm Mira Tanaka. I build things." }],
    ["Mira Tanaka", "Portfolio", { text: "Hi, I'm Mira Tanaka with ten years of map drawing." }],
    ["Kiran B", "Portfolio", { text: "Hi, I'm Kiran B. I build things." }],
    ["Mira Tanaka", "Portfolio", { h1: "Mira Tanaka Mira Tanaka" }],
    [null, "Portfolio", { h1: "NILO NILO NILO", ...nilo }],
    ["Mira Tanaka", "Portfolio", { h1: "Hallo! Ich bin Mira Tanaka" }],
    ["Mira Tanaka", "Portfolio", { h1: "Hej, jag heter Mira Tanaka" }],
    ["Mira Tanaka", "Portfolio", { h1: "Hoi! Ik ben Mira Tanaka" }],
    ["Мира Танака", "Портфолио", { h1: "Привет! Я Мира Танака" }],
    ["Nilo", "Portfolio", { h1: "Merhaba, ben Nilo" }],
    ["Mira Tanaka", "Portafolio", { h1: "Hola<br>Soy Mira Tanaka" }],
    ["Nilo", "Portafolio", { h1: "¡Hola! Soy Nilo" }],
    ["Nilo", "Portfólio", { h1: "Olá! Sou o Nilo" }],
    ["Sou Tanaka", "Sou Tanaka | Developer"],
    // The name ends where its line does.
    ["Mira Tanaka", "Portfolio", { h1: "Hi, I'm Mira Tanaka<br>Berlin" }],
    ["Mira Tanaka", "Portfolio", { text: "Hi, I'm Mira Tanaka</p><p>Quiet maps of old harbours." }],
    ["Mira Tanaka", "Portfolio", { h1: "Hi, I'm Mira<br>Tanaka" }],
    ["Mira Tanaka", "Copper Lantern | Web apps", { h1: "Hi, I'm Mira Tanaka<br>Berlin" }],
    ["Mira Tanaka", "Portfolio", { text: "Hi, I'm Mira Tanaka A maker of quiet maps." }],
    ["Nilo", "Home", { h1: "Hi, I`m Nilo" }],
    // Only an introduction in the page's first words is its owner's.
    ["Mira Tanaka", "Portfolio", { text: `${maps.slice(0, 590)} Hi, I'm Mira Tanaka.` }],
    [null, "Portfolio", { text: `${maps} Maps by a friend. Hi, I'm Mira Tanaka.` }],
    // An emoji, a mark or a typed cursor beside it.
    ["Mira Tanaka", "⚡️ Mira Tanaka | Developer"],
    ["Mira Tanaka", "Portfolio", { h1: "# Mira Tanaka" }],
    ["Mira Tanaka", "Portfolio", { h1: "Hi, I'm Mira Tanaka_" }],
    ["Mira Tanaka", "Portfolio", { h1: "Hi, I'm Mira Tanaka..." }],
    ["Mira Tanaka", "Meet Mira Tanaka | Developer"],
    // "Meet" is also a first name: which of the two it is, another place has to say.
    [null, "Meet Nilo | Developer"],
    ["Nilo", "Meet Nilo | Developer", { h1: "Hi, I'm Nilo" }],
    ["Meet Tanaka", "Meet Tanaka | Developer", { foot: "© 2026 Meet Tanaka" }],
    // A nickname, inside the name or in place of it.
    ["Mira Tanaka", "Mira “Mimi” Tanaka: Software Engineer"],
    ["Mira Tanaka", "Mira (Mimi) Tanaka: Software Engineer"],
    ["Mira Tanaka", "Mira 'Mimi' Tanaka: Software Engineer"],
    ["Mira Tanaka", "Mira's Portfolio", { h1: "Mira Tanaka" }],
    ["Mira Aiko Tanaka", "Mira Mochi's Website", { h1: "Mira Aiko Tanaka" }],
    ["Mira Mochi", "Mira Mochi's Website", { h1: "Mira Builds Quiet Maps" }],
    ["Mira Mochi", "Mira Mochi's Website", { h1: "Harbour Cranes" }],
    ["Mira", "Mira's Portfolio", { h1: "Quiet Harbour Maps", url: "https://mira.dev/" }],
    ["Mira Tanaka", "Mira Tanaka (Mochi) | Developer"],
    ["Mira Aiko Tanaka", "Mira Aiko Tanaka | Developer", { h1: "Hi, I'm Aiko Tanaka" }],
  ]);
});

test("names: every part of a name is read, whatever its length and letters", () => {
  reads([
    ["Jean-Luc Moreau-Petit", "Jean-Luc Moreau-Petit | Engineer"],
    ["Linh Mai Anh Thu", "Linh Mai Anh Thu - Software Engineer"],
    ["Linh Mai Anh Thu Tanaka", "Linh Mai Anh Thu Tanaka - Software Engineer"],
    ["Maximiliana Konstantinopolska-Tanaka", "Portfolio", { h1: "Hi, I'm Maximiliana Konstantinopolska-Tanaka" }],
    ["Đặng Thị Mai Thu", "Portfolio", { h1: "Xin chào, mình là Đặng Thị Mai Thu" }],
    ["Ana de la Cruz Rojas", "Ana de la Cruz Rojas | Developer"],
    ["Nour al-Amin", "Nour al-Amin | Developer"],
    ["Eva deGroot", "Eva deGroot | Developer"],
    ["Kiran Bhat R V", "Kiran Bhat R V | Developer"],
    ["S. Mira Tanaka", "S.Mira Tanaka | Developer"],
    ["Mira Tanaka K", "Mira Tanaka.K | Developer"],
    ["Muh. Kiran Bhat", "Muh. Kiran Bhat | Developer"],
    ["Mira Tanaka", "Eng. Mira Tanaka | Developer"],
    ["Mira Tanaka", "MT Mira Tanaka | Developer"],
    ["Mira KT", "Mira KT | Developer"],
    ["Mira J. Tanaka", "Mira J. Tanaka | Developer"],
    ["Srećko Tanaka", "Srećko Tanaka | Developer"],
    ["Min-seo Tanaka", "Min-seo Tanaka | Developer"],
    ["Tomasz Żółć", "Tomasz Żółć | Developer"],
    ["Zoé Muñoz", "Zoe\u0301 Mun\u0303oz | Developer"],
    ["Zoé Åkeß", "Zo&eacute; &Aring;ke&szlig; | Developer"],
    ["Mira O'Tanaka", "Mira O&rsquo;Tanaka | Developer"],
    ["Mira Tanaka", "Mira\u200b Tanaka | Developer"],
    ["Rory McKay-O'Neil", "Rory McKay-O’Neil | Developer"],
    ["Nilo", "Portfolio", { h1: "Olá, eu sou Nilo Eu desenho mapas" }],
    ["김하늘", "김하늘 | 포트폴리오"],
    ["林晓雨", "林晓雨 | Maps"],
    ["Mira Tanaka", "Mira Tanakaのポートフォリオ"],
    ["林晓雨", "Portfolio", { h1: "你好，我是林晓雨" }],
    ["林晓雨", "Portfolio", { h1: "Hi, I'm 林晓雨" }],
    // "Hello everyone, I am ...".
    ["林晓雨", "Portfolio", { h1: "大家好，我是林晓雨" }],
    // Set in capitals.
    ["Jean-Luc Moreau", "JEAN-LUC MOREAU | Portfolio"],
    ["Kiran G.C Rao III", "KIRAN G.C RAO III | Portfolio"],
    ["Mira Tanaka II", "MIRA TANAKA II | Portfolio"],
    ["Mira Tanaka IV", "MIRA TANAKA IV | Portfolio"],
    ["Rory O'Neil", "RORY O'NEIL | Portfolio"],
    ["Mira Tanaka", "Mira TANAKA | Portfolio"],
    ["Derya İnci", "DERYA İNCİ | Portfolio"],
    ["Mira Ng", "MIRA NG | Portfolio"],
    ["NILO", "NILO | Portfolio", nilo],
    // A word that is also a name counts beside one that is only a name.
    ["Dev Tanaka", "Dev Tanaka | Software Engineer"],
    ["Will Tanaka", "Will Tanaka | Software Engineer"],
    ["Mira Young", "Portfolio", { h1: "Hi, I'm Mira Young and I draw maps" }],
    ["Mira Young", "Mira Young | Developer"],
    ["Olive Tanaka", "Olive Tanaka | Software Engineer"],
  ]);
  // Whatever stands between the name and the rest.
  for (const mark of [" | ", "… ", " - ", " \u2013 ", " \u2014 ", ": ", ", ", " · ", " • ", " / ", " // ", "; ", " (", " [", " “", "! ", "- ", " -", " > ", " ~ "]) {
    assert.equal(judged(`Mira Tanaka${mark}Soil maps`).person, "Mira Tanaka", mark);
  }
  // A very long heading or description is read as fast as a short one.
  const long = `Mira${"\u0301".repeat(60000)}${"\u0316".repeat(60000)}`;
  const start = performance.now();
  judged("Portfolio", { h1: long, head: `<meta name="description" content="${long}">` });
  assert.ok(performance.now() - start < 1000);
  // The preview title is read whole, too: an apostrophe does not end it.
  assert.equal(judged("Home", { head: `<meta property="og:title" content="Dana O'Reyes | Developer">` }).person, "Dana O'Reyes");
});

test("names: small letters, one word and a later part of the title need a second place", () => {
  const byMira = { head: `<meta name="description" content="Maps and tools by Mira Tanaka">` };
  reads([
    ["Mira Tanaka", "mira tanaka | software engineer", { url: "https://miratanaka.dev/" }],
    [null, "mira tanaka | software engineer"],
    ["Nilo", "nilo - homepage", nilo],
    ["Nilo Tanaka", "nilo_tanaka | developer", { url: "https://nilo-tanaka.dev/" }],
    ["Nilo", "nilo's corner", nilo],
    ["Nilo", "nilo", { h1: "nilo", text: "hello, i'm drawing maps.", ...nilo }],
    [null, "nilo", { h1: "nilo", text: "hello, i'm drawing maps." }],
    [null, "harbour", { h1: "harbour", text: "a map of the old port.", url: "https://harbour.dev/" }],
    ["Nilo", "start | @nilomakes", { h1: "I'm nilo", ...nilo }],
    [null, "qx | developer", { url: "https://qx.dev/" }],
    ["Kai", "kai | developer", { url: "https://kai.dev/" }],
    ["Jean-Luc", "jean-luc | developer", { url: "https://jean-luc.dev/" }],
    [null, "map tools | developer", { url: "https://maptools.dev/" }],
    [null, "Portfolio", { text: "Hi, I'm building things for the web." }],
    [null, "Portfolio", { text: "I'm here with Mira Tanaka." }],
    // One word in the title is as often a page or a product as a person.
    [null, "Lantern | Portfolio", { h1: "Lantern" }],
    [null, "Lantern's Portfolio"],
    ["Nilo", "Nilo | Portfolio", nilo],
    ["Nilo", "Nilo | Portfolio", { foot: "© 2026 Nilo" }],
    ["Nilo", "Nilo | Portfolio", { foot: `© 2026 Nilo. ${maps}` }],
    ["Nilo", "Nilo | Portfolio", { foot: `Copyright 2026 Nilo. ${maps}` }],
    // The address: any part of it but the ending.
    ["Nilo", "Nilo | Portfolio", { url: "https://www.nilo.dev/" }],
    ["Nilo", "Nilo | Portfolio", { url: "https://example-site.dev/nilo/" }],
    [null, "Kim | Portfolio", { url: "https://harbour.kim/" }],
    [null, "Bo | Portfolio", { url: "https://bo.dev/" }],
    ["Nilo", "Nilo", { head: `<meta property="og:title" content="Nilo | Developer">`, ...nilo }],
    ["Nilo", "Nilo's Portfolio", { head: `<meta name="description" content="Maps and tools by Nilo">` }],
    ["Nilo", "Portfolio | Nilo", nilo],
    // The full name, where the description starts with it or a heading is it.
    ["Nilo Tanaka", "Nilo | Portfolio", { head: `<meta name="description" content="Nilo Tanaka draws maps">`, ...nilo }],
    ["Nilo Tanaka", "Nilo | Portfolio", { text: "</p><h2>Nilo Tanaka</h2><p>", ...nilo }],
    // The repository's name in the title, and in the preview title the name of the template's author.
    ["Mira Tanaka", "Lantern Portfolio", { h1: "Mira Tanaka", url: "https://lantern-portfolio.dev/" }],
    ["Nilo", "Nilo | Developer", { head: `<meta property="og:title" content="Vera Quist | Portfolio">`, ...nilo }],
    [null, "Portfolio | Nilo"],
    ["Nilo", "Software Engineer | Nilo", nilo],
    [null, "Software Engineer | Nilo", { foot: "© 2026 Nilo" }],
    [null, "Software Engineer | Mira Tanaka"],
    ["Mira Tanaka", "Software Engineer | Mira Tanaka", byMira],
    [null, "Lantern | Mira Tanaka", byMira],
    ["Mira Tanaka", "@mirabuilds | Mira Tanaka"],
    ["Mira Tanaka", "Software Engineer | Mira Tanaka", { foot: `© 2019 - 2026 All rights reserved by Mira Tanaka. ${maps}` }],
    [null, "Software Engineer | Mira Tanaka", { foot: `© 2026 Copper Lantern. Thanks to Mira Tanaka. ${maps}` }],
    // Four words can be a slogan: the address counts for them on a page that speaks of a person.
    ["Linh Mai Anh Thu", "Maps | Linh Mai Anh Thu", { head: `<meta name="description" content="A developer who draws maps">`, url: "https://linhmaianhthu.dev/" }],
    [null, "Dev Tanaka | Maps"],
    ["Mira Tanaka", "Software Engineer | Mira Tanaka", { h1: "Mira Tanaka" }],
    ["Mira Tanaka", "Software Engineer | Mira Tanaka", { h1: "Hi, I'm Mira" }],
    [null, "Software Engineer | Mira Tanaka", { h1: "Mira Kiran" }],
    ["Tomasz Żółć", "Software Engineer | Tomasz Żółć", { url: "https://tomasz-zolc.dev/" }],
    ["Mira Tanaka", "Software Engineer | Mira Tanaka", { foot: "© 2026 Mira Tanaka. All rights reserved." }],
    ["Mira Tanaka", "Mira Tanaka Junior Developer", { url: "https://miratanaka.dev/" }],
    ["Mira Tanaka", "Mira Tanaka Developer", { url: "https://miratanakadeveloper.dev/" }],
    ["Mira Tanaka", "Mira Tanaka del norte", { url: "https://miratanaka.dev/" }],
    // The heading counts by itself only when the title names nothing else.
    ["Mira Tanaka", "Portfolio", { h1: "Mira Tanaka" }],
    ["Mira Tanaka", "Software Engineer", { h1: "Mira Tanaka" }],
    ["Mira Tanaka", "hello from the harbour", { h1: "Mira Tanaka" }],
    [null, "Pixelwork | Web apps", { h1: "Quiet Harbour" }],
    [null, "Pixelwork | Web apps", { h1: "Quiet Harbour", more: 6 }],
    ["Mira Tanaka", "Pixelwork | Web apps", { h1: "Mira Tanaka", url: "https://mira-draws.dev/" }],
    [null, "Pixelwork | Web apps", { h1: "Ian Tanaka", url: "https://ian-draws.dev/" }],
    ["Mira Tanaka", "Pixelwork | Web apps", { h1: "Mira Tanaka", ...byMira }],
    ["Mira Tanaka", "Pixelwork | Web apps", { h1: "Mira Tanaka", foot: "Drawn by Mira Tanaka" }],
    ["Mira Tanaka", "Copper Lantern | Web apps", { h1: "Hi, I'm Mira Tanaka" }],
  ]);
});

test("names: a page whose name is not sure is kept, and goes to the owner without one", async () => {
  const url = "https://example-site.dev/";
  const asked = (title, o) => {
    const j = judged(title, o);
    assert.deepEqual([j.reason, j.person], [null, null], title);
    const e = evidenceOf(j.page, { url, finalUrl: url, person: j.person, admittedBy: j.admittedBy });
    const f = filterPage(e);
    return f.keep ? confidence(signalsOf(e, f)).why : f.detail;
  };
  assert.deepEqual(asked("Nilo | Harbour Cranes"), ["person"]);
  // Also where the name is one word, and it is all that says the page is a person's.
  for (const [title, h1] of [["Nilo | Software Engineer"], ["Nilo's Portfolio"], ["Portfolio | Nilo"], ["Web developer portfolio", "Hi, I'm Will"]]) {
    assert.deepEqual(asked(title, { h1, text: "Web apps in TypeScript.", links: "" }), ["person"], title);
  }
  assert.deepEqual(asked("Nilo | Software Engineer", { text: "Web apps with React and TypeScript that customers like." }), ["person", "product"]);
  // The rules for companies, documentation and products spare it as well.
  const maps = (text) => asked("Nilo | Harbour Cranes in React", { text, links: "" });
  assert.deepEqual(maps("React, TypeScript, Node.js, Python and Docker for our clients."), ["person", "product"]);
  assert.deepEqual(maps("Documentation of my projects. A developer."), ["person"]);
  assert.deepEqual(maps("Used by thousands of developers. React, TypeScript, Node.js, Python and Docker."), ["person"]);
  assert.equal(judged("Harbour", { text: "React developer.", links: "" }).detail, "no_person_signal");
  // Let in by a work link alone, a page that names nobody is a trial site, and this one is not.
  const links = '<a href="https://www.behance.net/someone">Behance</a>';
  assert.deepEqual(["Harbour cranes", "Nilo | Engineer"].map((title) => judged(title, { links }).admittedBy), [["work-link"], []]);

  // And where scripts draw the page: the browser opens it, and may find the whole name.
  const drawn = [];
  const c = await checkPage({ url }, {
    fetchPage: async (u) => ({ status: /robots/.test(u) ? 404 : 200, url: u, headers: { get: () => "text/html" }, text: async () => '<title>Nilo | Software Engineer</title><div id="root"></div><script src="/app.js"></script>' }),
    renderPage: async (u) => (drawn.push(u), { status: 200, html: madeUp("Nilo | Software Engineer", { h1: "Hi, I'm Nilo Tanaka" }), finalUrl: u }),
  });
  assert.deepEqual([drawn, c.status, c.evidence?.person], [[url], "passed", "Nilo Tanaka"]);
});

test("names: a site read again without a name loses the one it had; its later steps and a bot check leave it alone", async () => {
  const db = await fresh();
  const key = seenKey("https://example-site.dev/");
  const name = async () => (await db.execute("SELECT name FROM discovery_sites")).rows[0].name;
  await addFound(db, [{ url: "https://example-site.dev/", source: "hn" }], { now: NOW });
  await settle(db, [{ key, status: "pending", work: { evidence: { person: "Signal Systems" } } }], { now: NOW });
  await settle(db, [{ key, status: "review", reason: "contact" }], { now: NOW });
  assert.equal(await name(), "Signal Systems");
  await settle(db, [{ key, status: "pending", work: { evidence: { person: null, unreadable: "bot_checkpoint" } } }], { now: NOW });
  assert.equal(await name(), "Signal Systems");
  await settle(db, [{ key, status: "pending", work: { evidence: { person: null } } }], { now: NOW });
  assert.equal(await name(), null);
});

// ---------------------------------------------------------------- sources

test("sources: GitHub reads forward to yesterday, then whole months backwards", () => {
  const p = plan({ newest: "2026-11-10", oldest: "2026-09-18" }, { now: NOW, backMonths: 2 });
  assert.deepEqual(p.windows, [
    { from: "2026-11-11", to: "2026-11-12", dir: "forward" },
    { from: "2026-09-01", to: "2026-09-17", dir: "back" },
    { from: "2026-08-01", to: "2026-08-31", dir: "back" },
  ]);
  const first = plan(null, { now: NOW, backMonths: 0 });
  assert.deepEqual(first.windows, [{ from: "2026-10-14", to: "2026-11-12", dir: "forward" }]);
  assert.equal(plan({ newest: "2026-11-12", oldest: "2012-01-01" }, { now: NOW }).windows.length, 0);
});

test("sources: community list files give their addresses", () => {
  assert.equal(yamlUrl("title: 'Aaron'\nurl: 'https://aaron.com'\ntags: ['x']"), "https://aaron.com");
  assert.deepEqual(dataJsUrls("[{ name: 'A', url: 'https://a.dev/uses' }, {\n url: \"https://b.dev/uses\" }]"), ["https://a.dev/uses", "https://b.dev/uses"]);
});

// ---------------------------------------------------------------- is-a.dev

const sha = (c) => c.repeat(40);
/**
 * A stand-in GitHub for is-a-dev/register. `names` are the files in domains/ at `head`; `compare`
 * is the compare answer's files (null: a 404). Any other address, a file's contents above all, throws.
 */
function register({ head, names = [], compare = [], truncated = null }) {
  const calls = [];
  const repo = "https://api.github.com/repos/is-a-dev/register";
  const answer = (url) => {
    if (url === `${repo}/commits/main`) return head;
    if (url === `${repo}/git/trees/${head}`) return { truncated: truncated === "root", tree: [{ path: "README.md", type: "blob", sha: sha("e") }, { path: "domains", type: "tree", sha: sha("d") }] };
    if (url === `${repo}/git/trees/${sha("d")}`) return { truncated: truncated === "domains", tree: names.map((n) => ({ path: `${n}.json`, type: "blob", sha: sha("f") })) };
    if (/\/compare\/[0-9a-f]{40}\.\.\.[0-9a-f]{40}\?per_page=1$/.test(url)) return compare && { files: compare };
    throw new Error(`not expected: ${url}`);
  };
  const get = async (url) => (calls.push(url.slice(repo.length)), answer(url));
  return { calls, http: { json: get, text: get } };
}
const file = (status, name) => ({ status, filename: `domains/${name}.json`, patch: '+ "email": "private@person.test"' });
const urlsOf = (r) => r.items.map((i) => i.url);

test("is-a.dev: a file's name is the address; service records, nested names and other files are skipped", () => {
  assert.equal(isADevUrl("domains/jane.json"), "https://jane.is-a.dev/");
  assert.equal(isADevUrl("domains/Jane-Doe2.json"), "https://jane-doe2.is-a.dev/");
  for (const p of ["domains/_dmarc.json", "domains/_vercel.jane.json", "domains/blog.jane.json", "domains/www.json", "domains/@.json", "domains/-x.json", "domains/README.md", "domains/a/b.json", "util/jane.json"]) assert.equal(isADevUrl(p), null, p);
});

test("is-a.dev: the first read takes every plain name from the folder, and opens no file", async () => {
  const gh = register({ head: sha("a"), names: ["jane", "_vercel", "blog.jane", "sam"] });
  const r = await readIsADev(gh, null);
  assert.deepEqual(r.items, ["jane", "sam"].map((n) => ({ url: `https://${n}.is-a.dev/`, source: "is-a-dev", author: null, context: null })));
  assert.deepEqual(r.cursor, { sha: sha("a") });
  assert.deepEqual(gh.calls, ["/commits/main", `/git/trees/${sha("a")}`, `/git/trees/${sha("d")}`]);
});

test("is-a.dev: later reads take only names added since the cursor's commit", async () => {
  const same = register({ head: sha("a") });
  assert.deepEqual(await readIsADev(same, { sha: sha("a") }), { items: [], cursor: { sha: sha("a") } });
  assert.equal(same.calls.length, 1);
  const compare = [file("added", "new"), file("renamed", "moved"), file("modified", "old"), file("removed", "gone"), file("added", "_dmarc.new"), file("added", "blog.new"), { status: "added", filename: "util/tool.json" }];
  const gh = register({ head: sha("b"), compare });
  const r = await readIsADev(gh, { sha: sha("a") });
  assert.deepEqual(urlsOf(r), ["https://new.is-a.dev/", "https://moved.is-a.dev/"]);
  assert.deepEqual(r.cursor, { sha: sha("b") });
  assert.equal(gh.calls.some((c) => c.includes("/trees/")), false);
  // Nothing of a file's changes comes along.
  assert.doesNotMatch(JSON.stringify(r), /private@person/);
});

test("is-a.dev: 300 changed files, or a commit that is gone, reads the whole folder instead", async () => {
  const many = (n) => Array.from({ length: n }, (_, i) => file("added", `n${i}`));
  const names = ["jane", "sam", "late"];
  const all = names.map((n) => `https://${n}.is-a.dev/`);
  assert.equal((await readIsADev(register({ head: sha("b"), names, compare: many(299) }), { sha: sha("a") })).items.length, 299);
  assert.deepEqual(urlsOf(await readIsADev(register({ head: sha("b"), names, compare: many(300) }), { sha: sha("a") })), all);
  assert.deepEqual(urlsOf(await readIsADev(register({ head: sha("b"), names, compare: null }), { sha: sha("a") })), all);
});

test("is-a.dev: through a run, names arrive once, a second read adds none, and a cut-short tree keeps the cursor", async () => {
  const db = await fresh();
  const source = SOURCES.filter((s) => s.key === "is-a-dev");
  assert.equal(source.length, 1);
  const day = (n) => new Date(NOW.getTime() + n * 86400000);
  const run = (gh, n) => runDiscovery({ db, io: { http: gh.http }, caps: discoveryCaps('{"found": 0}'), sources: source, now: day(n), listed: new Set(["listed.is-a.dev"]), log: () => {} });
  const count = async () => Number((await db.execute("SELECT COUNT(*) AS n FROM discovery_sites")).rows[0].n);
  const names = ["jane", "sam", "listed", "_dmarc", "blog.jane"];

  // Cut short on the very first read: nothing written, no cursor, still due.
  for (const truncated of ["root", "domains"]) {
    const s = await run(register({ head: sha("a"), names, truncated }), 0);
    assert.match(s.sources["is-a-dev"].error, /cut the file tree short/);
    assert.deepEqual([await count(), await readWatermark(db, "is-a-dev")], [0, { cursor: null, readAt: null }]);
  }
  // The first read: two new sites, one already on the list.
  const one = await run(register({ head: sha("a"), names }), 0);
  assert.deepEqual([one.sources["is-a-dev"].read, one.sources["is-a-dev"].added], [3, 2]);
  // The whole folder again, a day later, with one name more: only that one is added.
  const compare = Array.from({ length: 300 }, () => file("modified", "jane"));
  const two = await run(register({ head: sha("b"), names: [...names, "late"], compare }), 1);
  assert.deepEqual([two.sources["is-a-dev"].read, two.sources["is-a-dev"].added], [4, 1]);
  // Cut short on a later read: the cursor stays at the last commit read in full.
  const bad = await run(register({ head: sha("c"), names, compare, truncated: "domains" }), 2);
  assert.match(bad.sources["is-a-dev"].error, /cut the file tree short/);
  assert.deepEqual((await readWatermark(db, "is-a-dev")).cursor, { sha: sha("b") });
  // Nothing changed since: no name read, none added.
  const same = await run(register({ head: sha("b"), names }), 3);
  assert.deepEqual([same.sources["is-a-dev"].read, same.sources["is-a-dev"].added], [0, 0]);
  assert.equal(await count(), 3);
});

test("is-a.dev: its names are checked last, only in the places of a run no other source needs", async () => {
  const db = await fresh();
  const at = (minutes) => ({ now: new Date(NOW.getTime() + minutes * 60_000) });
  const names = ["a", "b", "c"].map((n) => `https://${n}.is-a.dev/`);
  // The names were found first, and the other sources' sites after them.
  for (const [i, url] of names.entries()) await addFound(db, [{ url, source: "is-a-dev" }], at(i));
  await addFound(db, [{ url: "https://second.dev/", source: "hn" }], at(20));
  await addFound(db, [{ url: "https://first.dev/", source: "github", context: { repo: "first/site" } }], at(10));
  const others = ["https://first.dev/", "https://second.dev/"];
  const order = async (limit) => (await foundRows(db, limit)).map((r) => r.url);
  assert.deepEqual([await order(0), await order(1), await order(2)], [[], others.slice(0, 1), others]);
  assert.deepEqual([await order(4), await order(9)], [[...others, ...names.slice(0, 2)], [...others, ...names]]);
  assert.deepEqual((await foundRows(db, 1))[0].work, { repo: "first/site" });

  // Through runs of three pages each: the others first, then the names in the place left over.
  const checked = [];
  const fetchPage = async (url) => {
    if (!url.endsWith("/robots.txt")) checked.push(url);
    return new Response("", { status: 404 });
  };
  const run = (n) => runDiscovery({ db, io: { fetchPage }, caps: discoveryCaps('{"found": 3}'), sources: [], now: new Date(NOW.getTime() + n * 86400000), log: () => {} });
  const first = await run(1);
  assert.equal(first.queues.found, 2);
  assert.match(markdownSummary(first), /Queues after the run: found 2, .*\. 2 of the found ones are is-a-dev names, checked last\./);
  assert.deepEqual(checked.sort(), [names[0], ...others].sort());
  // A site found since goes ahead of the names still waiting.
  await addFound(db, [{ url: "https://late.dev/", source: "hn" }], at(2000));
  assert.deepEqual(await order(3), ["https://late.dev/", ...names.slice(1)]);
  const second = await run(2);
  assert.equal(second.queues.found, 0);
  assert.doesNotMatch(markdownSummary(second), /checked last/);
});

// ---------------------------------------------------------------- watermark

test("watermark: a source is due after its interval, and the cursor round-trips", async () => {
  const db = await fresh();
  assert.deepEqual(await readWatermark(db, "uses"), { cursor: null, readAt: null });
  await moveWatermark(db, "uses", { sha: "abc" }, { now: NOW });
  assert.deepEqual(await readWatermark(db, "uses"), { cursor: { sha: "abc" }, readAt: NOW.toISOString() });
  assert.equal(isDue(null, 7, NOW), true);
  assert.equal(isDue(NOW.toISOString(), 7, new Date("2026-11-19T22:00:00Z")), false);
  assert.equal(isDue(NOW.toISOString(), 7, new Date("2026-11-20T21:30:00Z")), true);
});

// ---------------------------------------------------------------- the old screen queue

test("old screen rows stay inert: readable, never routed, never written again", async () => {
  const db = await fresh();
  for (const s of ["old1", "old2", "kept"]) await addFound(db, [{ url: `https://${s}.dev/`, source: "github" }], { now: NOW });
  // Two rows the removed AI screen never got to, as the old code left them, and one waiting to be routed.
  for (const s of ["old1", "old2"]) {
    const id = BigInt(seenKey(`https://${s}.dev/`));
    await db.batch([
      { sql: "UPDATE discovery_sites SET status = 'screen' WHERE id = ?", args: [id] },
      { sql: "INSERT INTO discovery_work (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data", args: [id, JSON.stringify({ evidence: { title: s } })] },
    ], "write");
  }
  await settle(db, [{ key: seenKey("https://kept.dev/"), status: "pending", work: { evidence: { title: "kept" } } }], { now: NOW });
  // A whole run leaves them where they are.
  const s = await runDiscovery({ db, io: { fetchPage: async () => new Response("", { status: 404 }) }, caps: discoveryCaps('{"found": 0}'), sources: [], now: NOW, log: () => {} });
  assert.deepEqual(s.queues, { found: 0, pending: 1, approved: 0, review: 0 });
  // The route takes only the pending row (too little evidence to be clear: it goes to the owner).
  const out = await route(db, { now: NOW });
  assert.equal(out.review, 1);
  assert.deepEqual((await db.execute("SELECT url FROM status_reviews")).rows.map((r) => r.url), ["https://kept.dev/"]);
  // Still readable, with their evidence.
  assert.deepEqual((await queue(db, "screen", 10)).map((r) => r.work.evidence.title).sort(), ["old1", "old2"]);
  // Nothing can settle a row into `screen` again.
  await assert.rejects(settle(db, [{ key: seenKey("https://kept.dev/"), status: "screen" }], { now: NOW }), /no longer written/);
});

// ---------------------------------------------------------------- the pilot import

test("pilot import: sources and reasons map to the seen-set's codes", () => {
  assert.deepEqual(["topic:portfolio>blog", "user.github.io", "hn:show_hn", "devto:portfolio:profile", "curated:portfolio-ideas", "x"].map(sourceOf), ["github", "github", "hn", "devto", "curated", null]);
  // A template and the soft signals are weighed again; hard failures map as before.
  assert.equal(checkReason(["no_portfolio_words", "template"]), null);
  assert.equal(checkReason(["http_404"]), "dead");
  assert.equal(checkReason(["robots_disallow"]), "blocked");
  assert.equal(checkReason(["default_title_js_shell"]), "empty");
  assert.equal(checkReason(["lorem_ipsum", "template"]), "empty");
  assert.equal(checkReason(["shared_link_many_authors"]), "not_portfolio");
});

test("pilot import: each pilot site is judged again under the current rules", () => {
  const live = { live: true, reasons: [], links_github: false, tech: "" };
  const v = (o) => pilotVerdict({ ...live, ...o });
  assert.deepEqual(v({ live: false, reasons: ["dns_not_found"] }), { status: "dropped", reason: "dead" });
  // Kept before, kept now.
  assert.deepEqual(v({ title: "Victor Eke | Software Developer", snippet: "Projects. I'm Victor.", links_github: true }), { status: "found" });
  // Dropped by the pilot as a template, or as not English: now kept, the notes come with the next check.
  assert.deepEqual(v({ reasons: ["template"], title: "Jo Park | Frontend Developer", snippet: "My projects" }), { status: "found" });
  assert.deepEqual(v({ title: "Cozy Codeur | Jimmy Soussan", description: "Développeur Fullstack d'applications web en Freelance", snippet: "Je développe vos projets web sur mesure" }), { status: "found" });
  // No portfolio words for the pilot, but a video editor's: now kept.
  assert.deepEqual(v({ reasons: ["no_portfolio_words"], title: "Sam Ortiz", description: "Video editor", snippet: "Showreel" }), { status: "found" });
  assert.deepEqual(v({ reasons: ["no_portfolio_words"], title: "Sam Ortiz", snippet: "Coffee and walks" }), { status: "dropped", reason: "not_portfolio" });
  // Blog only: dropped.
  assert.deepEqual(v({ title: "Tom's Blog", description: "Thoughts on React", snippet: "Latest posts" }), { status: "dropped", reason: "not_portfolio" });
});

// ---------------------------------------------------------------- the seen-set and the new rules

test("seen-set: notes stay with a kept site through the route; a drop clears them; retired reasons are refused", async () => {
  const db = await fresh();
  await addFound(db, [{ url: "https://maria.dev/", source: "github" }, { url: "https://gone.dev/", source: "github" }], { now: NOW });
  const notes = { language: "es", englishVersion: null, template: "readme" };
  await settle(db, [{ key: seenKey("https://maria.dev/"), status: "pending", work: { evidence: { title: "María" }, notes } }], { now: NOW });
  assert.deepEqual(await seenNotes(db, "https://maria.dev/"), notes);
  // Routed (to the owner: too little evidence): the notes stay.
  await route(db, { now: NOW });
  assert.equal((await seenMany(db, ["https://maria.dev/"])).get(seenKey("https://maria.dev/")), "review");
  assert.deepEqual(await seenNotes(db, "https://maria.dev/"), notes);
  await settle(db, [{ key: seenKey("https://maria.dev/"), status: "dropped", reason: "not_portfolio" }], { now: NOW });
  assert.equal(await seenNotes(db, "https://maria.dev/"), null);
  for (const reason of ["template", "not_english"]) {
    await assert.rejects(settle(db, [{ key: seenKey("https://gone.dev/"), status: "dropped", reason }], { now: NOW }), /a note now/);
  }
});

test("seen-set: an older table without the notes column gets it, once", async () => {
  const db = createClient({ url: ":memory:" });
  await db.execute("CREATE TABLE discovery_sites (id INTEGER PRIMARY KEY, status TEXT NOT NULL, reason TEXT, source TEXT NOT NULL, first_seen TEXT NOT NULL, checked_at TEXT NOT NULL, recheck_at TEXT, tries INTEGER NOT NULL DEFAULT 0, url TEXT)");
  await ensureDiscoveryTables(db);
  await ensureDiscoveryTables(db);
  const cols = (await db.execute("SELECT name FROM pragma_table_info('discovery_sites')")).rows.map((r) => r.name);
  assert.equal(cols.filter((c) => c === "notes").length, 1);
});

// ---------------------------------------------------------------- one run

test("a whole run: sources, seen-check, fetch once, checks, filter, straight to the hand-off queue, watermark last", async () => {
  const db = await fresh();
  const pages = {
    "https://jane.dev/": page(`${LONG}<a href="https://github.com/jane">GitHub</a>`),
    "https://shop.dev/": page("We sell shoes to customers. ".repeat(20), "<title>Shoe Shop</title>"),
    "https://joao.dev/": page("Sou desenvolvedor com experiência em projetos web para empresas. Meus projetos e contato. ".repeat(5) + '<a href="https://github.com/joao">g</a>', "<title>João Silva | Desenvolvedor</title>"),
  };
  const fetched = [];
  const fetchPage = async (url) => {
    fetched.push(url);
    if (url.endsWith("/robots.txt")) return new Response("", { status: 404 });
    if (!pages[url]) throw Object.assign(new Error("fetch failed"), { cause: { code: "ENOTFOUND" } });
    return new Response(pages[url], { status: 200, headers: { "content-type": "text/html" } });
  };
  const items = ["https://jane.dev/", "https://shop.dev/", "https://joao.dev/", "https://gone.dev/", "https://listed.dev/"].map((url) => ({ url, source: "github" }));
  const sources = [
    { key: "fake", every: 7, read: async (_ctx, cursor) => ({ items, cursor: { n: (cursor?.n ?? 0) + 1 } }) },
    { key: "broken", every: 7, read: async () => { throw new Error("API down"); } },
  ];
  const caps = discoveryCaps('{"found": 50}');
  const s = await runDiscovery({ db, io: { fetchPage }, caps, sources, now: NOW, listed: new Set(["listed.dev"]), log: () => {} });
  assert.deepEqual(s.sources.fake, { read: 5, new: 4, added: 4, cursor: { n: 1 } });
  assert.match(s.sources.broken.error, /API down/);
  assert.equal((await readWatermark(db, "broken")).readAt, null);
  // The sites that pass the code check and filter go straight to the hand-off's queue, no AI screen.
  // The Portuguese one is kept with a note (owner, 2026-12-13), not dropped.
  assert.deepEqual(s.check.outcomes, { pending: 2, not_portfolio: 1, dead: 1 });
  assert.deepEqual(s.check.fields, { software: 2 });
  assert.deepEqual(s.check.notes, { not_english: 1, no_english_version: 1 });
  // One fetch per page (plus robots.txt), none for the listed site.
  assert.equal(fetched.filter((u) => !u.endsWith("robots.txt")).length, 4);
  assert.equal(fetched.some((u) => u.includes("listed.dev")), false);
  const pending = await queue(db, "pending", 10);
  assert.deepEqual(pending.map((r) => r.url).sort(), ["https://jane.dev/", "https://joao.dev/"]);
  assert.match(JSON.stringify(pending.find((r) => r.url === "https://jane.dev/").work.evidence), /Jane Rivera/);
  assert.deepEqual(await seenNotes(db, "https://joao.dev/"), { language: "pt", englishVersion: null });
  assert.equal(await seenNotes(db, "https://jane.dev/"), null);
  assert.deepEqual(s.queues, { found: 0, pending: 2, approved: 0, review: 0 });
  assert.match(markdownSummary(s), /Route: off/);
  assert.doesNotMatch(markdownSummary(s), /AI screen/);
  assert.match(markdownSummary(s), /note: not_english \| 1/);
  // A second run the same day: the source isn't due, nothing is fetched again.
  fetched.length = 0;
  const again = await runDiscovery({ db, io: { fetchPage }, caps, sources, now: new Date(NOW.getTime() + 3600000), listed: new Set(), log: () => {} });
  assert.match(again.sources.fake.skipped, /read/);
  assert.equal(fetched.length, 0);
  // A week later it is due, reads the same items, and the seen-set skips them all.
  const week = await runDiscovery({ db, io: { fetchPage }, caps, sources: sources.slice(0, 1), now: new Date("2026-11-20T22:00:00Z"), listed: new Set(), log: () => {} });
  assert.deepEqual([week.sources.fake.read, week.sources.fake.added], [5, 1]);
});

// ---------------------------------------------------------------- pages drawn by scripts

/** What a plain fetch gets of a page its scripts draw: a title and nothing to read. */
const shell = (title) => page('<div id="root"></div><script src="/app.js"></script>', `<title>${title}</title>`);
/** What a browser draws there: a portfolio. */
const drawn = (name) => page(`<h1>${name}</h1><h2>Projects</h2>${"I build web apps with React and TypeScript. ".repeat(20)}<a href="https://github.com/alexkim/app">App</a>`, `<title>${name}</title>`);
/** A bot checkpoint in a page's place. */
const WALL = page('Verifying you are human. This may take a few seconds.<script src="/check.js"></script>', "<title>Just a moment...</title>");
/** What the renderer says of a page: its HTML, its title and the text a visitor sees. */
const seen = (html) => ({ html, title: html.match(/<title>(.*?)<\/title>/)?.[1] ?? "", text: html.replace(/<head>.*?<\/head>|<script.*?<\/script>|<[^>]+>/g, " ").trim() });
const HOME = "https://alexkim.dev/";
const daysOn = (n) => new Date(NOW.getTime() + n * 86400000);

/**
 * One run on one site. `web`: what the server answers a plain request at each address: a page, a status (404 where it
 * says nothing), an error, or { from, html } for a redirect that ends at `from`. `draw`: the real browser, given the
 * address it opens; what it answers goes over { status: 200, finalUrl: that address } and the page as the server has
 * it. `readme`: that of the site's repository, when a repository led to it. Returns what became of the site in the
 * run's words, the row that holds its address, and every plain request and every page opened, in order.
 */
async function runOn(web, draw, { db, url = HOME, now = NOW, readme = null } = {}) {
  db ??= await fresh();
  const [asked, inits, opened] = [[], [], []];
  const fetchPage = async (u, init) => {
    asked.push(u);
    inits.push(init);
    const a = web[u] ?? 404;
    if (a instanceof Error) throw a;
    if (typeof a === "number") return new Response("", { status: a });
    const res = new Response(a.html ?? a, { status: 200, headers: { "content-type": "text/html" } });
    return a.from ? Object.defineProperty(res, "url", { value: a.from }) : res;
  };
  const renderPage = draw && (async (u) => {
    opened.push(u);
    const r = await draw(u);
    return r && { status: 200, finalUrl: u, ...seen(r.html ?? web[u]), ...r };
  });
  await addFound(db, [{ url, source: "is-a-dev", context: readme && { repo: "alexkim/site" } }], { now });
  const summary = await runDiscovery({ db, io: { fetchPage, fetchText: async () => readme, renderPage }, caps: discoveryCaps(""), sources: [], now, log: () => {} });
  const { rows } = await db.execute("SELECT status, reason, url, recheck_at FROM discovery_sites WHERE url IS NOT NULL");
  assert.equal(rows.length, 1);
  const said = [...Object.keys(summary.check.outcomes), ...Object.keys(summary.check.details)].join(" ");
  return { said, row: { ...rows[0] }, evidence: (await queue(db, "pending", 1))[0]?.work.evidence, asked, inits, opened, summary, db };
}

test("script pages: one that would drop on its title is opened in a browser, and what that draws decides for good", async () => {
  // The word rules drop the first two, the topic filter the third.
  for (const [title, detail] of [["Alex Kim", "no_portfolio_words"], ["Full stack developer", "no_person_signal"], ["Alex Kim - Portfolio", "no_tech_signal"]]) {
    const kept = await runOn({ [HOME]: shell(title) }, () => ({ html: drawn("Alex Kim") }));
    assert.deepEqual([kept.said, kept.opened, kept.row.url], ["pending", [HOME], HOME], title);
    assert.deepEqual([kept.evidence.rendered, kept.evidence.person], [true, "Alex Kim"]);
    // A script in the page and the line for visitors without scripts are nothing to read.
    const inline = await runOn({ [HOME]: shell(title).replace("</body>", `<script>${"x();".repeat(60)}</script><noscript>${"You need to enable JavaScript to run this app. ".repeat(6)}</noscript></body>`) }, () => ({ html: drawn("Alex Kim") }));
    assert.deepEqual([inline.said, inline.opened], ["pending", [HOME]], title);
    // Drawn, it is a shop, or there is still next to nothing to read.
    const shop = await runOn({ [HOME]: shell(title) }, () => ({ html: page("We sell shoes to customers. ".repeat(20), "<title>Shoe Shop</title>") }));
    const bare = await runOn({ [HOME]: shell(title) }, () => ({ html: shell(title).replace("</div>", "Loading</div>") }));
    for (const [r, why] of [[shop, "no_portfolio_words"], [bare, detail]]) {
      assert.deepEqual([r.said, r.opened, r.row.status, r.row.recheck_at], [`not_portfolio ${why}`, [HOME], "dropped", null], title);
    }
  }
  // The template its repository names is noted on a drawn page too.
  const forked = await runOn({ [HOME]: shell("Alex Kim") }, () => ({ html: drawn("Alex Kim") }), { readme: "Built with a React portfolio template" });
  assert.equal(forked.evidence.template, "readme");
});

test("script pages: a page with no script, or with something to read, is dropped by the word rules unopened", async () => {
  const shoes = (chars) => `${"shoes ".repeat(40).slice(0, chars - 1)}.`;
  const SCRIPT = '<script src="/app.js"></script>';
  for (const [title, body] of [["Alex Kim", shoes(200)], ["Alex Kim", shoes(200) + SCRIPT], ["Full stack developer", shoes(200) + SCRIPT]]) {
    const r = await runOn({ [HOME]: page(body, `<title>${title}</title>`) }, () => assert.fail("opened"));
    assert.match(r.said, /^not_portfolio (no_portfolio_words|no_person_signal)$/);
    assert.deepEqual([r.opened, r.row.recheck_at], [[], null]);
  }
  // Nor is one the server itself sends to a platform.
  const profile = await runOn({ [HOME]: { from: "https://www.linkedin.com/in/alexkim/", html: shell("Alex Kim") } }, () => assert.fail("opened"));
  assert.deepEqual([profile.said, profile.opened], ["not_portfolio redirects_to_platform", []]);
  // One character less to read, and it is opened.
  const less = await runOn({ [HOME]: page(shoes(199) + SCRIPT, "<title>Alex Kim</title>") }, () => ({ html: drawn("Alex Kim") }));
  assert.deepEqual([less.said, less.opened], ["pending", [HOME]]);
  // Only the page's HTML can tell: asked with the verdict alone, the answer is no.
  const { needsBrowser } = await import("../pipeline/discovery/check.mjs");
  const j = judgePage({ status: 200, type: "text/html", html: shell("Alex Kim"), url: HOME, finalUrl: HOME });
  assert.deepEqual([j.detail, needsBrowser(j, shell("Alex Kim")), needsBrowser(j)], ["no_portfolio_words", true, false]);
});

test("script pages: one the browser did not see is looked at again, never dropped as not a portfolio", async () => {
  const { cappedRenderer } = await import("../pipeline/discovery/run.mjs");
  const { createRenderer } = await import("../pipeline/render.mjs");
  const blind = {
    "the run's pages are used up": cappedRenderer(0, () => assert.fail("a browser was started")).renderPage,
    "there is no browser": undefined,
    "the browser does not start": cappedRenderer(5, () => createRenderer({ launch: () => Promise.reject(new Error("Executable doesn't exist")) })).renderPage,
    "the page fails in it": () => Promise.reject(new Error("page.goto: Timeout 20000ms exceeded.")),
    "the page answers it with an error": () => ({ status: 500, html: "<h1>Internal error</h1>" }),
    "it cannot read the page": () => ({ html: "" }),
    "it draws nothing, since the page's script or its data failed": () => ({}),
    "it is refused": () => ({ status: 403, html: page("Forbidden", "<title>Forbidden</title>") }),
    "it meets a bot checkpoint": () => ({ status: 403, html: WALL }),
    "it meets one that answers like a page": () => ({ html: WALL }),
    "it meets one known by its title": () => ({ html: page('<script src="/check.js"></script>', "<title>Just a moment...</title>") }),
    "it meets one known by its text": () => ({ html: WALL.replace("Just a moment...", "alexkim.dev") }),
    "a script leads it to a bot checkpoint": () => ({ finalUrl: "https://danareyes.dev/", html: WALL }),
  };
  for (const [how, draw] of Object.entries(blind)) {
    // The last title passes the word rules, but not the topic filter: it has no technical word.
    for (const title of ["Alex Kim", "Full stack developer", "Alex Kim - Portfolio"]) {
      const r = await runOn({ [HOME]: shell(title) }, draw);
      assert.equal(r.said, "empty script_page_unread", `${how}: ${title}`);
      assert.deepEqual(r.row, { status: "dropped", reason: "empty", url: HOME, recheck_at: daysOn(90).toISOString() }, `${how}: ${title}`);
    }
    // Any other page keeps the plain fetch's verdict.
    assert.equal((await runOn({ [HOME]: shell("Alex Kim | Web developer") }, draw)).said, "pending", how);
    assert.equal((await runOn({ [HOME]: shell("Vite App") }, draw)).said, "empty default_title_js_shell", how);
    assert.equal((await runOn({ [HOME]: page("We walk in the hills. ".repeat(12), "<title>Alex Kim - Portfolio</title>") }, draw)).said, "not_portfolio no_tech_signal", how);
  }
});

test("script pages: a captcha in a contact form, or a loader the page has hidden, is no bot checkpoint", async () => {
  const site = (body) => shell("Alex Kim | Web developer").replace("</div>", `<h1>Alex Kim</h1><p>I build web apps with React.</p>${body}</div>`);
  const FORM = "<form><label>Enter the captcha</label><input></form>";
  const draws = {
    "a captcha beside an email link": { html: site(`<a href="mailto:alex@alexkim.dev">Email</a>${FORM}`) },
    "a captcha under a menu": { html: site(`<a href="/work">Work</a> <a href="/about">About</a> <a href="/contact">Contact</a>${FORM}`) },
    "a hidden loader": { html: site("<div hidden>Just a moment...</div>"), text: "Alex Kim I build web apps with React." },
  };
  for (const [what, draw] of Object.entries(draws)) {
    const r = await runOn({ [HOME]: shell("Alex Kim") }, () => draw);
    assert.deepEqual([r.said, r.evidence?.rendered], ["pending", true], what);
  }
  // A page that asks for a captcha and has neither is one.
  assert.equal((await runOn({ [HOME]: shell("Alex Kim") }, () => ({ html: site(FORM) }))).said, "empty script_page_unread");
});

test("script pages: one not seen comes back on its recheck date, three checks in all", async () => {
  const web = { [HOME]: shell("Alex Kim") };
  const { db, summary } = await runOn(web);
  assert.match(markdownSummary(summary), /\| empty \| 1 \|[^]*\| script_page_unread \| 1 \|/);
  assert.equal((await runOn(web, undefined, { db, now: daysOn(89) })).summary.check.rows, 0);
  const second = await runOn(web, undefined, { db, now: daysOn(90) });
  assert.deepEqual([second.said, second.row.recheck_at], ["empty script_page_unread", daysOn(270).toISOString()]);
  const third = await runOn(web, undefined, { db, now: daysOn(270) });
  assert.deepEqual([third.said, third.row.reason, third.row.recheck_at], ["empty script_page_unread", "empty", null]);
  // A browser that does see it on one of those days settles it.
  const other = await runOn(web);
  assert.equal((await runOn(web, () => ({ html: drawn("Alex Kim") }), { db: other.db, now: daysOn(90) })).said, "pending");
});

test("redirect pages: a redirect written in HTML or in a script is followed, and the site it leads to is judged", async () => {
  const kinds = (to) => ({
    "a refresh tag": `<title>Redirecting</title><meta http-equiv="refresh" content="0; url=${to}">`,
    "a refresh tag and a script": `<title>Redirecting...</title><meta http-equiv="refresh" content="0; url=${to}"><script>location = "${to}"</script>`,
    "a refresh tag, a script and a default title": `<title>Document</title><script src="/x.js"></script><meta http-equiv="refresh" content="0; url=${to}">`,
    "a script": `<title>Redirecting</title><script>location.replace("${to}")</script>`,
    "a script and no title": `<script>location.replace("${to}")</script>`,
  });
  const OTHER = "https://danareyes.dev/";
  const LINKEDIN = "https://www.linkedin.com/in/alexkim/";
  for (const kind of Object.keys(kinds(OTHER))) {
    const lead = (to, answer, web) => runOn({ [HOME]: page("", kinds(to)[kind]), ...web }, answer);
    // To another host: the site is kept there, and that address is not asked for first.
    const other = await lead(OTHER, () => ({ finalUrl: OTHER, html: drawn("Dana Reyes") }));
    assert.deepEqual([other.said, other.row.url, other.asked.length], ["pending", OTHER, 2], kind);
    // To another page of the same host.
    const same = await lead(`${HOME}en/`, () => ({ finalUrl: `${HOME}en/`, html: drawn("Alex Kim") }), { [`${HOME}en`]: drawn("Alex Kim") });
    assert.deepEqual([same.said, same.row.url, same.asked.length], ["pending", `${HOME}en`, 3], kind);
    // To a platform: not a site of the person's own, for good, whatever stands there.
    const platform = await lead(LINKEDIN, () => ({ finalUrl: LINKEDIN, html: WALL }));
    assert.deepEqual([platform.said, platform.row.recheck_at], ["not_portfolio redirects_to_platform", null], kind);
    // To an error page: judged by its words, since the renderer gives the first page's status.
    const error = await lead(OTHER, () => ({ finalUrl: OTHER, html: page("404 There isn't a GitHub Pages site here.", "<title>Site not found</title>") }));
    assert.equal(error.said, "parked parked_or_error_page", kind);
    // To an address that does not answer (the browser's own error page), or no browser to follow it: looked at again.
    const gone = await lead(OTHER, () => ({ finalUrl: "chrome-error://chromewebdata/", html: "<html><head></head><body></body></html>", navError: "net::ERR_NAME_NOT_RESOLVED" }));
    const unread = await lead(OTHER);
    for (const r of [gone, unread]) assert.deepEqual([r.said.split(" ")[0], r.row.url, r.row.recheck_at], ["empty", HOME, daysOn(90).toISOString()], kind);
  }
});

test("redirect pages: one that leads to a site with a row of its own is a duplicate of it", async () => {
  const DANA = "https://danareyes.dev/";
  const ABOUT = `${DANA}about`;
  const web = { [HOME]: shell("Alex Kim"), [DANA]: drawn("Dana Reyes"), [ABOUT]: drawn("Dana Reyes") };
  const fetchPage = async (u) => new Response(web[u] ?? "", { status: web[u] ? 200 : 404, headers: { "content-type": "text/html" } });
  const renderPage = async () => ({ status: 200, finalUrl: DANA, html: web[DANA] });
  const db = await fresh();
  for (const [i, url] of [DANA, HOME, ABOUT].entries()) await addFound(db, [{ url, source: "is-a-dev" }], { now: daysOn(i - 3) });
  await runDiscovery({ db, io: { fetchPage, renderPage }, caps: discoveryCaps(""), sources: [], now: NOW, log: () => {} });
  const { rows } = await db.execute("SELECT url, status, reason FROM discovery_sites");
  const said = Object.fromEntries(rows.map((r) => [r.url, r.reason ?? r.status]));
  assert.deepEqual(said, { [HOME]: "duplicate", [DANA]: "pending", [ABOUT]: "duplicate" });
});

test("addresses: one a script put in the browser's bar counts on the same host only when the server has it", async () => {
  const SHELL = shell("Alex Kim | Web developer");
  const PAGES = "https://alexkim.github.io/";
  // The browser's address, what the server says there, the address kept, and the plain requests: robots.txt, the page and, at most, that address.
  const cases = {
    "a router's address the server does not have": [`${HOME}home`, 404, HOME, 3],
    "an address it refuses": [`${HOME}home`, 403, HOME, 3],
    "an address it fails on": [`${HOME}home`, 500, HOME, 3],
    "an address it does not answer": [`${HOME}home`, new Error("fetch failed"), HOME, 3],
    "a router's address with www": ["https://www.alexkim.dev/home", 404, HOME, 3],
    "an address it sends back to the home page": [`${HOME}home`, { from: HOME, html: SHELL }, HOME, 3],
    "a page it has": [`${HOME}en`, SHELL, `${HOME}en`, 3],
    "a page it has, asked for as a row spells it": [`${HOME}en/?from=home#top`, { from: `${HOME}en/`, html: SHELL }, `${HOME}en`, 3],
    "a page it has, answered as index.html": [`${HOME}en/`, { from: `${HOME}en/index.html`, html: SHELL }, `${HOME}en`, 3],
    // A project page is a site of its own (known.mjs), so it takes a clear no to say that it is not the one shown.
    "a project page": [`${PAGES}portfolio/`, { from: `${PAGES}portfolio/`, html: SHELL }, `${PAGES}portfolio`, 3],
    "a project page it is too busy to show": [`${PAGES}portfolio/`, 429, `${PAGES}portfolio`, 3],
    "a project page it fails on": [`${PAGES}portfolio/`, 503, `${PAGES}portfolio`, 3],
    "a project page it does not answer": [`${PAGES}portfolio/`, new Error("fetch failed"), `${PAGES}portfolio`, 3],
    "a project page it does not have": [`${PAGES}home`, 404, PAGES, 3],
    "the same page with a hash": [`${HOME}#/home`, 404, HOME, 2],
    "the same page with a query": [`${HOME}?lang=en`, 404, HOME, 2],
    "the same page as index.html": [`${HOME}index.html`, 404, HOME, 2],
    "the same page with www": ["https://www.alexkim.dev/", 404, HOME, 2],
    "another host": ["https://danareyes.dev/home", 404, "https://danareyes.dev/home", 2],
  };
  for (const [what, [address, says, kept, requests]] of Object.entries(cases)) {
    const url = address.startsWith(PAGES) ? PAGES : HOME;
    const asks = normalizeCandidate(address).url;
    const r = await runOn({ [asks]: says, [url]: SHELL }, () => ({ finalUrl: address, html: drawn("Alex Kim") }), { url });
    assert.deepEqual([r.said, r.row.url], ["pending", kept], what);
    assert.deepEqual(r.asked, [`${url}robots.txt`, url, asks].slice(0, requests), what);
    // Asked as the page was: the same headers, and a time limit.
    assert.deepEqual(r.inits[requests - 1].headers, r.inits[1].headers, what);
    assert.ok(r.inits[requests - 1].signal instanceof AbortSignal, what);
    // A limit of its own: the page's own is over before the browser is done.
    if (requests === 3) assert.notEqual(r.inits[2].signal, r.inits[1].signal, what);
    // The listing rule reads the address too (confidence.mjs): the evidence names the one kept.
    assert.equal(normalizeCandidate(r.evidence.finalUrl).url, kept, what);
  }
  // Where the server's own redirect came first, the address it led to is the one to fall back on.
  const moved = await runOn({ [HOME]: { from: `${HOME}en`, html: SHELL } }, () => ({ finalUrl: `${HOME}en/home`, html: drawn("Alex Kim") }));
  assert.deepEqual([moved.row.url, moved.asked.at(-1)], [`${HOME}en`, `${HOME}en/home`]);
});

test("the browser: a page that takes too long is given up on, and the next one is opened", async () => {
  const { cappedRenderer } = await import("../pipeline/discovery/run.mjs");
  const DANA = "https://danareyes.dev/";
  const render = (u) => (u === HOME ? new Promise(() => {}) : Promise.resolve({ status: 200, finalUrl: u, html: drawn("Dana Reyes") }));
  const browser = cappedRenderer(5, () => ({ render, close: async () => {} }), 20);
  await assert.rejects(browser.renderPage(HOME), /took over 20 ms/);
  const hangs = await runOn({ [HOME]: shell("Alex Kim | Web developer") }, browser.renderPage);
  const draws = await runOn({ [DANA]: shell("Dana Reyes | Web developer") }, browser.renderPage, { url: DANA });
  assert.deepEqual([hangs.said, hangs.evidence.rendered], ["pending", undefined]);
  assert.deepEqual([draws.said, draws.evidence.rendered], ["pending", true]);
  // A page given up on was opened all the same.
  assert.equal(browser.count(), 3);
});

test("the browser: a page gets 60 seconds, more than the renderer's own limits add up to", async (t) => {
  const { cappedRenderer } = await import("../pipeline/discovery/run.mjs");
  const { SETTLE_THIN_MAX_MS } = await import("../pipeline/render.mjs");
  assert.ok(20000 + 1000 + 6000 + SETTLE_THIN_MAX_MS < 60000);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let over = "";
  cappedRenderer(1, () => ({ render: () => new Promise(() => {}) })).renderPage(HOME).catch((e) => (over = e.message));
  for (const [ms, says] of [[59999, ""], [1, "the page took over 60000 ms"]]) {
    t.mock.timers.tick(ms);
    await new Promise((done) => setImmediate(done));
    assert.equal(over, says);
  }
});

/**
 * A stand-in for the browser with one tab. `open(request)` is what opening the page does: request() is the tab asking
 * for the page once, request({ ... }) for something else. Closing ends what the tab is waiting for, as in a real one.
 */
function standInBrowser(open) {
  const did = { opened: 0, closed: 0 };
  const main = {};
  let heard = () => {};
  let end;
  const gone = new Promise((_, reject) => (end = () => reject(new Error("Target page, context or browser has been closed"))));
  gone.catch(() => {});
  const request = ({ navigation = true, frame = main, from = null } = {}) => heard({ isNavigationRequest: () => navigation, frame: () => frame, redirectedFrom: () => from });
  const tab = {
    on: (event, hear) => event === "request" && (heard = hear),
    mainFrame: () => main,
    goto: () => (did.opened++, Promise.race([open(request), gone])),
    waitForLoadState: async () => {},
    url: () => HOME,
    title: async () => "Alex Kim",
    evaluate: async (read) => (read.name === "readRenderedPage" ? { text: "Alex Kim", media: false, html: drawn("Alex Kim") } : null),
  };
  const context = { newPage: async () => tab, close: async () => (did.closed++, end()) };
  return { did, browser: { version: () => "158.0", newContext: async () => context, close: async () => {} } };
}

test("the browser: a page may load 20 times, and is left when it loads once more", async () => {
  const { createRenderer } = await import("../pipeline/render.mjs");
  for (const [loads, said] of [[1, "Alex Kim"], [20, "Alex Kim"], [21, "the page loaded more than 20 times"]]) {
    const { did, browser } = standInBrowser(async (request) => {
      for (let i = 0; i < loads; i++) {
        request();
        // Not loads of the page: a further step of a server's redirect, a frame in the page, a picture.
        for (const other of [{ from: {} }, { frame: {} }, { navigation: false }]) request(other);
      }
      return { status: () => 200 };
    });
    const got = await createRenderer({ launch: async () => browser }).render(HOME).then((r) => r.title, (e) => e.message);
    assert.deepEqual([got, did], [said, { opened: 1, closed: 1 }], `${loads} loads`);
  }
  // One left while it loads is closed at once, not when its time is up.
  const { did, browser } = standInBrowser((request) => (Array.from({ length: 21 }, () => request()), new Promise(() => {})));
  await assert.rejects(createRenderer({ launch: async () => browser }).render(HOME), { name: "PageLoadsError" });
  assert.equal(did.closed, 1);
});

test("the browser: a page that is given up on is closed", async () => {
  const { cappedRenderer } = await import("../pipeline/discovery/run.mjs");
  const { createRenderer } = await import("../pipeline/render.mjs");
  const forever = () => new Promise(() => {});
  const { did, browser } = standInBrowser(forever);
  await assert.rejects(cappedRenderer(1, () => createRenderer({ launch: async () => browser }), 20).renderPage(HOME), /^Error: the page took over 20 ms$/);
  assert.deepEqual(did, { opened: 1, closed: 1 });
  // One whose turn in the browser comes only after that is not opened any more.
  const late = standInBrowser(forever);
  let start;
  const slow = cappedRenderer(1, () => createRenderer({ launch: () => new Promise((done) => (start = () => done(late.browser))) }), 20);
  await assert.rejects(slow.renderPage(HOME), /took over 20 ms/);
  start();
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(late.did, { opened: 0, closed: 1 });
  // One that was read in time is closed once it is read, and not again when its time would be up.
  const read = standInBrowser(async () => ({ status: () => 200 }));
  assert.equal((await cappedRenderer(1, () => createRenderer({ launch: async () => read.browser }), 20).renderPage(HOME)).title, "Alex Kim");
  await new Promise((done) => setTimeout(done, 40));
  assert.deepEqual(read.did, { opened: 1, closed: 1 });
});

test("the browser: the address it ends on is the one whose page it read, however slowly that answers", async () => {
  const { createRenderer } = await import("../pipeline/render.mjs");
  const DANA = "https://danareyes.dev/";
  // The redirect is still under way when the reading starts: that waits for the page it leads to.
  let at = HOME;
  const tab = {
    goto: async () => ({ status: () => 200 }),
    waitForLoadState: async () => {},
    url: () => at,
    title: async () => (at === DANA ? "Dana Reyes" : `Loading ${DANA}`),
    evaluate: async (read) => (read.name === "readRenderedPage" ? ((at = DANA), { text: "Dana Reyes", media: false, html: drawn("Dana Reyes") }) : null),
  };
  const launch = async () => ({ version: () => "158.0", newContext: async () => ({ newPage: async () => tab, close: async () => {} }), close: async () => {} });
  const r = await createRenderer({ launch }).render(HOME);
  assert.deepEqual([r.finalUrl, r.title, r.text], [DANA, "Dana Reyes", "Dana Reyes"]);
});

test("caps: DISCOVERY_CAPS overrides the defaults, junk is ignored", () => {
  assert.equal(discoveryCaps("").found, 600);
  assert.equal(discoveryCaps("").render, 200);
  assert.equal(discoveryCaps('{"found": 10, "recheck": -3, "x": 5}').found, 10);
  assert.equal(discoveryCaps('{"recheck": -3}').recheck, 0);
  // The removed AI screen's cap, still in an old DISCOVERY_CAPS, is ignored.
  assert.equal("screenRequests" in discoveryCaps('{"screenRequests": 25}'), false);
  assert.equal(discoveryCaps("nope").reviewWaiting, 25);
  // The retired grader hand-off's caps, still in an old DISCOVERY_CAPS, are ignored.
  assert.equal("handoffPerDay" in discoveryCaps('{"handoffPerDay": 5}'), false);
});
