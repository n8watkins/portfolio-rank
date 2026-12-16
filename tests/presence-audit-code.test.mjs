// The presence audit's code half (lib/presence/audit, docs/PRESENCE-AUDIT.md):
// everything with one right answer, measured without a model. GitHub and the
// site are replayed from a recording of the real services
// (tests/fixtures/presence-audit/n8watkins.json); pictures are encoded here
// with sharp and a resume PDF is generated. No network, no key.
import { test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { fixture, replay } from "./fixtures/presence-audit/replay.mjs";
import { makePdf } from "./helpers/make-pdf.mjs";
import { normalizeForQuote, quoteFound, verifyEvidence, checksFromVerdicts, draftsFromFindings } from "../lib/presence/audit/common.mjs";
import { GithubAuditError, githubCodeChecks, measureGithub, pinnedFromProfileHtml, readmeFacts } from "../lib/presence/audit/github.mjs";
import { MAX_IMAGE_BYTES, checkImage, imageInfo, sha256Hex, toBase64, usableImages } from "../lib/presence/audit/image.mjs";
import { customUrlCheck, matchesResumeCheck, parseCsv, profileSlug, readExport } from "../lib/presence/audit/linkedin.mjs";
import { primaryPhoto, sameImageCheck, sizeCheck } from "../lib/presence/audit/photo.mjs";
import { linksInText, readResume, resumeCodeChecks } from "../lib/presence/audit/resume.mjs";
import { parseResumeDeterministic } from "../lib/builder/resume.mjs";
import { altFacts, checkAllLinks, headFacts, linkVerdict, measureSite, profileLinks, siteCodeChecks } from "../lib/presence/audit/site.mjs";
import { surfaceScore } from "../lib/presence/audit/score.mjs";
import { crossLinksCheck } from "../lib/presence/audit/together.mjs";
import fs from "node:fs";

const NOW = new Date(fixture.recordedAt);
const byId = (checks) => Object.fromEntries(checks.map((c) => [c.id, c]));
const picture = (width, height, format = "jpeg") => sharp({ create: { width, height, channels: 3, background: { r: 120, g: 90, b: 60 } } })[format]().toBuffer().then((b) => new Uint8Array(b));

test("GitHub, from the recording: profile basics, pins, topics, demo links, activity", async () => {
  const net = replay();
  const g = await measureGithub(`https://github.com/${fixture.login}`, { fetchImpl: net.fetchImpl, fetcher: net.fetcher, now: NOW });
  assert.equal(g.login, "n8watkins");
  assert.equal(g.profile.bio, null, "the API's bio is null");
  assert.equal(g.profileReadme, null, "n8watkins/n8watkins has no README");
  assert.equal(g.profile.company, "Lobi Technologies Inc.");
  assert.equal(g.pinSource, "profile page", "without a token, pins are read from the public profile page");
  assert.deepEqual(g.pinned.map((p) => p.name), ["dev-portfolio", "portfolio-rank", "n8builds-web", "open-ping", "scribe", "net_trailers"]);
  assert.deepEqual(g.pinned.filter((p) => !p.topics.length).map((p) => p.name), ["portfolio-rank", "open-ping", "net_trailers"]);
  assert.deepEqual(g.pinned.filter((p) => !p.homepage).map((p) => p.name), ["open-ping"]);
  assert.ok(g.pinned.every((p) => p.readme.length > 500), "every pin's README was read");

  const c = byId(githubCodeChecks(g, NOW));
  // Set: photo, site link. Not set: profile README, bio. 2 of 4.
  assert.deepEqual([c["github.profile_basics"].status, c["github.profile_basics"].value], ["partial", 0.5]);
  assert.match(c["github.profile_basics"].note, /Not set: profile README, bio\. The API returns "bio": null\./);
  // Descriptions 6 of 6, topics 3 of 6, working website links 5 of 6: 14 of 18.
  assert.equal(c["github.pin_metadata"].status, "partial");
  assert.equal(c["github.pin_metadata"].value, 14 / 18);
  assert.match(c["github.pin_metadata"].note, /Topics 3 of 6 \(none on portfolio-rank, open-ping, net_trailers\)\. Website link 5 of 6 \(none on open-ping\); all of them load\./);
  assert.equal(c["github.activity"].status, "pass");
  assert.ok(net.requests.every((r) => /api\.github\.com|github\.com\/n8watkins$|n8builds\.dev|portfoliorank\.dev/.test(r)), "only GitHub and the pins' own links were asked for");
});

test("GitHub: a bad name, an unknown account and a rate limit each say what happened", async () => {
  const deps = { fetcher: async () => null, now: NOW };
  await assert.rejects(measureGithub("not a login!", { ...deps, fetchImpl: async () => new Response("{}") }), (e) => e instanceof GithubAuditError && e.code === "invalid-login");
  await assert.rejects(measureGithub("ghost", { ...deps, fetchImpl: async () => new Response("", { status: 404 }) }), (e) => e.code === "not-found");
  await assert.rejects(measureGithub("ghost", { ...deps, fetchImpl: async () => new Response("", { status: 403, headers: { "x-ratelimit-remaining": "0" } }) }), (e) => e.code === "rate-limited");
  await assert.rejects(measureGithub("ghost", { ...deps, fetchImpl: async () => { throw new Error("down"); } }), (e) => e.code === "unavailable");
});

test("GitHub: an account with nothing pinned is judged on its most starred repositories, and says so", async () => {
  const repos = [
    { name: "small", fork: false, stargazers_count: 1, description: "", topics: [], homepage: "", pushed_at: "2024-01-01T00:00:00Z" },
    { name: "big", fork: false, stargazers_count: 50, description: "A thing", topics: ["x"], homepage: "https://big.example", pushed_at: "2025-01-01T00:00:00Z", archived: true },
    { name: "forked", fork: true, stargazers_count: 900 },
  ];
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.endsWith("/users/someone")) return Response.json({ login: "someone", bio: "I build things", blog: "https://someone.example", avatar_url: "https://avatars.example/1" });
    if (u.includes("/users/someone/repos")) return Response.json(repos);
    if (u.endsWith("/repos/someone/someone/readme")) return new Response("# Hi\nI am someone.");
    return new Response("", { status: 404 });
  };
  const g = await measureGithub("someone", { fetchImpl, fetcher: async () => null, now: new Date("2026-01-01T00:00:00Z") });
  assert.equal(g.pinSource, "most starred (nothing pinned)");
  assert.deepEqual(g.pinned.map((p) => p.name), ["big", "small"], "forks are not the person's own work");
  const c = byId(githubCodeChecks(g, new Date("2026-01-01T00:00:00Z")));
  assert.equal(c["github.profile_basics"].status, "pass");
  assert.match(c["github.pin_metadata"].note, /^Nothing is pinned, so these are your most starred repositories\./);
  assert.match(c["github.pin_metadata"].note, /not loading: big/);
  assert.equal(c["github.activity"].status, "fail", "last push a year ago");
  assert.match(c["github.activity"].note, /Archived but pinned: big\./);
});

test("GitHub: the pinned list is read from the profile page; a README's pictures are counted without its badges", () => {
  const html = fixture.responses["GET https://github.com/n8watkins"].body;
  assert.deepEqual(pinnedFromProfileHtml(html, "n8watkins").map((p) => `${p.owner}/${p.name}`), ["n8watkins/dev-portfolio", "n8watkins/portfolio-rank", "n8watkins/n8builds-web", "n8watkins/open-ping", "n8watkins/scribe", "n8watkins/net_trailers"]);
  assert.deepEqual(pinnedFromProfileHtml("<html>no pins</html>", "x"), []);
  const facts = readmeFacts(`# Thing\n![build](https://img.shields.io/badge/build-passing-green)\n![screenshot](docs/shot.png)\n<img src="https://user-images.githubusercontent.com/1/demo.gif" width="600">\n[![Deploy](https://vercel.com/button)](https://vercel.com/new)\n\n## Getting started\nnpm install`);
  assert.deepEqual(facts.visuals, ["docs/shot.png", "https://user-images.githubusercontent.com/1/demo.gif"]);
  assert.equal(facts.badges, 2);
  assert.equal(facts.runHeading, true);
  assert.deepEqual(readmeFacts("Just words."), { bytes: 11, visuals: [], badges: 0, runHeading: false });
});

test("the site, from the recording: head tags, alt text, every link, https, domain and contact", async () => {
  const net = replay();
  const m = await measureSite({ url: fixture.site }, { fetcher: net.fetcher, now: NOW });
  assert.equal(m.ok, true);
  assert.equal(m.head.title, "Nathan Watkins | Full-Stack Developer");
  assert.match(m.head.description, /^Nathan Watkins, full-stack developer in Los Angeles/);
  assert.deepEqual(m.profiles, { github: ["github.com/n8watkins"], linkedin: ["linkedin.com/in/n8watkins"], x: ["x.com/n8watkins"], email: true });
  assert.equal(m.linkCheck.checked, 35);
  assert.deepEqual(m.linkCheck.broken, [{ url: "https://donovangolf.com/", status: 503, verdict: "broken" }]);
  assert.deepEqual(m.linkCheck.blocked.map((b) => b.status), [999], "LinkedIn's bot wall is unsure, not broken");

  const c = byId(siteCodeChecks(m, {}));
  assert.equal(c["site.links"].status, "fail");
  assert.match(c["site.links"].note, /^1 of 35 links broken: https:\/\/donovangolf\.com\/ \(503\)\. 1 block automated checks/);
  assert.equal(c["site.https"].status, "pass");
  assert.equal(c["site.meta"].status, "pass");
  assert.equal(c["site.domain_contact"].status, "pass");
  assert.equal(c["site.alt_text"].status, "pass");
  // Without a browser capture, what only a browser can measure is not checked, and not scored.
  assert.deepEqual([c["site.fast"].status, c["site.phone_fit"].status, c["site.contrast"].status], ["not_checked", "not_checked", "not_checked"]);
  // https 1 + links 0 (weight 2) + meta 1 + alt 1 + domain_contact 1 = 4 of 6 = 67
  assert.equal(surfaceScore(Object.values(c)), 67);
});

test("the site: what a browser capture adds (speed, phone width, contrast), by Core Web Vitals' own lines", async () => {
  const m = await measureSite({ url: fixture.site }, { fetcher: replay().fetcher, now: NOW });
  const checks = (capture) => byId(siteCodeChecks(m, capture));
  const fast = checks({ perf: { fcpMs: 900, lcpMs: 1400, transferBytes: 512_000, source: "test" }, phoneLayout: { viewportWidth: 390, scrollWidth: 390 }, contrast: { measured: 223, failing: [{ text: "View all 11", ratio: 3.57, need: 4.5 }] } });
  assert.equal(fast["site.fast"].status, "pass");
  assert.match(fast["site.fast"].note, /First contentful paint 0\.90s, largest contentful paint 1\.40s, 500 KB transferred \(test\)\./);
  assert.equal(fast["site.phone_fit"].status, "pass");
  assert.equal(fast["site.contrast"].status, "pass", "1 of 223 is under one percent");
  assert.match(fast["site.contrast"].note, /222 of 223 text elements have enough contrast\. Short: "View all 11" at 3\.57:1 \(needs 4\.5:1\)/);
  const slow = checks({ perf: { fcpMs: 1700, lcpMs: 3100, source: "test" }, phoneLayout: { viewportWidth: 390, scrollWidth: 512 }, contrast: { measured: 100, failing: Array.from({ length: 30 }, () => ({ text: "x", ratio: 2, need: 4.5 })) } });
  assert.deepEqual([slow["site.fast"].status, slow["site.fast"].value], ["partial", 0.5], "the worse of the two paints decides");
  assert.equal(checks({ perf: { fcpMs: 3500, source: "test" } })["site.fast"].status, "fail");
  assert.equal(slow["site.phone_fit"].status, "fail");
  assert.match(slow["site.phone_fit"].note, /At 390px wide the page is 512px wide, so it scrolls sideways\./);
  assert.equal(slow["site.contrast"].status, "fail");
});

test("the site: an address that does not answer, or answers with an error, fails with a sentence", async () => {
  assert.deepEqual(await measureSite({ url: "https://nowhere.example" }, { fetcher: async () => null, now: NOW }), { ok: false, error: "We couldn't reach that address (it didn't answer, or it points somewhere we don't visit)." });
  const gone = await measureSite({ url: "https://gone.example" }, { fetcher: async (url) => ({ res: new Response("", { status: 404 }), finalUrl: url }), now: NOW });
  assert.deepEqual(gone, { ok: false, error: "The page answered with an error (HTTP 404)." });
});

test("the site's small readers: head tags, alt text, link verdicts, profile links", async () => {
  const html = `<html><head><title>Ada &amp; Co</title><meta name="description" content="Builds engines"><meta property="og:image" content="/card.png"><link rel="shortcut icon" href="fav.ico"></head><body><img src="a.png"><img src="b.png" alt=""><img src="c.png" alt="A chart"></body></html>`;
  assert.deepEqual(headFacts(html, "https://ada.example/about"), { title: "Ada & Co", description: "Builds engines", shareImage: "https://ada.example/card.png", icon: "https://ada.example/fav.ico" });
  assert.deepEqual(headFacts("<html></html>", "https://ada.example"), { title: "", description: "", shareImage: null, icon: null });
  assert.deepEqual(altFacts(html), { images: 3, missing: 1, empty: 1 });
  assert.deepEqual([200, 301, 401, 403, 404, 405, 429, 500, 503, 999, null].map(linkVerdict), ["ok", "ok", "blocked", "blocked", "broken", "blocked", "blocked", "broken", "broken", "blocked", "broken"]);
  assert.deepEqual(profileLinks([{ href: "https://github.com/ada" }, { href: "https://github.com/ada/engine" }, { href: "https://www.linkedin.com/in/ada-l/" }, { href: "mailto:ada@example.org" }]), { github: ["github.com/ada"], linkedin: ["linkedin.com/in/ada-l"], x: [], email: true });

  // HEAD first; GET only when HEAD did not load. A fetch that throws counts as no answer.
  const asked = [];
  const fetcher = async (url, { method }) => {
    asked.push(`${method} ${url}`);
    if (url.includes("throws")) throw new Error("boom");
    const status = url.includes("head-refused") ? (method === "HEAD" ? 405 : 200) : url.includes("dead") ? 404 : 200;
    return { res: new Response(null, { status }), finalUrl: url };
  };
  const got = await checkAllLinks(["https://ok.example", "https://head-refused.example", "https://dead.example", "https://throws.example"], fetcher, { concurrency: 2 });
  assert.deepEqual([got.checked, got.ok, got.broken.map((b) => b.url)], [4, 2, ["https://dead.example", "https://throws.example"]]);
  assert.deepEqual(asked.filter((a) => a.includes("ok.example")), ["HEAD https://ok.example"]);
  assert.ok(asked.includes("GET https://head-refused.example"));
});

test("pictures: the real type and size come from the bytes, for JPEG, PNG, WebP and GIF", async () => {
  assert.deepEqual(imageInfo(await picture(640, 480, "jpeg")), { mediaType: "image/jpeg", width: 640, height: 480 });
  assert.deepEqual(imageInfo(await picture(321, 123, "png")), { mediaType: "image/png", width: 321, height: 123 });
  assert.deepEqual(imageInfo(await picture(500, 700, "webp")), { mediaType: "image/webp", width: 500, height: 700 });
  assert.deepEqual(imageInfo(await picture(64, 48, "gif")), { mediaType: "image/gif", width: 64, height: 48 });
  const lossless = new Uint8Array(await sharp({ create: { width: 77, height: 55, channels: 4, background: { r: 1, g: 2, b: 3, alpha: 0.5 } } }).webp({ lossless: true }).toBuffer());
  assert.deepEqual(imageInfo(lossless), { mediaType: "image/webp", width: 77, height: 55 });
  assert.equal(imageInfo(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'></svg>, which is not a picture we send")), null);
  assert.equal(imageInfo(new Uint8Array(4)), null);
  assert.equal(imageInfo(/** @type {any} */ ("nope")), null);

  const jpg = await picture(640, 480);
  assert.deepEqual(checkImage({ id: "a", label: "A", data: jpg }), { ok: true, image: { id: "a", label: "A", data: jpg, mediaType: "image/jpeg", width: 640, height: 480 } });
  assert.deepEqual(checkImage({ id: "a", label: "A", mediaType: "image/png", data: jpg }).image.mediaType, "image/jpeg", "what the caller claimed is not believed");
  assert.deepEqual(checkImage({ id: "t", label: "T", data: new TextEncoder().encode("this is a text file, not an image at all") }), { ok: false, reason: "t: not a JPEG, PNG, WebP or GIF file" });
  assert.deepEqual(checkImage({ id: "u", label: "U", url: "https://example.org/a.png" }).ok, true);
  assert.deepEqual(checkImage({ id: "n", label: "N" }), { ok: false, reason: "n: no image data and no address" });
  const big = new Uint8Array(MAX_IMAGE_BYTES + 1);
  big.set(jpg);
  assert.equal(checkImage({ id: "b", label: "B", data: big }).reason, "b: larger than 5 MB");
  assert.deepEqual(usableImages([undefined, { id: "a", label: "A", data: jpg }, { id: "t", label: "T", data: new Uint8Array(40) }]).skipped, ["t: not a JPEG, PNG, WebP or GIF file"]);

  assert.equal(await sha256Hex(new TextEncoder().encode("abc")), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.equal(toBase64(jpg), Buffer.from(jpg).toString("base64"));
});

test("photo: size by the shortest side; the picture people meet most; the same image everywhere", async () => {
  assert.equal(sizeCheck({ id: "a", label: "", width: 828, height: 828 }).status, "pass");
  assert.equal(sizeCheck({ id: "a", label: "", width: 460, height: 300 }).status, "partial");
  assert.equal(sizeCheck({ id: "a", label: "", width: 120, height: 120 }).status, "fail");
  assert.equal(sizeCheck({ id: "a", label: "" }).status, "not_checked");

  const photo = (id, shownOn, hash) => ({ image: { id, label: id }, shownOn, hash });
  const art = photo("art", ["GitHub avatar", "site hero"], "h1");
  const head = photo("head", ["share card"], "h2");
  assert.equal(primaryPhoto([head, art]).image.id, "art");
  assert.equal(primaryPhoto([head]).image.id, "head");

  // Two different pictures across three places, the bigger one in two of them.
  const split = sameImageCheck([art, head], []);
  assert.deepEqual([split.status, split.value, split.by], ["partial", 2 / 3, "ai"]);
  assert.match(split.note, /2 different pictures across 3 places: \(1\) GitHub avatar, site hero; \(2\) share card\./);
  // The same file twice is the same picture, by its hash: code decided.
  const sameFile = sameImageCheck([art, photo("copy", ["LinkedIn"], "h1")], []);
  assert.deepEqual([sameFile.status, sameFile.by], ["pass", "code"]);
  // Different files the model says are one picture (a resized copy): the model decided.
  const resized = sameImageCheck([art, photo("small", ["LinkedIn"], "h3")], [["art", "small"]]);
  assert.deepEqual([resized.status, resized.by], ["pass", "ai"]);
  // Three different pictures: a fail.
  assert.equal(sameImageCheck([photo("a", ["x"], "1"), photo("b", ["y"], "2"), photo("c", ["z"], "3")], []).status, "fail");
  // One place only, or a picture shown nowhere yet: nothing to compare.
  assert.equal(sameImageCheck([photo("a", ["x"], "1"), photo("up", [], "2")], []).status, "not_checked");
  // A group naming a picture we never showed is ignored.
  assert.equal(sameImageCheck([art, head], [["art", "ghost"]]).status, "partial");
});

test("LinkedIn: the export's CSV files, the profile address, and jobs against the resume", () => {
  const csv = 'Notes:\n"When exporting your data, some fields are omitted."\n\nFirst Name,Last Name,Maiden Name,Address,Birth Date,Headline,Summary,Industry,Zip Code,Geo Location,Twitter Handles,Websites,Instant Messengers\nRowan,Vale,,"1234 Example Street, Portland",Jan 1,"Frontend Engineer, maps and charts","I build ""fast"" interfaces.\nSecond line.",Software,97201,Portland,,[PORTFOLIO:https://rowan.example],\n';
  const rows = parseCsv(csv, "Headline");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].Summary, 'I build "fast" interfaces.\nSecond line.');
  assert.deepEqual(parseCsv("a,b\r\n1,2\r\n\r\n3,\r\n"), [{ a: "1", b: "2" }, { a: "3", b: "" }]);
  assert.deepEqual(parseCsv("x,y\n1,2", "Headline"), [], "not the file we asked for");
  assert.deepEqual(parseCsv(""), []);

  const ex = readExport({ profile: csv, positions: "Company Name,Title,Description,Location,Started On,Finished On\nCivic Studio,Senior Frontend Engineer,Maps,Remote,Apr 2022,\nHarbor Analytics Inc.,Frontend Dev,,Portland,Jun 2019,Mar 2021\nOld Shop,Intern,,,2012,2013\n", skills: "Name\nReact\nTypeScript\n" });
  assert.deepEqual([ex.name, ex.headline, ex.skills], ["Rowan Vale", "Frontend Engineer, maps and charts", ["React", "TypeScript"]]);
  assert.equal(ex.positions.length, 3);
  assert.ok(!JSON.stringify(ex).includes("97201") && !JSON.stringify(ex).includes("Example Street") && !JSON.stringify(ex).includes("Jan 1"), "the address, postcode and birth date are not read");

  assert.equal(profileSlug({ profileUrl: "https://www.linkedin.com/in/Rowan-Vale/" }), "rowan-vale");
  assert.equal(profileSlug({ text: "Contact\nwww.linkedin.com/in/rowan-vale-1a2b3c4d (LinkedIn)" }), "rowan-vale-1a2b3c4d");
  assert.equal(profileSlug({}), null);
  assert.deepEqual([customUrlCheck("rowan-vale").status, customUrlCheck("n8watkins").status, customUrlCheck("rowan-vale-1a2b3c4d").status, customUrlCheck("rowan-vale-908754231").status, customUrlCheck(null).status], ["pass", "pass", "fail", "fail", "not_checked"]);
  assert.equal(customUrlCheck("rowan-webdev").status, "pass", "a word is not a generated id");

  const resume = parseResumeDeterministic(fs.readFileSync(new URL("./fixtures/builder/resume-complete.txt", import.meta.url), "utf8")).experience;
  const cmp = matchesResumeCheck(ex.positions, resume);
  // Civic Studio agrees. Harbor Analytics: "Frontend Dev" against "Frontend Developer", ended 2021 against 2022.
  assert.deepEqual([cmp.status, cmp.value], ["partial", 0.5]);
  assert.match(cmp.note, /^1 of 2 jobs on both differ\. Harbor Analytics Inc\.: title "Frontend Dev" on LinkedIn, "Frontend Developer" on the resume; ended Mar 2021 on LinkedIn, 2022-03 on the resume\.$/);
  assert.equal(matchesResumeCheck(ex.positions.slice(0, 1), resume).status, "pass");
  assert.equal(matchesResumeCheck([], resume).status, "not_checked");
  assert.equal(matchesResumeCheck(ex.positions, null).status, "not_checked");
  assert.equal(matchesResumeCheck(ex.positions.slice(2), resume).status, "not_checked", "a job the resume leaves out is not a mismatch");
});

test("resume: text as a hiring system reads it, pages from the PDF, links written out", async () => {
  const text = fs.readFileSync(new URL("./fixtures/builder/resume-complete.txt", import.meta.url), "utf8");
  assert.deepEqual(linksInText(text), ["https://nightbus.example.org", "https://github.com/rowan-vale-example", "https://linkedin.com/in/rowan-vale-example"]);
  assert.deepEqual(linksInText("mail rowan@github.com/x or see (https://a.example/b)."), ["https://a.example/b"]);

  const fromText = await readResume({ text });
  assert.deepEqual([fromText.pages, fromText.pdf, fromText.unreadable], [null, null, null]);
  const c = byId(resumeCodeChecks(fromText, parseResumeDeterministic(fromText.text), { checked: 3, ok: 2, blocked: [], broken: [{ url: "https://nightbus.example.org", status: 404, verdict: "broken" }] }));
  assert.equal(c["resume.reads_as_text"].status, "pass");
  assert.equal(c["resume.length"].status, "not_checked", "pages are counted from a PDF only");
  assert.equal(c["resume.links"].status, "fail");
  assert.match(c["resume.links"].note, /1 of 3 links broken: https:\/\/nightbus\.example\.org \(404\)\./);

  const pdf = makePdf(text.split("\n").map((l) => l.replace(/[•–]/g, "-")));
  const fromPdf = await readResume({ pdf });
  assert.equal(fromPdf.pages, 1);
  assert.match(fromPdf.text, /Senior Frontend Engineer, Civic Studio/);
  const p = byId(resumeCodeChecks(fromPdf, parseResumeDeterministic(fromPdf.text), null));
  assert.deepEqual([p["resume.length"].status, p["resume.length"].note], ["pass", "1 page."]);
  assert.equal(p["resume.links"].status, "not_checked");

  // A PDF with no text layer: a hiring system gets nothing, and the check says so.
  const empty = await readResume({ pdf: makePdf([""]) });
  assert.equal(empty.text, "");
  assert.equal(resumeCodeChecks(empty, parseResumeDeterministic(""), null)[0].status, "fail");
  // Thin text: no sections a hiring system looks for.
  const thin = await readResume({ text: "hello there this is not really a resume but it is long enough to be text" });
  assert.equal(resumeCodeChecks(thin, parseResumeDeterministic(thin.text), null)[0].status, "fail");
});

test("together: each place links to the others, counted pair by pair", () => {
  const read = (id, facts) => ({ id, status: "read", source: id, summary: "", checks: [], findings: [], facts, corpus: [], imageIds: [], caveats: [] });
  const site = read("site", { url: "https://portfolio.n8builds.dev/", profiles: { github: ["github.com/n8watkins"], linkedin: ["linkedin.com/in/n8watkins"], x: [] } });
  const github = read("github", { login: "n8watkins", blog: "n8builds.dev", social: [] });
  // Site to GitHub: yes. Site to LinkedIn: yes. GitHub to site: no (it links to a different host). GitHub to LinkedIn: no.
  const c = crossLinksCheck({ site, github });
  assert.deepEqual([c.status, c.value], ["partial", 0.5]);
  assert.match(c.note, /^2 of 4 links between your places exist\. Missing: GitHub to your site; GitHub to LinkedIn\. Present: Your site to GitHub; Your site to LinkedIn\.$/);
  const linked = crossLinksCheck({ site, github: read("github", { login: "n8watkins", blog: "https://portfolio.n8builds.dev", social: ["https://www.linkedin.com/in/n8watkins"] }) });
  assert.equal(linked.status, "pass");
  assert.equal(crossLinksCheck({ site: read("site", { url: "https://a.example", profiles: {} }) }).status, "not_checked");
  assert.equal(crossLinksCheck({ site, github: { ...github, status: "failed" } }).value, 1, "a place that could not be read is not counted against the others");
});

test("evidence: a quote must be in the text the model was shown; a screenshot must be one it was shown", () => {
  const corpus = normalizeForQuote("Hi, I’m Nathan  —  I build “AI apps”\nand client sites. WHERE I WORK techforpros.com");
  assert.equal(quoteFound("Hi, I'm Nathan", corpus), true, "curly quotes, case and spacing are ironed flat");
  assert.equal(quoteFound('"AI apps" and client sites', corpus), true);
  assert.equal(quoteFound("Hi, I'm Nathan ... client sites.", corpus), true, "each part around an ellipsis must be there");
  assert.equal(quoteFound("Hi, I'm Nathan ... award-winning", corpus), false);
  assert.equal(quoteFound("I build great AI apps", corpus), false, "a paraphrase is not a quote");
  assert.equal(quoteFound("", corpus), false);
  assert.equal(quoteFound("a", corpus), false, "too short to prove anything");

  const known = { corpus, imageIds: new Set(["site-desktop-top"]), checkIds: new Set(["site.links", "site.five_second"]) };
  const ev = verifyEvidence(
    [
      { kind: "quote", source: "page text", text: "WHERE I WORK techforpros.com", region: null },
      { kind: "quote", source: "page text", text: "Award-winning engineer", region: null },
      { kind: "screenshot", source: "site-desktop-top", text: "the surname at 11px", region: { x: 90, y: 2, w: 30, h: 5 } },
      { kind: "screenshot", source: "some-other-image", text: "x", region: null },
      { kind: "measurement", source: "site.links", text: "1 of 35 broken", region: null },
      { kind: "measurement", source: "site.made_up", text: "x", region: null },
    ],
    known
  );
  assert.deepEqual(ev.map((e) => e.verified), [true, false, true, false, true, false]);
  assert.deepEqual(ev[2].region, { x: 90, y: 2, w: 10, h: 5 }, "a box is kept inside the picture");

  const { drafts, unsupported } = draftsFromFindings(
    "site",
    [
      { title: "Fix the dead link", evidence: [{ kind: "measurement", source: "site.links", text: "503", region: null }, { kind: "quote", source: "page text", text: "never said", region: null }], why_it_matters: "w", peer: { measured: false, text: "Not measured." }, fix: "f", copy_text: "  ", effort: "5min", then_effort: null, resolves: ["site.links", "site.links", "github.readmes"] },
      { title: "Invented", evidence: [{ kind: "quote", source: "page text", text: "never said", region: null }], why_it_matters: "", peer: { measured: false, text: "" }, fix: "", copy_text: null, effort: "1hour", then_effort: null, resolves: [] },
      { title: "No evidence", evidence: [], why_it_matters: "", peer: { measured: false, text: "" }, fix: "", copy_text: null, effort: "1hour", then_effort: null, resolves: [] },
    ],
    known
  );
  assert.equal(drafts.length, 1);
  assert.deepEqual([drafts[0].id, drafts[0].evidence.length, drafts[0].resolves, drafts[0].copyText], ["site-1", 1, ["site.links"], null]);
  assert.deepEqual(unsupported.map((u) => [u.title, u.reason, u.note]), [["Invented", "unsupported", "None of its evidence could be found in what the audit collected."], ["No evidence", "unsupported", "It cited no evidence."]]);

  // A criterion the model skipped is unsure, never a silent pass; a repeat is ignored.
  const checks = checksFromVerdicts("together", [{ criterion: "one_story", status: "fail", note: "Two stories.", evidence: [] }, { criterion: "one_story", status: "pass", note: "again", evidence: [] }], known);
  assert.deepEqual(checks.map((c) => [c.id, c.status]), [["together.one_story", "fail"], ["together.same_identity", "unsure"]]);
});
