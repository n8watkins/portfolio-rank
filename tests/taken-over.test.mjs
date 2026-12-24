// An address that now belongs to somebody else (pipeline/gate.mjs takenOver):
// the person let the domain go, and it shows a gambling, adult or pill-shop
// page (www.adpandey.com, 2026-12-24). The health check fails it as it fails a
// parked address, on the plain request and on the browser's page alike. The
// larger half of these tests is what must never be called taken over: a wrong
// answer hides a real person's portfolio.
//
// Every page here is written for the test, with made-up names and addresses.
// No network: every request goes to a fake fetch. The steps after a
// failed check are in tests/not-working.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { httpGate, parkedPage, takenOver } from "../pipeline/gate.mjs";
import { checkSite } from "../pipeline/health.mjs";
import { CONFIRM_AFTER_MS, confirmAfterMs, reasonClass } from "../pipeline/not-working.mjs";
import { plainReason } from "../lib/capture-problems.mjs";

const TAKEN = "taken over: the address now shows a gambling page";
const doc = (title, description, body) =>
  `<!doctype html><html><head><title>${title}</title><meta name="description" content="${description}"></head><body>${body}</body></html>`;
const WORDS = "<p>Welcome to this page, open every day of the week.</p>";
const SPAM_TITLE = "EXAMPLEWIN99 | Situs Resmi SLOT88 &amp; Toto Online";
const SPAM = doc(SPAM_TITLE, "Daftar dan masuk setiap hari.", `<h1>EXAMPLEWIN99</h1><p>Selamat datang di halaman resmi kami, buka setiap hari.</p>`);
const PORTFOLIO = doc(
  "Jane Doe",
  "",
  `<h1>Jane Doe</h1><h2>Software engineer</h2><p>${"I build payment systems that stay up at three in the morning. ".repeat(4)}</p><h2>Projects</h2><p>Contact me</p>`
);
const APP_SHELL = '<!doctype html><html><head><title>EXAMPLEWIN99 | SLOT88 &amp; Toto Online</title><script src="/a.js"></script></head><body><div id="root"></div></body></html>';

const judge = (html, name = "Jane Doe", finalUrl = "https://jane.example/") => parkedPage({ finalUrl, html, name });
/** A fetch that answers from `pages` (address -> HTML, or a status), and nothing else. */
const answers = (pages) => async (url) => {
  const p = pages[url];
  if (p === undefined) throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
  const status = typeof p === "number" ? p : 200;
  return { status, ok: status === 200, url, text: async () => (typeof p === "number" ? "" : p) };
};
const shown = (html, title, text) => async (url) => ({ status: 200, finalUrl: url, html, title, text, media: false });
const noBrowser = async () => assert.fail("the plain answer decides; the browser is not asked");

// ---------------------------------------------------------------------------
// Taken over

test("a page that presents itself as gambling, adult or pill-shop spam and does not name the person is taken over, and says what it shows", () => {
  const pages = [
    [SPAM, "a gambling page"],
    [doc("NOHU: Nhà cái nổ hũ, tài xỉu", "", WORDS), "a gambling page"],
    [doc("Canlı bahis siteleri", "Deneme bonusu veren casino siteleri", WORDS), "a gambling page"],
    [doc("Exampletown Online Casino", "Real money games with free spins", WORDS), "a gambling page"],
    // Terms count wherever the page says what it is: its title, its description, its headings.
    [doc("Exampletown online casino", "", `<h1>Real money slots</h1><h2 class="x">Free <b>spins</b></h2>${WORDS}`), "a gambling page"],
    // Letters written to slip past a filter are the letters they look like.
    [doc("\u{1D5E6}\u{1D5DF}\u{1D5E2}\u{1D5E7}88 / Togel", "Link-alternatif", WORDS), "a gambling page"],
    [doc("Escort services in Exampletown", "Call girls and independent escorts", WORDS), "an adult page"],
    [doc("Exampletown Online Pharmacy", "Viagra without a prescription", WORDS), "a pill-shop page"],
  ];
  for (const [html, what] of pages) assert.equal(judge(html), `taken over: the address now shows ${what}`, html);
});

test("the address names nobody, written out or used as the page's own name; a part of the name does", () => {
  const says = (words) => doc(SPAM_TITLE, "", `<h1>${words}</h1>${WORDS}`);
  assert.equal(judge(says("annpandey.example"), "Ann Pandey", "https://www.annpandey.example/"), TAKEN);
  assert.equal(judge(says("Annpandey"), "Ann Pandey", "https://www.annpandey.example/"), TAKEN);
  assert.equal(judge(says("ann-pandey.example"), "Ann Pandey", "https://ann-pandey.example/"), TAKEN);
  // Her own name there is her name, also where the address is that very word.
  assert.equal(judge(says("Ann Pandey"), "Ann Pandey", "https://www.annpandey.example/"), null);
  assert.equal(judge(says("Pandey"), "Ann Pandey", "https://pandey.example/"), null);
});

test("the page's own address says nothing about what the page is, however it is written", () => {
  const spam = (head, name = "EXAMPLEWIN99") => `<!doctype html><html><head><title>${SPAM_TITLE}</title>${head}</head><body><h1>${name}</h1>${WORDS}</body></html>`;
  for (const url of [
    "https://janedoe.cv/",
    "https://janedoe-cv.example/",
    "https://www.janedoe-portfolio.example/",
    "https://portfolio.janedoe.example/",
    "https://projects-48210516724.us-central1.example/",
    "https://jane.example/portfolio/",
    "https://jane.example/3D-portfolio/index.html",
  ]) {
    const { host, pathname } = new URL(url);
    const links = [`<link rel="canonical" href="${url}">`, `<link rel="alternate" href="${url.toUpperCase()}">`, `<a href="${pathname}">Home</a>`, `<a href="//${host}${pathname}?ref=1#top">Menu</a>`, `<a href="https://share.example/?u=${encodeURIComponent(url)}">Share</a>`];
    for (const link of links) assert.equal(judge(spam(link), "Jane Doe", url), TAKEN, `${url}: ${link}`);
    assert.equal(judge(spam(`<meta name="description" content="Selamat datang di ${host}">`, host), "Jo Li", url), TAKEN, `${url} in its words`);
  }
  // Its hyphenated name, where the page is called after its address.
  assert.equal(judge(spam("", "janedoe-portfolio"), "Jo Li", "https://janedoe-portfolio.example/"), TAKEN);
});

test("a real portfolio at such an address still shows that it is one", () => {
  const says = ["jdoe | online casino and sportsbook front ends", "Real money games, free spins and betting sites, built with care."];
  for (const [url, body] of [
    ["https://jdoe.cv/", `<h1>jdoe</h1>${WORDS}<a href="https://jdoe.cv/resume.pdf">Download</a>`],
    ["https://jdoe-portfolio.example/", `<h1>jdoe</h1><p>This is my portfolio, made in my evenings.</p>`],
    ["https://portfolio.jdoe.example/", `<h1>jdoe</h1>${WORDS}<a href="https://portfolio.jdoe.example/#projects">See more</a>`],
    ["https://jdoe.example/p", `<h1>jdoe</h1>${WORDS}<a href="/projects">See more</a>`],
    ["https://jdoe.example/portfolio", `<h1>jdoe</h1>${WORDS}<a href="/portfolio/projects/1">See more</a>`],
  ]) {
    assert.equal(judge(doc(...says, body), "Jane Doe", url), null, url);
  }
});

test("the health check fails it on the plain request, without asking the browser", async () => {
  const url = "https://jane.example/";
  const gate = await httpGate(url, { fetchImpl: answers({ [url]: SPAM }), name: "Jane Doe" });
  assert.deepEqual([gate.status, gate.reason, gate.finalUrl], ["parked", TAKEN, url]);
  assert.deepEqual(await checkSite({ url, name: "Jane Doe" }, { fetchImpl: answers({ [url]: SPAM }), render: noBrowser }), { ok: false, reason: TAKEN, finalUrl: url });
  // Behind a redirect made in the page, on the same domain.
  const pages = { [url]: '<script>window.location.href="/id"</script>', "https://jane.example/id": SPAM };
  const behind = await checkSite({ url, name: "Jane Doe" }, { fetchImpl: answers(pages), render: noBrowser });
  assert.deepEqual(behind, { ok: false, reason: TAKEN, finalUrl: "https://jane.example/id" });
  // A server's stale default page is not excused by a www address that is somebody else's.
  const stale = { [url]: "<title>Welcome to nginx!</title><p>If you see this page, the nginx web server is successfully installed and working.</p>", "https://www.jane.example/": SPAM };
  assert.equal((await httpGate(url, { fetchImpl: answers(stale), name: "Jane Doe" })).reason, "not the site: nginx's default page");
});

test("the health check fails it on the browser's page, when the plain request showed no words, was refused, or said something else", async () => {
  const url = "https://jane.example/";
  const spam = shown(SPAM, "EXAMPLEWIN99 | Situs Resmi SLOT88 & Toto Online", "EXAMPLEWIN99\nSelamat datang di halaman resmi kami, buka setiap hari.");
  for (const plain of [APP_SHELL, 403, doc("Welcome", "", WORDS)]) {
    const r = await checkSite({ url, name: "Jane Doe" }, { fetchImpl: answers({ [url]: plain }), render: spam });
    assert.deepEqual([r.ok, r.reason, r.finalUrl], [false, TAKEN, url], String(plain));
  }
});

test("a banner with two buttons is all such a page may be: few words in the browser are enough, none are not", async () => {
  const url = "https://jane.example/";
  const html = doc(SPAM_TITLE, "Daftar slot88, toto online dan judi bola", `<img src="/banner.webp"><a href="https://masuk.example/">LOGIN</a> <a href="https://masuk.example/">DAFTAR</a>`);
  const page = { status: 200, finalUrl: url, html, title: SPAM_TITLE.replace("&amp;", "&"), media: true };
  // The served HTML has the same few words, as a single-page app's first HTML may: only the browser's page says that there are no more.
  assert.equal(judge(html), null);
  const seen = (text) => checkSite({ url, name: "Jane Doe" }, { fetchImpl: answers({ [url]: html }), render: async () => ({ ...page, text }) });
  const r = await seen("LOGIN DAFTAR");
  assert.deepEqual([r.ok, r.reason], [false, TAKEN]);
  // Nothing drawn but pictures: nothing to read, so in doubt.
  assert.equal((await seen("")).ok, true);
  // The capture asks the same question of the page it is about to photograph.
  assert.equal(parkedPage({ finalUrl: url, html, text: "LOGIN DAFTAR", title: page.title, name: "Jane Doe" }), TAKEN);
});

test("a page that shows no words yet is left to the browser, whatever its title says", async () => {
  const url = "https://jane.example/";
  assert.equal(judge(APP_SHELL), null);
  const r = await checkSite({ url, name: "Jane Doe" }, { fetchImpl: answers({ [url]: APP_SHELL }), render: shown(PORTFOLIO, "Jane Doe", "Jane Doe\nSoftware engineer\nProjects") });
  assert.equal(r.ok, true, r.reason);
});

test("the reason is counted with the parked ones, confirmed the next day, and reads as a sentence to people", () => {
  assert.equal(reasonClass(TAKEN), reasonClass("parking page: Sedo parking lander"));
  assert.equal(confirmAfterMs(TAKEN), CONFIRM_AFTER_MS);
  assert.equal(plainReason(`parked: ${TAKEN}`).text, "Taken over: the address now shows a gambling page.");
});

// ---------------------------------------------------------------------------
// Never taken over

test("a page that names the person is the person's: any part of four letters, accents aside; a short name as a word of its own", () => {
  const cases = [
    ["Ann Pandey", "Halaman milik Pandey", true],
    ["Ann Pandey", "pandeydesigns", true],
    ["Jos\u00e9 N\u00fa\u00f1ez", "Jose N.", true],
    ["Jose Nunez", "Jos\u00e9 N\u00fa\u00f1ez", true],
    ["\u718a\u9633", "\u718a\u9633\u7684\u4e3b\u9875", true],
    ["\u718a\u9633", "\u4e3b\u9875", false],
    ["Liz Lam", "Liz was here", true],
    ["Liz Lam", "a lamp and a lizard", false],
    ["Ann Pandey", "Annual panda", false],
  ];
  for (const [name, words, named] of cases) {
    // In its text, its headings and its description alike.
    for (const html of [doc(SPAM_TITLE, "", `${WORDS}<p>${words}</p>`), doc(SPAM_TITLE, "", `<h2>${words}</h2>${WORDS}`), doc(SPAM_TITLE, words, WORDS)]) {
      assert.equal(judge(html, name), named ? null : TAKEN, `${name}: ${words}`);
    }
    assert.equal(judge(doc(`${words} | ${SPAM_TITLE}`, "", WORDS), name), named ? null : TAKEN, `${name}, title: ${words}`);
  }
});

test("a title or a heading in another alphabet may be the person's name in it; a menu of languages is not", () => {
  const ivan = "\u0418\u0432\u0430\u043d \u041f\u0435\u0442\u0440\u043e\u0432"; // Ivan Petrov in Cyrillic
  for (const html of [doc(`${ivan} | Online casino`, "Sportsbook, free spins", WORDS), doc("Online casino", "Sportsbook, free spins", `<h1>${ivan}</h1>${WORDS}`)]) {
    assert.equal(judge(html, "Ivan Petrov", "https://own.example/"), null);
  }
  const menu = "<ul><li>\u4e2d\u6587</li><li>\u0e44\u0e17\u0e22</li><li>\ud55c\uad6d\uc5b4</li><li>\u0420\u0443\u0441\u0441\u043a\u0438\u0439</li></ul>";
  assert.equal(judge(SPAM.replace("</body>", `${menu}</body>`)), TAKEN);
});

test("a name is the person's however its letters are written: as character references, or without the strokes", () => {
  const says = [" | Online casino front ends", "Sportsbooks, free spins and betting sites, built with care."];
  for (const [name, own] of [
    ["J\u00fcrgen M\u00fcller", "J&uuml;rgen M&uuml;ller"],
    ["Ana N\u00fa\u00f1ez", "Ana N&#250;&#241;ez"],
    ["Ana N\u00fa\u00f1ez", "Ana N&#xFA;&#XF1;ez"],
    ["\u0141ukasz \u017b\u00f3\u0142\u0107", "&Lstrok;ukasz"],
    ["\u0141ukasz \u017b\u00f3\u0142\u0107", "Lukasz"],
    ["Lukasz Zolc", "\u0141ukasz"],
    ["S\u00f8ren \u00d8stergaard", "Soren"],
    ["Jonas Wei\u00df", "Weiss"],
    ["Sel\u0131n I\u015f\u0131k", "Selin"],
  ]) {
    const html = doc(`${own}${says[0]}`, says[1], `<h1>${own}</h1><p>I make things people play in the evening, from Berlin.</p>`);
    assert.equal(judge(html, name, "https://own.example/"), null, `${name}, written ${own}`);
    assert.equal(judge(doc(`jm${says[0]}`, says[1], `<p>${own} makes things people play in the evening.</p>`), name, "https://own.example/"), null, `${name}, in the text as ${own}`);
  }
  // A reference to anything but a letter is no letter, and a broken one stops nothing.
  assert.equal(judge(doc(SPAM_TITLE, "", `<h1>&#60;b&#62;J&#x110000;ane&#xD800; &#9733; &star;</h1>${WORDS}`)), TAKEN);
});

test("without a listed name there is no answer", () => {
  for (const name of [undefined, null, "", "  "]) assert.equal(parkedPage({ finalUrl: "https://jane.example/", html: SPAM, name }), null);
  assert.equal(takenOver({ html: SPAM }), undefined);
});

test("a developer whose work is casino, poker or betting games stays, also on a page that never names them", () => {
  const says = ["jdoe | online casino and sportsbook front ends", "Real money games, free spins and betting sites, built with care."];
  const pages = {
    "her name": doc(...says, `<h1>Jane</h1>${WORDS}`),
    "projects": doc(...says, `<h1>jdoe</h1><h2>Projects</h2><h3>Poker night</h3>${WORDS}`),
    "a portfolio by its word": doc(...says, `<h1>jdoe</h1><p>This is my portfolio, made in my evenings.</p>`),
    "a resume": doc(...says, `<h1>jdoe</h1>${WORDS}<p>Resume</p>`),
    "a GitHub profile": doc(...says, `<h1>jdoe</h1>${WORDS}<a href="https://github.com/jdoe-example">Code</a>`),
    "a role in the title": doc("jdoe | Online casino game developer", says[1], WORDS),
    "a role in the description": doc(says[0], "I'm a game developer. Real money games, free spins and betting sites.", WORDS),
    // What most of them look like: the games are named, the page is about the person's work.
    "plain words": doc("Casino, poker and betting games", "Blackjack, slots, a jackpot wheel and a bonus round", `<h1>jdoe</h1>${WORDS}`),
  };
  for (const [what, html] of Object.entries(pages)) assert.equal(judge(html), null, what);
  // With none of these, the same words are somebody else's page: each line above stands on its own.
  assert.equal(judge(doc(...says, `<h1>jdoe</h1>${WORDS}`)), TAKEN);
});

test("a page is never taken over for its language", () => {
  const pages = [
    doc("Situs resmi jdoe", "Pengembang web di Bandung. Daftar aplikasi, tautan, bonus unduhan gratis.", `<h1>Halo</h1><p>Selamat datang di situs pribadi saya, masuk dan lihat-lihat.</p>`),
    doc("jdoe'nin kişisel sitesi", "Yazılım geliştiriyorum, canlı yayın yapıyorum.", `<h1>Merhaba</h1><p>Yaptığım siteler ve yazılarım burada, hoş geldiniz.</p>`),
    doc("Nhà của jdoe", "Lập trình viên. Bài viết, tài liệu và trò chơi nhỏ.", `<h1>Xin chào</h1><p>Chào mừng bạn đến với trang cá nhân của tôi.</p>`),
    doc("jdoe, spécialiste du web", "Développeuse spécialisée, en ligne depuis dix ans.", `<h1>Bonjour</h1><p>Bienvenue sur mon site, je travaille à Lyon.</p>`),
  ];
  for (const html of pages) assert.equal(judge(html), null, html);
  // A term is a word of its own: "spécialiste" does not say "cialis".
  assert.equal(judge(doc("Viagra, levitra, spécialiste", "", WORDS)), null);
});

test("a real portfolio with spam hidden in it stays: its title is still its own, or its name is still there", () => {
  const hidden = `<div style="display:none"><h1>Situs slot88</h1><h2>Togel gacor</h2><a href="#">toto online</a><a href="#">judi bola</a></div>`;
  assert.equal(judge(PORTFOLIO.replace("</body>", `${hidden}</body>`)), null);
  // Also on a page that shows nothing the rule knows a portfolio by.
  assert.equal(judge(doc("jdoe", "Hello from Lisbon", `${WORDS}${hidden}`)), null);
  // The title and description overwritten too: the person's name is still on the page.
  assert.equal(judge(PORTFOLIO.replace("<title>Jane Doe</title>", `<title>${SPAM_TITLE}</title>`).replace("</body>", `${hidden}</body>`)), null);
});

test("two terms, terms only in the text, or none in the title are not enough", () => {
  assert.equal(judge(doc("Slot88 togel", "", WORDS)), null, "two terms");
  assert.equal(judge(doc("Slot88, slot 88, situs slot, slot online", "", WORDS)), null, "one term, four ways");
  assert.equal(judge(doc("Togel", "", `${WORDS}<p>slot88 toto online gacor judi bola</p>`)), null, "in the text");
  assert.equal(judge(doc("Welcome", "slot88 togel", `<h1>toto online</h1>${WORDS}`)), null, "none in the title");
  assert.equal(judge(doc("Togel", "Viagra", `<h1>Hentai</h1>${WORDS}`)), null, "one of each kind");
  assert.equal(judge(doc("Online casino, free spins", "I keep real money safe", WORDS)), null, "an everyday phrase is no term");
});

test("a page made to be slow to read is read in one pass", () => {
  const t0 = performance.now();
  for (const run of ["<h1", "<h1>a", "slot ", "a"]) {
    const long = run.repeat(200000 / run.length);
    judge(doc(SPAM_TITLE, "", `${WORDS}${long}`));
    judge(doc(`${SPAM_TITLE} ${long}`, "", WORDS));
  }
  assert.ok(performance.now() - t0 < 10000, `${Math.round(performance.now() - t0)} ms for 8 pages`);
});
