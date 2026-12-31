// The free checks (lib/grader/quick.ts), the share card (lib/tools/share.ts) and the polish check (lib/inspect.ts):
// each part of a page is read once, and what is read of it is what the patterns give on the whole page. Every page
// here is made up.
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { cpuTimer } from "./helpers/cpu-time.mjs";
import { assetUrls, normalizeHtml, pageFingerprint } from "../lib/freshness.mjs";
import { extractLinks, saysNotFound } from "../pipeline/facts.mjs";
import { firstElement, openTags, plainTitle } from "../pipeline/page-controls.mjs";
import { metaDescription } from "../pipeline/signals.mjs";

// "@/lib/x" as the app writes it: the file from the top folder, a .ts file when no ending is given.
registerHooks({
  resolve(specifier, context, next) {
    if (!specifier.startsWith("@/")) return next(specifier, context);
    const url = new URL(`../${specifier.slice(2)}`, import.meta.url);
    return next(existsSync(url) ? url.href : `${url.href}.ts`, context);
  },
});
const { measureQuick } = await import("../lib/grader/quick.ts");
const { checkShare } = await import("../lib/tools/share.ts");
const { inspectPage } = await import("../lib/inspect.ts");

const HOME = "https://annlee.dev/";
const answer = (html) => new Response(html, { status: 200, headers: { "content-type": "text/html" } });
const fetcher = (html) => async (url, init) => ({ res: init.method === "HEAD" ? new Response(null, { status: 200 }) : answer(html), finalUrl: url });
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
const share = (html) => checkShare(HOME, { fetcher: fetcher(html) });
const inspect = (html) => {
  globalThis.fetch = async (_url, init) => (init.method === "HEAD" ? new Response(null, { status: 404 }) : answer(html));
  return inspectPage(HOME);
};

test("each part of a page is read once: a long page is read in a moment, whatever it is made of", async () => {
  const names = ["script", "meta", "link", "input", "head", "title", "h1", "a"];
  const parts = [
    ...names.flatMap((name) => [`<${name}>`, `<${name} `]),
    "<!--", "<script src=x ", '<link rel="', '<link rel="x" ', '<meta name="', '<meta name="description" ', '<meta content="x" ', "<meta name=csrf ", "<input name=csrf ", "<input name=a ",
    "@font-face {", "/cdn-cgi/", '<a href="/projects/x">',
  ];
  const long = (part, length) => part.repeat(Math.ceil(length / part.length));
  const pages = [
    ...parts.map((part) => [part, long(part, 200000)]),
    ["names in one tag", `<meta ${long("csrf", 200000)}>`],
    ["names in one input", `<input ${long("name=a ", 200000)}>`],
    ["one long address", `<p>Ann</p><a href="${long("resume", 200000)}`],
    ["one long query", `<script src="/a.js?${Array.from({ length: 15000 }, (_, i) => `csrf${i}=1`).join("&")}"></script>`],
  ];
  for (const [what, html] of pages) {
    const used = cpuTimer();
    await measureQuick(HOME, { fetcher: fetcher(html) });
    await share(html);
    await inspect(html);
    saysNotFound(html);
    const ms = used();
    // 5 to 500 ms each.
    assert.ok(ms < 2500, `${JSON.stringify(what)}: ${Math.round(ms)} ms of processor time`);
  }
});

test("the fingerprint's text is what it always was", () => {
  const same = {
    // [HTML, what is left of it]
    "an inline script goes, one with an address keeps its tags": ['<script>a</script><script src="/a.js">b</script ><p>c</p>', '<script src="/a.js"></script><p>c</p>'],
    "a data-src is no address": ["<script data-src=x>a</script>b", "b"],
    "a script tag in a tag": ["<script src=x <script >a</script>b", "<script src=x b"],
    "a script that has no end": ["<p>a</p><script src=x>b", "<p>a</p>"],
    "an end with no script": ["a</script>b<script src=y>c</script>", "a</script>b<script src=y></script>"],
    "comments": ["a<!-- b --><!--> c --><!-- d", "a"],
    "font rules": ["@font-face {a}@FONT-FACE{b}c@font-face {d", "c@font-face {d"],
    "a token's tag": ['<meta name="csrf-token" content="1"><META content=2 name = x-csrf><input type=hidden name=_token><meta name="author">', '<meta name="author">'],
    "a token's name in another value": ['<meta name="a" content="csrf"><meta name=a content=csrf>', '<meta name="a" content="csrf">'],
    "a second name in the tag": ['<meta name="a" name="nonce" x>b', "b"],
    "a token's value": ["<p data-csrf-x = \"1\" xsrf='2' token=3 title=\"a csrf=b\">", '<p data-csrf-x xsrf token title="a csrf>'],
    "a token with no value": ["<p csrf csrf=>", "<p csrf csrf=>"],
    "a token in a link": ['<a href="/x?a=1&_wpnonce=2&b=3?token=4">', '<a href="/x?a=1&_wpnonce=&b=3?token=">'],
    "Cloudflare's links": ["/cdn-cgi/a/cdn-cgi/b?c=1 /cdn-cgi/d", "/cdn-cgi/a/cdn-cgi/b /cdn-cgi/d"],
    "the head in any order": ["<head><title>b</title><base></head>c", "<head></title><base><title>b</head>c"],
  };
  for (const [what, [html, want]] of Object.entries(same)) assert.equal(normalizeHtml(html), want, what);
  assert.deepEqual(assetUrls('<script src="/a.js?b=x y&t=1&csrf-a=2&c=1234567890&d=\'"></script><script src="/b.js?t=1"></script><script src="/c.js?a=x y">', HOME), ["/a.js?b=x+y&d=%27", "/b.js", "/c.js?a=x%20y"]);
  assert.equal(pageFingerprint({ html: "<p>a</p><!-- 1 -->", finalUrl: HOME }).hash, pageFingerprint({ html: "<p>a</p><!-- 2 -->", finalUrl: HOME }).hash);
});

test("the title, the tags and the links are read as they always were", async () => {
  const titles = ["<title>Ann</title>", "<title>Ann <b>Lee</b></title><title>Two</title>", "<TITLE\nlang=en>Ann</Title>", "<title>Ann", "<title", "<title <title>Ann</title>", "<titles>Ann</title>", "<title></title><title>Ann</title>", ""];
  for (const html of titles) {
    assert.equal(plainTitle(html), html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1] ?? null, html);
    const at = firstElement(html, "title");
    assert.equal(at && html.slice(at.start, at.end), html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? null, html);
  }
  for (const html of ['<meta a><META b="c>d"><metadata><meta/e><meta', "<meta <meta >x>"]) assert.deepEqual(openTags(html, /<meta\b/gi), html.match(/<meta\b[^>]*>/gi), html);
  assert.equal(metaDescription(`<meta name="author" content="Ann"><meta content='I build "things"' name=description><meta name=description content=two>`), 'I build "things"');
  assert.equal(saysNotFound("<title>Ann</title><h1 class=x>Page <b>not found</b></h1>"), true);
  assert.equal(saysNotFound("<title>Ann<h1>Not found"), false);

  const page = `<head><title>Ann &amp; co</title><meta name="description" data-x=1 content="I build things"><meta property='og:title' content='Ann'><meta property="og:title" content="Two"><link rel="stylesheet" href="/a.css"><link href="/f.svg" rel="shortcut icon"></head><a href="/files/my-cv.pdf">CV</a>`;
  const card = await share(page);
  assert.deepEqual([card.tags.title, card.tags.description, card.tags["og:title"], card.tags.icon, card.tags.canonical], ["Ann & co", "I build things", "Ann", "/f.svg", null]);
  const seen = await inspect(page);
  assert.deepEqual([seen.title, seen.description, seen.ogTitle, seen.favicon, seen.hasResume], ["Ann &amp; co", "I build things", "Ann", true, true]);
  // [HTML, an icon, a resume]
  for (const [html, icon, resume] of [
    ['<link rel="x>icon">', true, false],
    ['<link><a rel="icon" href="/cvs">', false, false],
    ['<link rel="a" rel="icon', false, false],
    ['<a href="href="resume">', false, true],
    ['<a href="/resume', false, false],
  ]) {
    const got = await inspect(html);
    assert.deepEqual([got.favicon, got.hasResume], [icon, resume], html);
  }
});

test("a link knows the elements around it, the outermost first", () => {
  const links = extractLinks("<main><ul><li><a href=/a>A</a></li><li><a href=/b>B</a></li></ul></main><a href=/c>C</a>", HOME);
  assert.deepEqual(links.map((l) => l.anc), [[1, 2, 3], [1, 2, 5], []]);
  // A header is a card's own in an article or a section, and the page's outside one.
  const framed = extractLinks("<header><a href=/a>A</a></header><section><article></article><header><a href=/b>B</a></header></section><header><a href=/c>C</a></header>", HOME);
  assert.deepEqual(framed.map((l) => l.inChrome), [true, false, true]);
});
