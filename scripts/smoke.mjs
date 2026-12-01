// A read-only check of a deployed site, run by the deploy workflow after each
// deploy (DEPLOY.md "How a change ships"): production is checked right after
// its deploy.
//   node scripts/smoke.mjs https://portfoliorank.dev --moved-from https://portfoliorank.n8builds.dev
// --moved-from also checks that an old address redirects every path there
// (worker/canonical-host.ts).
// It only sends GETs plus the sign-in start (which writes nothing), so it is
// safe against production. Retries cover the minute a new custom domain or
// version can take to answer everywhere.
import { openToEveryone } from "./lib/robots.mjs";

const [base, ...flags] = process.argv.slice(2);
if (!base || !/^https?:\/\//.test(base)) {
  console.error("usage: node scripts/smoke.mjs BASE_URL [--moved-from OLD_URL]");
  process.exit(1);
}
const origin = new URL(base).origin;
const movedFrom = flags.includes("--moved-from") ? flags[flags.indexOf("--moved-from") + 1] : null;
const failures = [];

const UA = "portfolio-rank-smoke (+https://github.com/n8watkins/portfolio-rank)";

async function get(path, init = {}) {
  let last;
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      const res = await fetch(origin + path, {
        redirect: "manual",
        ...init,
        headers: { "user-agent": UA, ...init.headers },
        signal: AbortSignal.timeout(20_000),
      });
      if (res.status < 500) return res;
      last = new Error(`${path}: HTTP ${res.status}`);
    } catch (err) {
      last = err;
    }
    await new Promise((r) => setTimeout(r, attempt * 3000));
  }
  throw last;
}

async function check(name, fn) {
  try {
    await fn();
    console.log(`ok    ${name}`);
  } catch (err) {
    failures.push(name);
    console.log(`FAIL  ${name}: ${err.message}`);
  }
}

function expect(cond, message) {
  if (!cond) throw new Error(message);
}

function noindexed(res) {
  return /noindex/i.test(res.headers.get("x-robots-tag") ?? "");
}

let shotPath = null;

await check("home page renders the ranking", async () => {
  const res = await get("/");
  expect(res.status === 200, `HTTP ${res.status}`);
  const html = await res.text();
  shotPath = html.match(/\/shots\/[0-9a-f]+\/hero\.jpg\?v=[0-9a-z]+/)?.[0] ?? null;
  expect(shotPath, "no screenshot links (an empty ranking?)");
  expect(!/<meta name="robots" content="noindex/.test(html), "a robots noindex meta tag");
  expect(!noindexed(res), "an X-Robots-Tag: noindex header");
});

await check("a page read from the database at request time (/top)", async () => {
  const res = await get("/top");
  expect(res.status === 200, `HTTP ${res.status}`);
  expect(/\/shots\/[0-9a-f]+\//.test(await res.text()), "no screenshot links");
});

// A page made by another build (the previous version still answering, or its copy kept
// in the edge cache) links stylesheets and scripts this deploy doesn't have, and shows
// unstyled (worker/edge-cache.ts). Tried for about a minute, the time a version can take
// to answer everywhere, before it counts as a failure.
await check("the stylesheets and scripts the home page and /top link all load", async () => {
  let missing = [];
  for (let attempt = 1; attempt <= 6; attempt++) {
    missing = [];
    for (const path of ["/", "/top"]) {
      const html = await (await get(path)).text();
      const files = [...new Set([...html.matchAll(/(?:href|src)="(\/_next\/static\/[^"?#]+)/g)].map((m) => m[1]))];
      expect(files.some((f) => f.endsWith(".css")), `${path} links no stylesheet`);
      for (const file of files) {
        const res = await get(file);
        if (res.status !== 200) missing.push(`${path} -> ${file} (HTTP ${res.status})`);
        await res.body?.cancel();
      }
    }
    if (!missing.length) return;
    await new Promise((r) => setTimeout(r, 10_000));
  }
  throw new Error(`missing static files: ${missing.join(", ")}`);
});

await check("a screenshot from R2", async () => {
  expect(shotPath, "no screenshot link on the home page");
  const res = await get(shotPath);
  expect(res.status === 200, `HTTP ${res.status}`);
  expect(res.headers.get("content-type") === "image/jpeg", `content-type ${res.headers.get("content-type")}`);
  expect((await res.arrayBuffer()).byteLength > 1000, "an empty image");
});

await check("a JSON API (/api/polls)", async () => {
  const res = await get("/api/polls");
  expect(res.status === 200, `HTTP ${res.status}`);
  await res.json();
});

await check("robots.txt", async () => {
  const res = await get("/robots.txt");
  expect(res.status === 200, `HTTP ${res.status}`);
  const text = await res.text();
  // By group (scripts/lib/robots.mjs): only the rules for every crawler count.
  // Cloudflare's managed robots.txt adds "Disallow: /" for named AI training
  // crawlers in front of ours, and that is not the site closing itself.
  expect(openToEveryone(text), "production robots.txt blocks crawlers");
});

await check("GitHub sign-in starts with this site's callback", async () => {
  const csrfRes = await get("/api/auth/csrf");
  expect(csrfRes.status === 200, `csrf HTTP ${csrfRes.status}`);
  const { csrfToken } = await csrfRes.json();
  const cookie = csrfRes.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  const res = await get("/api/auth/signin/github", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", cookie, "x-auth-return-redirect": "1" },
    body: new URLSearchParams({ csrfToken, callbackUrl: origin + "/" }),
  });
  // With X-Auth-Return-Redirect Auth.js answers JSON { url } instead of a 302.
  const location = res.status === 200 ? (await res.json()).url : res.headers.get("location");
  expect(location, `HTTP ${res.status}, no redirect`);
  const url = new URL(location);
  expect(url.origin + url.pathname === "https://github.com/login/oauth/authorize", `redirects to ${url.origin}${url.pathname}`);
  const clientId = url.searchParams.get("client_id");
  expect(clientId && clientId !== "undefined", "no client_id (AUTH_GITHUB_ID unset?)");
  const callback = url.searchParams.get("redirect_uri");
  expect(callback === `${origin}/api/auth/callback/github`, `callback ${callback}`);
});

if (movedFrom) {
  await check(`the old address ${new URL(movedFrom).host} redirects to the same path here`, async () => {
    const path = "/top?view=ai";
    const res = await fetch(new URL(movedFrom).origin + path, { redirect: "manual", headers: { "user-agent": UA }, signal: AbortSignal.timeout(20_000) });
    expect(res.status === 301, `HTTP ${res.status}`);
    expect(res.headers.get("location") === origin + path, `to ${res.headers.get("location")}`);
  });
}

if (failures.length) {
  console.log(`\n${failures.length} check(s) failed on ${origin}`);
  process.exit(1);
}
console.log(`\nall checks passed on ${origin}`);
