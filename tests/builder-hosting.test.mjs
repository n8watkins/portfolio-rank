// Why hosted portfolio pages may live on a portfoliorank.dev subdomain
// (docs/BUILDER.md, "Hosting"), kept true by tests:
// 1. No cookie the main site sets has a Domain attribute, so every cookie is
//    host-only: a browser never sends one to <slug>.portfoliorank.dev.
// 2. A hosted page can run no script at all (its policy has default-src
//    'none' and no script-src), so it cannot set a cookie for the parent
//    domain or read anything of the main site's.
// If either test fails, hosting on a subdomain is no longer safe: fix the
// change, or move hosted pages to a domain of their own first.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DESIGNS } from "../lib/builder/schema.mjs";
import { PAGE_CSP, renderPortfolio } from "../lib/builder/render.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(root, "lib/builder/fixtures", `${name}.json`), "utf8"));

/** Every source file of the site and its Worker. */
function sources() {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name !== "node_modules" && !e.name.startsWith(".")) walk(p);
      } else if (/\.(?:ts|tsx|mjs|js)$/.test(e.name) && !/\.d\.ts$/.test(e.name)) out.push(p);
    }
  };
  for (const d of ["app", "lib", "components", "worker"]) if (fs.existsSync(path.join(root, d))) walk(path.join(root, d));
  for (const f of ["auth.ts", "middleware.ts", "proxy.ts", "instrumentation.ts", "instrumentation-client.ts"]) if (fs.existsSync(path.join(root, f))) out.push(path.join(root, f));
  return out;
}

/** The text of a call's arguments, from the "(" at `open` to its matching ")". */
function callArgs(src, open) {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "(") depth++;
    else if (src[i] === ")" && --depth === 0) return src.slice(open + 1, i);
  }
  return src.slice(open + 1);
}

/** Every place the site writes a cookie, as [file, the code that sets it]. */
function cookieWrites() {
  const writes = [];
  for (const file of sources()) {
    const src = fs.readFileSync(file, "utf8");
    const rel = path.relative(root, file);
    // cookies().set(...), a cookie jar's .set(...), response.cookies.set(...)
    for (const m of src.matchAll(/(?:\bjar|cookies\(\)|\.cookies)\.set\(/g)) writes.push([rel, callArgs(src, m.index + m[0].length - 1)]);
    // headers.set / append("Set-Cookie", ...)
    for (const m of src.matchAll(/headers\.(?:set|append)\(\s*["'`]set-cookie["'`]/gi)) writes.push([rel, callArgs(src, src.indexOf("(", m.index))]);
    // document.cookie = "..."
    for (const m of src.matchAll(/document\.cookie\s*=([^;\n]*(?:;[^\n]*)?)/g)) writes.push([rel, m[1]]);
  }
  return writes;
}

test("no cookie the site sets has a Domain attribute, so none reaches a subdomain", () => {
  const writes = cookieWrites();
  // The scan must see the cookies we know of, or it is checking nothing.
  const files = new Set(writes.map(([f]) => f));
  for (const f of ["lib/rater.ts", "lib/grader/server.ts", "app/report/print/route.ts"]) assert.ok(files.has(f), `the scan should find the cookie set in ${f}`);
  for (const [file, code] of writes) {
    assert.ok(!/\bdomain\b\s*[:=]/i.test(code), `${file} sets a cookie with a Domain attribute: ${code.trim().slice(0, 200)}`);
  }
});

test("Auth.js keeps its own host-only cookies: auth.ts sets no cookie options and no domain", () => {
  const auth = fs.readFileSync(path.join(root, "auth.ts"), "utf8");
  assert.ok(!/\bcookies\s*:/.test(auth), "auth.ts overrides Auth.js's cookies; check none has a domain, then update this test");
  assert.ok(!/\bdomain\s*:/i.test(auth), "auth.ts sets a domain");
});

test("nothing in the source scopes anything to the whole portfoliorank.dev domain", () => {
  for (const file of sources()) {
    const src = fs.readFileSync(file, "utf8");
    assert.ok(!/domain\s*[:=]\s*["'`]?\.?(?:[a-z0-9-]+\.)*portfoliorank\.dev/i.test(src), `${path.relative(root, file)} names a portfoliorank.dev cookie domain`);
  }
});

/** A policy string as { directive: [values] }. */
const parseCsp = (s) => Object.fromEntries(s.split(";").map((d) => d.trim().split(/\s+/)).filter((d) => d[0]).map(([k, ...v]) => [k.toLowerCase(), v]));

function assertNoScript(csp, where) {
  const p = parseCsp(csp);
  assert.deepEqual(p["default-src"], ["'none'"], `${where}: default-src 'none'`);
  for (const d of ["script-src", "script-src-elem", "script-src-attr", "worker-src", "connect-src", "child-src", "frame-src", "object-src"])
    assert.equal(p[d], undefined, `${where}: ${d} must stay unset so default-src 'none' covers it`);
  assert.ok(!/unsafe-eval|unsafe-hashes|strict-dynamic|nonce-|sha(256|384|512)-/.test(csp), `${where}: no script allowance`);
  assert.deepEqual(p["base-uri"], ["'none'"], `${where}: base-uri 'none'`);
  assert.deepEqual(p["form-action"], ["'none'"], `${where}: form-action 'none'`);
}

test("every rendered page's policy forbids all script", () => {
  assertNoScript(PAGE_CSP, "PAGE_CSP");
  for (const name of ["complete", "sparse", "conflicting"]) {
    for (const design of DESIGNS) {
      const html = renderPortfolio(fixture(name), design);
      const metas = [...html.matchAll(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/g)];
      assert.equal(metas.length, 1, `${name}/${design}: one policy`);
      assert.ok(html.indexOf(metas[0][0]) < html.indexOf("<style"), `${name}/${design}: the policy comes before any content`);
      assertNoScript(metas[0][1].replaceAll("&#39;", "'"), `${name}/${design}`);
      assert.ok(!/<script|\son[a-z]+=|javascript:/i.test(html), `${name}/${design}: no script in the markup`);
    }
  }
  // The preview route sends the same policy as a header.
  const route = fs.readFileSync(path.join(root, "app/build/[fixture]/[design]/route.ts"), "utf8");
  const header = /"content-security-policy":\s*"([^"]+)"/.exec(route);
  assert.ok(header, "the preview route sends a policy header");
  assertNoScript(header[1], "preview route");
});
