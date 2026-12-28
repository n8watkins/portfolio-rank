// How the discovery checks (pipeline/discovery/check.mjs) and the link count (pipeline/health.mjs linksOf) find their
// way through a page's HTML: each part of a page is read once (pipeline/page-parts.mjs), and what they read is what
// the patterns give on the whole page. Every page here is made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cpuTimer } from "./helpers/cpu-time.mjs";
import { elements, tagMatch, tagMatches, withoutComments, withoutElements } from "../pipeline/page-parts.mjs";
import { englishVersion, judgePage, needsBrowser, parsePage, robotsBlocksRoot } from "../pipeline/discovery/check.mjs";
import { linksOf } from "../pipeline/health.mjs";

const HOME = "https://annlee.dev/";

/** Numbers from 0 to 1 that are the same in every run. */
function numbers(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("the parts of a page: each is found where its pattern finds it, on pages put together at random", () => {
  const next = numbers(1);
  const pick = (list) => list[Math.floor(next() * list.length)];
  const some = (n, make) => Array.from({ length: Math.floor(next() * n) }, make);
  const NAMES = ["a", "A", "abbr", "h1", "H1", "h2", "h3", "head", "header", "html", "HTML", "script", "SCRIPT", "style", "svg", "template", "noscript", "title", "meta", "link", "links", "option", "li", "p"];
  const ATTRS = ['lang="en"', "lang=de", "lang=lang=en", 'xml:lang="es"', 'hreflang="en"', "hreflang=en-GB", "hreflang=de", 'href="/en"', 'href="#"', 'href="#top"', 'href=""', "href='/a>b'", 'href = "/work"', 'data-href="/x"', 'href="/y', 'name="description"', "property='description'", 'content="I build things"', 'value="en"', "value='de'", '"', "'", "="];
  const TEXTS = ["English", " en ", "eng", "🇬🇧", "Ann Lee", "1 < 2 > 1", "<", ">", "<>", "İ", "\u212A", "\n", "<!--", "-->", "<!-- x -->", "<!-->", "<!doctype html>"];
  const tag = () => `<${pick(NAMES)}${some(4, () => pick([" ", " ", "\n", ""]) + pick(ATTRS)).join("")}${pick([">", ">", ">", ">", "/>", " ", ""])}`;
  const whole = (name) => `<${name}${pick(["", ` ${pick(ATTRS)}`])}>${pick(TEXTS)}</${name}>`;
  const piece = () => pick([tag, tag, () => `</${pick(NAMES)}>`, () => pick(TEXTS), () => whole(pick(NAMES)), () => whole("li")])();
  const TAGS = [
    /<html[^>]*\blang=["']?([a-z]{2,3})/gi,
    /<meta[^>]+(?:name|property)=["']description["']/gi,
    /<link\b[^>]*\bhreflang=["']?en(-[a-z]{2,4})?["'\s>/]/gi,
    /<a\b[^>]*\bhref=["']([^"'#]+)["']/gi,
    /<a\b[^>]*\bhref\s*=\s*["']([^"']+)["']/gi,
    /<option\b[^>]*\bvalue=["']en(-[a-z]{2,4})?["']/gi,
    /<li\b[^>]*>\s*(english|eng|en|🇬🇧|🇺🇸)\s*<\/li>/gi,
  ];
  const found = new Map();
  const same = (name, got, want, html) => {
    assert.deepEqual(got, want, `${name} on ${JSON.stringify(html)}`);
    if (want.length) found.set(name, (found.get(name) ?? 0) + 1);
  };
  const where = (matches) => [...matches].map((m) => [m.index, ...m]);
  for (let i = 0; i < 8000; i++) {
    const html = some(14, piece).join("");
    assert.equal(withoutComments(html), html.replace(/<!--[\s\S]*?-->/g, " "), html);
    assert.equal(withoutElements(html, ["script", "style", "noscript", "svg", "template", "head"]), html.replace(/<(script|style|noscript|svg|template|head)[^>]*>[\s\S]*?<\/\1>/gi, " "), html);
    same("headings", [...elements(html, ["h1", "h2", "h3"])].map((e) => [e.start, e.end, e.inner]), [...html.matchAll(/<h([1-3])[^>]*>([\s\S]*?)<\/h\1>/gi)].map((m) => [m.index, m.index + m[0].length, m[2]]), html);
    for (const re of TAGS) {
      same(re.source, where(tagMatches(html, re)), where(html.matchAll(re)), html);
      assert.equal(tagMatch(html, re)?.index, html.matchAll(re).next().value?.index);
    }
  }
  // Each of them was on some of the pages.
  for (const name of ["headings", ...TAGS.map((re) => re.source)]) assert.ok(found.get(name) >= 20, `${name}: ${found.get(name)}`);
});

test("the checks read of a page what they always read", () => {
  // [what the page has, its HTML, what is read of it]
  const read = {
    "a whole page": [
      `<!DOCTYPE html><HTML class="no-js" lang="en-GB"><head><meta charset="utf-8"><title>Ann Lee &amp; co |\n Engineer</title><meta content="I build things" name="description"><meta property="og:title" content="Ann"><style>h1{}</style></head>
       <body><!-- <h1>Old</h1> --><header><h1 class="x">Ann <em>Lee</em></h1></header><h2>Work</h2><script>"<h2>no</h2>"</script><h3>Work</h3><h2></h2><H3 id=a>More&nbsp;work</H3><svg><title>icon</title></svg><p>Hello</p></body></HTML>`,
      { lang: "en", title: "Ann Lee & co | Engineer", description: "I build things", ogTitle: "Ann", h1: "Ann Lee", headings: ["Ann Lee", "Work", "More work"], text: "Ann Lee Work Work More work Hello" },
    ],
    "nothing": ["", { lang: null, title: "", description: "", ogTitle: "", h1: "", headings: [], text: "" }],
    "two languages in one tag: the last": ['<html lang="en" xml:lang="fr">', { lang: "fr" }],
    "a language in the second tag": ['<html><html data-x lang=pt>', { lang: "pt" }],
    "a language with no name, then one": ['<html lang=""><html lang="es">', { lang: "es" }],
    "tags in the title": ["<title>Ann <b>Lee</b></title><title>Two</title>", { title: "Ann Lee" }],
    "a title that has no end": ["<title>Ann Lee<h1>Ann</h1>", { title: "", h1: "Ann" }],
    "two descriptions: the first": ['<meta name="description" content="One"><meta name="description" content="Two">', { description: "One" }],
    "a description only for sharing": ["<meta property='og:description' content='Shared'>", { description: "Shared" }],
    "a description with a tag in it": ['<meta name="description" content="I <b>build</b> things">', { description: "" }],
    "a description in a tag that does not end": ['<meta name="description" content="One"', { description: "" }],
    "a description without a space": ['<metaname="description" content="One">', { description: "" }],
    "headings in one another": ["<h1>One <h2>two</h1> three</h2> <h2>four</h2>", { h1: "One two", headings: ["One two", "four"] }],
    "a header": ["<header>Menu</header><p>Text</p><head>x</head><p>End</p>", { text: "End" }],
    "a comment that has no end": ["<p>Text</p><!-- <p>more</p>", { text: "Text more" }],
    "less than and more than": ["<p>1 < 2 and 3 > 2, a<>b</p>", { text: "1 2, a<>b" }],
  };
  for (const [what, [html, want]] of Object.entries(read)) {
    const got = parsePage(html, HOME);
    for (const [k, v] of Object.entries(want)) assert.deepEqual(got[k], v, `${what}: ${k}`);
  }
  const versions = [
    ['<link rel="alternate" href="/en" hreflang=en>', "hreflang"],
    ['<link hreflang="de"><link hreflang="en-GB">', "hreflang"],
    ['<link hreflang="english">', null],
    ['<a class="x" href="#menu">Menu</a><a href="/en/about">About</a>', "link"],
    ['<a href="/en/" href="/de/">', null],
    ["<ul><li>DE</li><li class=on> EN </li></ul>", "switch"],
    ["<a <li>en</li>", "switch"],
    ["<li>en</a>", null],
    ["<select><option value='de'>DE<option value='en-US'>US</select>", "switch"],
  ];
  for (const [html, want] of versions) assert.equal(englishVersion(html, HOME), want, html);
  const links = '<a href="/work">1</a><a class=b href = "/talks/">2</a><a href="#top">3</a><a href="mailto:ann@annlee.dev">4</a><a href="https://github.com/annlee"><img src="x"></a><link href="/style.css"><a href="">5</a><a data-href="/about">6</a><abbr href="/terms">7</abbr>';
  assert.deepEqual(linksOf(links, HOME), { outboundLinks: 1, siteLinks: 3, contactLinks: 1 });
  const p = parsePage(`${links}<a href='https://github.com/annlee/app'>App</a><a href="//app.vercel.app/">Live</a><a href="https://www.linkedin.com/in/annlee">In</a>`, HOME);
  assert.deepEqual([p.repoLinks, p.liveLinks, p.socials], [1, 1, ["github", "linkedin"]]);
  // Only links to other sites count as something live.
  assert.equal(parsePage('<a href="/cv">CV</a><a href="https://bensmith.github.io/game">Game</a>', "https://annlee.github.io/").liveLinks, 1);
});

test("each part of a page is read once: a long page is read in a moment, whatever it is made of", () => {
  const NAMES = ["script", "style", "noscript", "svg", "template", "head", "h1", "h2", "h3", "title", "html", "meta", "link", "a", "button", "option", "li", "span"];
  const parts = [...NAMES.flatMap((name) => [`<${name}>`, `<${name} `]), "<", "<!--", "a <b && c ", '<meta name="description" ', '<link hreflang="de" ', '<a href="#" ', '<a href="/x" ', "<span>en "];
  for (const part of parts) {
    const html = part.repeat(Math.ceil(400000 / part.length));
    const used = cpuTimer();
    needsBrowser(judgePage({ status: 200, type: "text/html", html, url: HOME, finalUrl: HOME }), html);
    linksOf(html, HOME);
    const ms = used();
    // 10 to 100 ms each.
    assert.ok(ms < 1000, `${JSON.stringify(part)}: ${Math.round(ms)} ms of processor time`);
  }
});

test("each line of a robots.txt is read once, and says what it said", () => {
  const says = [
    ["User-agent: *\nDisallow: /", true],
    ["user-agent : *\r\nDISALLOW :/ # all", true],
    ["User-agent:*\nDisallow:\n", false],
    ["User-agent: *\nDisallow: /\nAllow: /", false],
    ["User-agent: *\nDisallow: /\u2028x", false],
    ["User-agent: PortfolioRankBot\nDisallow: /private", false],
    ["User-agent: *\nDisallow: /private\nUser-agent:\nDisallow: /", false],
  ];
  for (const [text, blocked] of says) assert.equal(robotsBlocksRoot(text), blocked, JSON.stringify(text));
  const used = cpuTimer();
  robotsBlocksRoot(`user-agent:${" ".repeat(100000)}*\r*`);
  assert.ok(used() < 1000);
});
