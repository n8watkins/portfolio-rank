// The proxy that every page of an audit's browser loads through
// (pipeline/net-guard-node.mjs createFilteringProxy). An https address is a
// tunnel, and once it is open Node's HTTP server neither closes it nor handles
// its errors, so the proxy has to: a tunnel left behind kept close() waiting
// for good, and the job that waited for it ended there with nothing written.
// Local sockets only; nothing here reaches the network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import net from "node:net";
import { chromium } from "playwright";
import { captureLaunch, captureSite, captureTop } from "../lib/presence/audit/capture.mjs";
import { BLOCKED_HEADER, createFilteringProxy } from "../pipeline/net-guard-node.mjs";

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** Whether a promise settles in time. Long, because a busy machine is slow: what is tested for never settles. */
const settles = (promise, ms = 5000) => Promise.race([promise.then(() => true), wait(ms).then(() => false)]);
const until = async (ready) => {
  for (let i = 0; i < 500 && !ready(); i++) await wait(10);
  assert.ok(ready());
};

/** A local site, and a proxy that may reach it. `serve` gets each connection; without it the site answers what it is sent. */
async function setup(t, { site = net.createServer(), serve = (s) => s.on("data", (d) => s.write(`echo ${d}`)), ...options } = {}) {
  const connections = [];
  site.on("connection", (s) => {
    connections.push(s);
    s.on("error", () => {});
  });
  if (!(site instanceof http.Server)) site.on("connection", serve);
  site.listen(0, "127.0.0.1");
  await once(site, "listening");
  const { port } = site.address();
  const proxy = await createFilteringProxy({ allow: () => true, ports: new Set([port]), ...options });
  t.after(() => {
    for (const s of connections) s.destroy();
    site.close();
  });
  return { proxy, port, connections };
}

/** The browser's side of a tunnel to `target`: what it was sent, and when it was closed. */
async function tunnel(proxy, target) {
  const socket = net.connect(proxy.port, "127.0.0.1");
  socket.on("error", () => {});
  const side = { socket, got: "", closed: new Promise((resolve) => socket.on("close", resolve)) };
  socket.on("data", (d) => (side.got += d));
  await once(socket, "connect");
  socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`);
  return side;
}
const OPEN = /^HTTP\/1\.1 200 Connection Established\r\n\r\n/;

test("a tunnel carries both ways, to the last byte", async (t) => {
  const big = "x".repeat(3_000_000);
  const { proxy, port } = await setup(t, { serve: (s) => s.once("data", (d) => s.end(`echo ${d}${big}`)) });
  const side = await tunnel(proxy, `127.0.0.1:${port}`);
  await until(() => OPEN.test(side.got));
  side.socket.write("hello");
  assert.ok(await settles(side.closed));
  assert.equal(side.got.replace(OPEN, "").length, "echo hello".length + big.length);
  assert.ok(proxy.stats.bytes > big.length);
  assert.ok(await settles(proxy.close()));
});

test("a tunnel nothing passes through is ended on both sides, and the proxy closes", async (t) => {
  const { proxy, port, connections } = await setup(t, { timeoutMs: 200 });
  const side = await tunnel(proxy, `127.0.0.1:${port}`);
  await until(() => OPEN.test(side.got));
  const site = new Promise((resolve) => connections[0].on("close", resolve));
  assert.ok(await settles(side.closed), "the browser's side");
  assert.ok(await settles(site), "the site's side");
  assert.ok(await settles(proxy.close()));
});

test("closing the proxy ends the tunnels that are still open", async (t) => {
  const { proxy, port } = await setup(t);
  const sides = [await tunnel(proxy, `127.0.0.1:${port}`), await tunnel(proxy, `127.0.0.1:${port}`)];
  for (const side of sides) await until(() => OPEN.test(side.got));
  assert.ok(await settles(proxy.close()));
  for (const side of sides) assert.ok(await settles(side.closed));
});

test("a refused tunnel does not keep the proxy open, even when the browser never hangs up", async (t) => {
  const { proxy, connections } = await setup(t);
  const side = await tunnel(proxy, "127.0.0.1:1");
  await until(() => /^HTTP\/1\.1 403 /.test(side.got));
  assert.deepEqual([proxy.stats.blocked, connections.length], [1, 0]);
  assert.ok(await settles(proxy.close()));
});

test("a browser that hangs up while the name is looked up harms nothing, and the site is not called", async (t) => {
  let asked = 0;
  const lookup = async () => {
    asked++;
    await wait(100);
    return [{ address: "127.0.0.1", family: 4 }];
  };
  const { proxy, port, connections } = await setup(t, { lookup });
  const gone = await tunnel(proxy, `site.test:${port}`);
  await until(() => asked === 1);
  gone.socket.resetAndDestroy();
  await wait(300);
  assert.equal(connections.length, 0);
  const side = await tunnel(proxy, `site.test:${port}`);
  await until(() => OPEN.test(side.got));
  assert.ok(await settles(proxy.close()));
});

/** A plain http request through the proxy. */
const get = (proxy, url) =>
  new Promise((resolve, reject) => {
    const req = http.get({ host: "127.0.0.1", port: proxy.port, path: url, headers: { host: new URL(url).host }, agent: false }, resolve);
    req.on("error", reject);
  });

/** A site whose page starts and never ends. */
const halfPage = () => http.createServer((req, res) => res.writeHead(200, { "content-type": "text/html" }).write("half"));

test("a page that stops half way is cut off for the browser too", async (t) => {
  const { proxy, port } = await setup(t, { site: halfPage(), timeoutMs: 200 });
  const page = await get(proxy, `http://127.0.0.1:${port}/`);
  page.on("error", () => {}).resume();
  assert.equal(page.statusCode, 200);
  assert.ok(await settles(new Promise((resolve) => page.on("close", resolve))));
  assert.ok(await settles(proxy.close()));
});

test("a browser that leaves half way is cut off for the site, without waiting for the time limit", async (t) => {
  const { proxy, port, connections } = await setup(t, { site: halfPage(), timeoutMs: 60000 });
  const page = await get(proxy, `http://127.0.0.1:${port}/`);
  const site = new Promise((resolve) => connections[0].on("close", resolve));
  page.on("error", () => {}).destroy();
  assert.ok(await settles(site));
  assert.ok(await settles(proxy.close()));
});

test("the proxy's own refusal of a page is never captured as the page", async () => {
  // As the jobs run it: a local address is refused, which over plain http is a page that says "blocked".
  const proxy = await createFilteringProxy();
  const refused = await get(proxy, "http://127.0.0.1:80/");
  assert.deepEqual([refused.statusCode, refused.headers[BLOCKED_HEADER]], [403, "1"]);
  refused.resume();
  const browser = await chromium.launch({ ...captureLaunch(proxy.url), chromiumSandbox: false }); // a machine that runs the tests may have no sandbox
  try {
    const also = {};
    assert.equal(await captureTop(browser, "http://127.0.0.1:80/", "also-1", "another site", also), undefined);
    assert.deepEqual(also, {});
    await assert.rejects(captureSite(browser, "http://127.0.0.1:80/", "Ada Lovelace"), /does not lead to a public website/);
  } finally {
    await browser.close();
    assert.ok(await settles(proxy.close()));
  }
});
