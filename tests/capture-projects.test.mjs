// pipeline/capture-projects.mjs in a real (headless) browser against a local
// server: the site's own projects page is only ever a plain GET of a
// same-site <a href>. Loaded first; pressed on the home page only when the
// load answers an error status (an app that answers 404 to a direct load),
// and never under a service worker. While it runs, nothing but GET requests
// reach the server (no form or fetch POST, no beacon, no event stream, no web
// socket), a popup is closed at once, another host or a page that never
// finishes adds nothing, and the limit bounds the work.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { chromium } from "playwright";
import { PROJECTS_PAGE_MS, readProjectsPage, settleAndRead, swapped, watchRequests } from "../pipeline/capture-projects.mjs";

const page = (body) => `<!doctype html><title>t</title><body>${body}</body>`;
// Everything a script on a page might do that is not a plain read.
const SIDE_EFFECTS = `
  fetch('/api/like', { method: 'POST', body: 'x' }).catch(() => {});
  navigator.sendBeacon('/beacon', 'x');
  setTimeout(() => window.open('/popup-target'), 50);
  try { new EventSource('/events'); } catch {}
  try { new WebSocket('ws://' + location.host + '/socket'); } catch {}`;
// An app whose projects show only through its router: loading /projects directly answers 404.
const SPA = page(`<nav><a href="/app-projects" id="p">PROJECTS</a></nav><main id="m"><p>WELCOME</p><p>Short intro line.</p></main>
  <script>document.getElementById("p").addEventListener("click", (e) => { e.preventDefault(); ${SIDE_EFFECTS}
    document.getElementById("m").innerHTML = Array.from({ length: 12 }, (_, i) => '<p>Project number ' + i + '</p><a href="https://demo' + i + '.example/">live</a>').join(""); });</script>`);
const PAGES = {
  "/": page(`<nav><a href="/projects">Projects</a></nav><h1>Ana</h1>`),
  // The projects page itself tries every side effect as it loads.
  "/projects": page(`<h1>All projects</h1><section id="projects"><a href="https://one.example/">One</a></section><script>${SIDE_EFFECTS}</script>`),
  "/spa": SPA,
  "/sw-home": page(`<nav><a href="/sw-projects">Projects</a></nav><p>home</p><script>navigator.serviceWorker.register('/sw.js')</script>`),
  "/sw.js": "self.addEventListener('install', () => self.skipWaiting()); self.addEventListener('activate', (e) => e.waitUntil(clients.claim())); self.addEventListener('fetch', (e) => e.respondWith(fetch(e.request)));",
  "/elsewhere": page(`<h1>Elsewhere</h1>`),
  // Its list comes from an API that answers after LATE_MS (a cold serverless function, alestor123.is-a.dev's repositories).
  "/late-list": page(`<main><h1>Projects</h1><div id="list">Loading…</div></main>
    <script>fetch('/api/late').then((r) => r.json()).then((names) => { list.innerHTML = names.map((n) => '<a href="https://github.com/ana/' + n + '">' + n + '</a>').join(" "); });</script>`),
  // Already settled when it loads.
  "/settled": page(`<main><h1>Projects</h1>${Array.from({ length: 6 }, (_, i) => `<a href="https://demo${i}.example/">Demo ${i}</a>`).join(" ")}</main>`),
  // Adds a link every 300 ms, for ever.
  "/never-settles": page(`<main id="m"></main><script>let i = 0; setInterval(() => { m.insertAdjacentHTML("beforeend", '<a href="https://d' + i++ + '.example/">d</a>'); }, 300);</script>`),
  // An app routed by the hash: "#/projects" shows its projects (chiragsamal.github.io).
  "/hash/": page(`<nav><a href="#/home">Home</a> <a href="#/projects">Projects</a></nav><main id="m"></main>
    <script>const show = () => { m.innerHTML = location.hash === "#/projects" ? '<h2>Projects</h2><a href="https://zomato.example/">Zomato</a> <a href="https://traffic.example/">Traffic</a>' : "<p>Welcome</p>"; };
    addEventListener("hashchange", show); show();</script>`),
};
const LATE_MS = 8500;

let server;
let browser;
let base;
const hits = [];
before(async () => {
  server = http.createServer((req, res) => {
    hits.push(`${req.method} ${req.url}`);
    const html = { "content-type": req.url.endsWith(".js") ? "text/javascript" : "text/html" };
    if (req.url === "/slow") return; // never answers
    if (req.url === "/api/late") return setTimeout(() => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(["cascade-heal", "son-of-anton", "manga-cli"])), LATE_MS);
    if (req.url === "/away") return res.writeHead(302, { location: `http://localhost:${server.address().port}/elsewhere` }).end();
    if (req.url === "/broken") return res.writeHead(500, html).end(page("<h1>Server error</h1>"));
    // The app's and the service-worker site's projects pages answer 404 to a direct load (pages served only by their router).
    if (req.url === "/app-projects" || req.url === "/sw-projects") return res.writeHead(404, html).end(page("<h1>404</h1>"));
    if (PAGES[req.url]) return res.writeHead(200, html).end(PAGES[req.url]);
    res.writeHead(404, html).end(page("<h1>404</h1>"));
  });
  server.on("upgrade", (req, socket) => {
    hits.push(`UPGRADE ${req.url}`);
    socket.destroy();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  server?.close();
});

const open = async (path) => {
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  await p.goto(`${base}${path}`);
  return p;
};
/** The requests that are not a plain GET of a page, from `from` on. */
const effects = (from) => hits.slice(from).filter((h) => !h.startsWith("GET ") || /\/(events|socket|beacon|popup-target)/.test(h));

test("a projects page is loaded with a plain GET; its scripts' POST, beacon, popup, event stream and socket never reach the server", async () => {
  const p = await open("/");
  const from = hits.length;
  const got = await readProjectsPage(p, `${base}/projects`);
  await p.waitForTimeout(500);
  assert.equal(got?.via, "load");
  assert.equal(got.finalUrl, `${base}/projects`);
  assert.match(got.html, /one\.example/);
  assert.deepEqual(effects(from), [], JSON.stringify(hits.slice(from)));
  assert.equal(p.context().pages().length, 1, "the tab and the popup are closed");
  await p.context().close();
});

test("an app that answers 404 to a direct load: only its same-site link is pressed, and the press causes no request but GETs", async () => {
  const p = await open("/spa");
  const from = hits.length;
  const got = await readProjectsPage(p, `${base}/app-projects`);
  // Longer than the 3 s after which a refused event stream tries again, so a page left open would be seen.
  await new Promise((r) => setTimeout(r, 4000));
  assert.equal(got?.via, "press");
  assert.match(got.html, /demo11\.example/);
  assert.deepEqual(effects(from), [], JSON.stringify(hits.slice(from)));
  assert.equal(p.context().pages().length, 1, "the popup was closed at once");
  await p.context().close();
});

test("a page controlled by a service worker is never pressed: the load alone decides", async () => {
  const p = await open("/sw-home");
  await p.waitForFunction(() => navigator.serviceWorker?.controller, null, { timeout: 5000 }).catch(() => {});
  await p.reload();
  await p.waitForFunction(() => navigator.serviceWorker?.controller, null, { timeout: 5000 });
  const before = await p.evaluate(() => document.body.innerText);
  const got = await readProjectsPage(p, `${base}/sw-projects`);
  assert.equal(got, null, "the load answered 404 and no press was made");
  assert.equal(p.url(), `${base}/sw-home`);
  assert.equal(await p.evaluate(() => document.body.innerText), before);
  await p.context().close();
});

test("another host, an error status and a page that never finishes add nothing, held to the limit", async () => {
  const p = await open("/");
  assert.equal(await readProjectsPage(p, `${base}/away`), null, "redirected to another host name");
  assert.equal(await readProjectsPage(p, `${base}/broken`), null, "an error status, and no link to press");
  assert.equal(await readProjectsPage(p, "https://other.example/projects"), null, "another host");
  const t0 = Date.now();
  assert.equal(await readProjectsPage(p, `${base}/slow`, { limitMs: 2000 }), null, "too slow");
  // Without the step's limit the load gives up after 15 s, so this has room for a busy machine and still tells them apart.
  assert.ok(Date.now() - t0 < 14000, `held to its limit (${Date.now() - t0} ms)`);
  assert.equal(p.context().pages().length, 1, "the tab that never finished is closed");
  await p.context().close();
});

test("a list drawn from data that arrives late is read once it is there, past the old fixed waits", async () => {
  // The old reading (at most 5 s for the network, then 2.5 s of waits and scrolling) read this page with no links.
  const p = await open("/");
  const t0 = Date.now();
  const got = await readProjectsPage(p, `${base}/late-list`);
  const ms = Date.now() - t0;
  assert.equal(got?.via, "load");
  for (const n of ["cascade-heal", "son-of-anton", "manga-cli"]) assert.match(got.html, new RegExp(`github\\.com/ana/${n}`));
  assert.ok(ms >= LATE_MS && ms < PROJECTS_PAGE_MS, `read after the data arrived, inside the limit (${ms} ms)`);
  await p.context().close();
});

test("a page that has already settled is read as soon as before: the settling adds next to nothing", async () => {
  const p = await open("/");
  const got = await readProjectsPage(p, `${base}/settled`);
  assert.match(got?.html ?? "", /demo5\.example/);
  // What the settling did, counted rather than timed (a wall-clock comparison failed on a busy machine): on a page
  // that had settled before the usual waits ended (1 s, then six scrolls of 250 ms), its links never changed and it
  // ran at most one poll after those waits, so it read the page as soon as the old waits would have.
  const settle = async (path) => {
    const tab = await p.context().newPage();
    const net = watchRequests(tab);
    await tab.goto(`${base}${path}`);
    const report = {};
    const seen = await settleAndRead(tab, net, { report, until: Date.now() + 12000 });
    net.stop();
    await tab.close();
    return { report, seen };
  };
  const settled = await settle("/settled");
  assert.match(settled.seen.html, /demo5\.example/);
  assert.equal(settled.report.changes, 0, JSON.stringify(settled.report));
  assert.ok(settled.report.polls <= 1, `polls after the usual waits: ${JSON.stringify(settled.report)}`);
  // The other way round, the same counters see a page that had not settled: its list arrived late, so its link
  // count changed and the settling polled past the usual waits until the list held still.
  const late = await settle("/late-list");
  assert.match(late.seen.html, /github\.com\/ana\/cascade-heal/);
  assert.ok(late.report.changes >= 1 && late.report.polls > 1, JSON.stringify(late.report));
  await p.context().close();
});

test("a page that never settles is read as it stands at the limit, not dropped", async (t) => {
  // In a browser: read, with what it had by then.
  const p = await open("/never-settles");
  const net = watchRequests(p);
  const seen = await settleAndRead(p, net, { until: Date.now() + 3000 });
  net.stop();
  assert.match(seen.html, /d\d+\.example/);
  await p.context().close();

  // Held inside the step's limit: a stand-in page on a clock that only its own waits move, so a slow machine
  // cannot use up the limit. Its link count changes at every look.
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 0 });
  let links = 0;
  const context = { route: async () => {}, unroute: async () => {}, on() {}, off() {}, newPage: async () => tab };
  const tab = {
    url: () => "https://ana.example/projects",
    context: () => context,
    goto: async () => ({ status: () => 200 }),
    on() {},
    off() {},
    close: async () => {},
    mouse: { wheel: async () => {} },
    waitForLoadState: async () => {},
    waitForTimeout: async (ms) => t.mock.timers.tick(ms),
    evaluate: async (fn) => (fn.name === "mainLinks" ? ++links : { html: `<p>${links} links</p>`, text: "" }),
  };
  const got = await readProjectsPage({ ...tab, url: () => "https://ana.example/" }, "https://ana.example/projects", { limitMs: 7000 });
  assert.ok(got, "read, not dropped at the limit");
  assert.ok(links > 10, `it kept looking (${links} times)`);
  assert.ok(Date.now() >= 4000 && Date.now() < 7000, `held inside the limit (${Date.now()} ms)`);
});

test("a hash route is read from a load of the home page's own address: the app's router shows it, nothing is pressed", async () => {
  const p = await open("/hash/");
  const from = hits.length;
  const got = await readProjectsPage(p, `${base}/hash/#/projects`);
  assert.equal(got?.via, "load");
  assert.equal(got.finalUrl, `${base}/hash/#/projects`);
  assert.match(got.html, /zomato\.example/);
  // One plain GET of the home page's address (the route is never sent), and the home page was left as it was.
  assert.deepEqual(hits.slice(from), ["GET /hash/"]);
  assert.equal(p.url(), `${base}/hash/`);
  await p.context().close();
});

test("a page whose text was replaced, not merely animated", () => {
  assert.equal(swapped("Home\nAbout me here\nContact me", "Home\nAbout me here\nContact me!"), false);
  assert.equal(swapped("ABOUT\nPROJECTS\nWelcome here", `ABOUT\nPROJECTS\n${Array.from({ length: 12 }, (_, i) => `Project ${i} line`).join("\n")}`), true);
  assert.equal(swapped("One line\nTwo line\nThree line", "Other page\nNew text\nMore text"), true);
  assert.equal(swapped("x", ""), false);
});
