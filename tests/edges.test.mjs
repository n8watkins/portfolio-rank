// Edges of the site, over HTTP against the running production build (see
// scripts/test-e2e.sh): unknown paths and the headers that let analytics and
// error reports through.
import { before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:7691";

before(async () => {
  // Wait for the server (the runner starts it just before the tests).
  for (let i = 0; i < 60; i++) {
    try {
      await fetch(BASE + "/");
      return;
    } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`no server at ${BASE}`);
});

test("an unknown path answers 404 with PortfolioRank's not-found page", async () => {
  const res = await fetch(`${BASE}/zz-no-such-page`, { redirect: "manual" });
  assert.equal(res.status, 404);
  const html = await res.text();
  assert.match(html, /<h1[^>]*>That page isn(?:'|&#x27;|&#39;)t here\.<\/h1>/);
  assert.match(html, /href="\/play"/);
});

test("the CSP lets Cloudflare Web Analytics and Sentry through", async () => {
  const res = await fetch(`${BASE}/zz-no-such-page`, { redirect: "manual" });
  const csp = res.headers.get("content-security-policy") ?? "";
  assert.match(csp, /script-src [^;]*https:\/\/static\.cloudflareinsights\.com/);
  assert.match(csp, /connect-src [^;]*https:\/\/cloudflareinsights\.com/);
  assert.match(csp, /connect-src [^;]*\.ingest\.us\.sentry\.io/);
});

test("the CSP refuses inline event handlers and plugins", async () => {
  const res = await fetch(`${BASE}/zz-no-such-page`, { redirect: "manual" });
  const csp = res.headers.get("content-security-policy") ?? "";
  assert.match(csp, /(^|; )script-src-attr 'none'(;|$)/);
  assert.match(csp, /(^|; )object-src 'none'(;|$)/);
});

test("the not-found and error pages send \"Browse portfolios\" to Browse", async () => {
  const html = await (await fetch(`${BASE}/zz-no-such-page`)).text();
  assert.match(html, /<a[^>]*href="\/browse"[^>]*>Browse portfolios<\/a>/);
  // The error page shows only when a page fails to draw, so its source is read.
  const source = fs.readFileSync(new URL("../app/error.tsx", import.meta.url), "utf8");
  assert.match(source, /<Link href=\{ROUTES\.browse \?\? "\/browse"\}[^>]*>\s*Browse portfolios/);
});

test("the permissions header names no feature current browsers warn about", async () => {
  const policy = (await fetch(`${BASE}/zz-no-such-page`)).headers.get("permissions-policy") ?? "";
  assert.equal(policy, "camera=(), microphone=(), geolocation=()");
});

test("How grading works is drawn again every five minutes, so its count is today's, not the last build's", async () => {
  const cache = (await fetch(`${BASE}/grading`)).headers.get("cache-control") ?? "";
  assert.match(cache, /s-maxage=300\b/);
});

test("/add says before anything is added that a rank comes only after a person has looked", async () => {
  const html = (await (await fetch(`${BASE}/add`)).text()).replaceAll("<!-- -->", "");
  const main = html.slice(html.indexOf("<main"), html.indexOf("</main>"));
  assert.ok(main.includes("It gets a rank only after a person has looked at it"), "beside the form");
  assert.match(main, /After a person has looked at it, it starts where its code score puts it/);
});

test("/removed shows the newest 50 and keeps every other one behind a button that needs no script", async () => {
  const html = (await (await fetch(`${BASE}/removed`)).text()).replaceAll("<!-- -->", "");
  const main = html.slice(html.indexOf("<main"), html.indexOf("</main>"));
  const rows = (part) => part.split("<li").length - 1;
  const at = main.indexOf("<details");
  if (at < 0) {
    assert.ok(rows(main) <= 50, `with nothing folded away, at most 50 show, not ${rows(main)}`);
    return;
  }
  assert.equal(rows(main.slice(0, at)), 50, "50 show at once");
  // The rest are on the page itself, so no script is needed, and the button says how many there are.
  const behind = rows(main.slice(at));
  assert.match(main, new RegExp(`<summary[^>]*>.*Show the other ${behind.toLocaleString("en-US")} removed portfolios`));
});
