// The click guard (pipeline/click-guard.mjs, owner 2026-11-29): the capture's
// clicks past a gate, a dialog or a mode picker (pipeline/splash.mjs) never
// send data on the visitor's behalf. A request that would (a POST, a GET
// form's fields) is held back and recorded; loads of pages, scripts and
// images go through. The local server records every request it gets, so a
// held-back one is proven never to have arrived. Pages are served locally to
// headless Chromium; nothing leaves the machine.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createClient } from "@libsql/client";
import { chromium } from "playwright";
import { MAX_BLOCKED, clickGuard, clickGuardNote } from "../pipeline/click-guard.mjs";
import { passModal, passModePicker, passSplashGate } from "../pipeline/splash.mjs";
import { captureSite } from "../pipeline/capture.mjs";
import { ensureRosterSchema } from "../pipeline/roster.mjs";
import { ensureFreshnessSchema } from "../lib/freshness.mjs";
import { ensureCaptureProblemSchema } from "../lib/capture-problems.mjs";
import { ensureTierSchema, writeTierMeta } from "../lib/tiers-db.mjs";

const SITE = `<main style="font:18px system-ui;max-width:800px;margin:40px auto"><h1>Jane Doe</h1><h2>Backend engineer</h2>
<p>${"I build payment systems and developer tools that stay up at three in the morning. ".repeat(6)}</p>
<p><a href="mailto:jane@mail.invalid">Contact</a></p></main>`;
const DIALOG = "position:fixed;inset:0;background:#111;color:#fff;display:grid;place-items:center;z-index:9";
const pages = {
  // A newsletter dialog whose main button posts the address with fetch, then closes the dialog.
  "/newsletter": `<body>${SITE}<div id=m role=dialog aria-modal=true style="${DIALOG}"><form id=f><h2>Join my newsletter</h2>
    <input name=email value="visitor@mail.invalid"><button>Continue</button></form></div>
    <script>f.onsubmit=(e)=>{e.preventDefault();fetch("/subscribe",{method:"POST",body:new FormData(f)}).catch(()=>{});m.remove();}</script></body>`,
  // A plain HTML form posting the address: held back, the page stays where it is.
  "/post-form": `<body>${SITE}<div id=m role=dialog aria-modal=true style="${DIALOG}"><form method=post action="/subscribe"><h2>Join my newsletter</h2>
    <input name=email value="visitor@mail.invalid"><button>Continue</button></form></div></body>`,
  // A dialog whose main button submits a GET form: its fields would travel in the address.
  "/get-form": `<body>${SITE}<div id=m role=dialog aria-modal=true style="${DIALOG}"><form action="/vote"><h2>Pick your favourite</h2>
    <input name=email value="visitor@mail.invalid"><button>Continue</button></form></div></body>`,
  // A script that calls form.submit() on a GET form (no submit event).
  "/get-submit": `<body>${SITE}<div id=m role=dialog aria-modal=true style="${DIALOG}"><form id=f action="/vote"><input type=hidden name=email value="visitor@mail.invalid">
    <h2>Welcome</h2><div role=button style="cursor:pointer" onclick="f.submit()">Continue</div></form></div></body>`,
  // A dialog closed by a method=dialog form: it sends nothing, so it goes through.
  "/dialog-form": `<body>${SITE}<dialog id=d style="width:60vw;height:60vh"><form method=dialog><p>Welcome to my site</p><button>Close</button></form></dialog>
    <script>d.showModal()</script></body>`,
  // A "Skip intro" splash that navigates by GET to the site.
  "/intro": `<body style="margin:0;background:#000;color:#fff"><div style="display:grid;place-items:center;height:100vh"><a href="/home">Skip intro</a></div></body>`,
  "/home": `<body>${SITE}</body>`,
  // A mode picker whose choice loads a script that draws the site.
  "/mode": `<body style="font:20px system-ui"><h1>How would you like to see it?</h1><button onclick="load()">Light</button><button onclick="load()">Dark</button>
    <script>function load(){const s=document.createElement("script");s.src="/mode.js";document.head.appendChild(s);}</script></body>`,
  "/mode.js": `document.body.innerHTML = ${JSON.stringify(SITE)};`,
};

let server;
let browser;
let base;
/** Every request the server got: "METHOD /path?query". */
const hits = [];
before(async () => {
  server = http.createServer((req, res) => {
    hits.push(`${req.method} ${req.url}`);
    const p = req.url.split("?")[0];
    const type = p.endsWith(".js") ? "text/javascript" : "text/html";
    res.writeHead(pages[p] ? 200 : 404, { "content-type": type }).end(pages[p] ?? "not found");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  server?.close();
});

async function open(p) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(base + p, { waitUntil: "load" });
  return page;
}
const sent = (re) => hits.filter((h) => re.test(h));

test("a newsletter dialog's main button: the POST is held back and recorded, the dialog closes", async () => {
  const page = await open("/newsletter");
  const guard = clickGuard(page);
  const r = await passModal(page, { waitMs: 300, guard });
  assert.equal(r.passed, true);
  assert.equal(r.button, "Continue");
  assert.deepEqual(guard.blocked, [{ after: "Continue", method: "POST", host: "127.0.0.1" }]);
  assert.deepEqual(sent(/subscribe/), [], "the address never reached the server");
  await page.close();
});

test("a plain HTML POST form is held back: nothing is sent and the page stays", async () => {
  const page = await open("/post-form");
  const guard = clickGuard(page);
  const r = await passModal(page, { waitMs: 300, guard });
  assert.equal(new URL(page.url()).pathname, "/post-form");
  assert.equal(guard.blocked[0].method, "POST");
  assert.equal(guard.blocked[0].after, "Continue");
  assert.equal(r.passed, false, "the dialog is still there: the capture's blocked rules decide, as for any dialog that stays");
  assert.deepEqual(sent(/subscribe/), []);
  await page.close();
});

test("a button that submits a GET form is held back: no address with its fields is loaded", async () => {
  const page = await open("/get-form");
  const guard = clickGuard(page);
  await passModal(page, { waitMs: 300, guard });
  assert.equal(new URL(page.url()).pathname, "/get-form");
  assert.deepEqual(guard.blocked, [{ after: "Continue", method: "GET", host: "127.0.0.1" }]);
  assert.deepEqual(sent(/vote|email=/), []);
  await page.close();
});

test("form.submit() on a GET form from a script is held back too", async () => {
  const page = await open("/get-submit");
  const guard = clickGuard(page);
  await passModal(page, { waitMs: 300, guard });
  assert.equal(new URL(page.url()).pathname, "/get-submit");
  assert.equal(guard.blocked[0]?.method, "GET");
  assert.deepEqual(sent(/vote|email=/), []);
  // The page's own form.submit is back as it was after the window.
  assert.equal(await page.evaluate(() => HTMLFormElement.prototype.submit.toString().includes("[native code]")), true);
  await page.close();
});

test("a method=dialog form sends nothing and closes its dialog: it goes through", async () => {
  const page = await open("/dialog-form");
  const guard = clickGuard(page);
  const r = await passModal(page, { waitMs: 300, guard });
  assert.equal(r.passed, true);
  assert.deepEqual(guard.blocked, []);
  await page.close();
});

test("a Skip intro link that navigates by GET goes through, and the site is shown", async () => {
  const page = await open("/intro");
  const guard = clickGuard(page);
  const r = await passSplashGate(page, { waitMs: 500, bootWaitMs: 0, guard });
  assert.equal(r.passed, true);
  assert.equal(new URL(page.url()).pathname, "/home");
  assert.match(await page.evaluate(() => document.body.innerText), /Jane Doe/);
  assert.deepEqual(guard.blocked, []);
  await page.close();
});

test("a mode picker whose choice loads a script goes through", async () => {
  const page = await open("/mode");
  const guard = clickGuard(page);
  const r = await passModePicker(page, { waitMs: 1000, guard });
  assert.equal(r.picked, "Light");
  assert.equal(r.passed, true);
  assert.match(await page.evaluate(() => document.body.innerText), /Jane Doe/);
  assert.deepEqual(guard.blocked, []);
  assert.equal(sent(/^GET \/mode\.js/).length >= 1, true);
  await page.close();
});

test("outside a click window nothing is held back: the site's own requests go as before", async () => {
  const page = await open("/newsletter");
  const guard = clickGuard(page);
  await guard.during("Continue", async () => {});
  await page.evaluate(() => fetch("/analytics", { method: "POST", body: "x" }).catch(() => {}));
  await page.waitForTimeout(200);
  assert.deepEqual(sent(/analytics/), ["POST /analytics"]);
  assert.deepEqual(guard.blocked, []);
  await page.close();
});

test("a held-back request never writes a console error (the capture counts those)", async () => {
  const page = await open("/newsletter");
  const errors = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  const guard = clickGuard(page);
  await guard.during("Continue", () => page.evaluate(() => fetch("/x", { method: "POST" }).then((r) => r.status)));
  assert.deepEqual(errors, []);
  assert.equal(guard.blocked.length, 1);
  await page.close();
});

test("the record is capped, repeats counted, and holds no path, query or body", async () => {
  const page = await open("/home");
  const guard = clickGuard(page);
  await guard.during("Go", () =>
    page.evaluate(async () => {
      for (let i = 0; i < 3; i++) await fetch("/same?email=a@b.c", { method: "POST", body: "secret" }).catch(() => {});
      for (let i = 0; i < 15; i++) await fetch(`http://h${i}.invalid/p`, { method: "PUT" }).catch(() => {});
    }),
  );
  assert.equal(guard.blocked.length, MAX_BLOCKED);
  assert.deepEqual(guard.blocked[0], { after: "Go", method: "POST", host: "127.0.0.1", n: 3 });
  assert.doesNotMatch(JSON.stringify(guard.blocked), /secret|email|same|\/p/);
  assert.equal(clickGuardNote(clickGuard(page)), null);
  await page.close();
});

test("a capture behind a newsletter dialog is stored, and its meta records what was held back", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "click-guard-"));
  const db = createClient({ url: `file:${path.join(root, "db.sqlite")}` });
  try {
    await ensureRosterSchema(db);
    await ensureFreshnessSchema(db);
    await ensureCaptureProblemSchema(db);
    await ensureTierSchema(db);
    await writeTierMeta(db, { n: 0, cutoffs: [], hist: [], perPoint: 4, medians: null, pointsHist: [], at: "2026-11-22T00:00:00Z" });
    const url = `${base}/newsletter`;
    const result = await captureSite(browser, { url, name: "Jane Doe" }, { db, s3: null, root });
    assert.match(result, /^live/);
    const row = (await db.execute({ sql: "SELECT status, meta FROM portfolios WHERE url = ?", args: [url] })).rows[0];
    assert.equal(row.status, "live");
    const meta = JSON.parse(String(row.meta));
    assert.deepEqual(meta.clickGuard, [{ after: "Continue", method: "POST", host: "127.0.0.1" }]);
    assert.equal(meta.modal.passed, true);
    assert.deepEqual(sent(/subscribe/).filter((h) => h.startsWith("POST")), []);
  } finally {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}, { timeout: 240000 });
