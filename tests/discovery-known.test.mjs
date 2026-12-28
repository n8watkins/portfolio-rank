// Discovery's "already known" rule: a site that is listed or rejected must
// never come back as new, whatever way its address is spelled, and a site a
// redirect leads to is one site with the address that redirected (the audit
// of 2026-11-16; pipeline/discovery/known.mjs, run.mjs). No network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@libsql/client";
import { addFound, ensureDiscoveryTables, queue, seen, seenKey, settle } from "../lib/discovery/sites.mjs";
import { GRADER_TABLES } from "../lib/grader/schema.mjs";
import { normalizeCandidate } from "../pipeline/discovery/normalize.mjs";
import { discoveryCaps, newItems, runDiscovery } from "../pipeline/discovery/run.mjs";

const NOW = new Date("2026-11-16T22:00:00Z");
const TOMORROW = new Date(NOW.getTime() + 86_400_000);
const fresh = async () => {
  const db = createClient({ url: ":memory:" });
  await db.batch([...GRADER_TABLES], "write");
  await ensureDiscoveryTables(db);
  return db;
};
/** The set listedKeys builds: normalised keys of every list entry. */
const list = (...urls) => new Set(urls.map((u) => normalizeCandidate(u).key));
/** The addresses of `found` that newItems lets through as new. */
const fresher = async (listed, ...found) => {
  const db = await fresh();
  const out = await newItems(db, found.map((url) => ({ url, source: "github" })), { listed });
  return out.map((i) => i.url);
};

test("known: an excluded address with a path also blocks its root, and an excluded root blocks a path", async () => {
  assert.deepEqual(await fresher(list("https://missaelr.com/en"), "https://missaelr.com/", "https://missaelr.com/en", "https://missaelr.com/about"), []);
  assert.deepEqual(await fresher(list("https://jane.dev"), "https://jane.dev/en", "https://jane.dev/portfolio/work"), []);
  assert.deepEqual(await fresher(list("https://jane.dev"), "https://sam.dev/en"), ["https://sam.dev/en"]);
});

test("known: www, scheme, case and trailing-slash spellings of a known host are known", async () => {
  const listed = list("https://missaelr.com/en");
  assert.deepEqual(await fresher(listed, "http://www.MissaelR.com/", "https://missaelr.com/EN/", "https://www.missaelr.com/en/index.html?x=1#top"), []);
});

test("known: a github.io project page is a site of its own, so only its own project is known", async () => {
  const listed = list("https://dangor220.github.io/developer-portfolio");
  assert.deepEqual(await fresher(listed, "https://dangor220.github.io/developer-portfolio", "https://dangor220.github.io/developer-portfolio/about"), []);
  assert.deepEqual(await fresher(listed, "https://dangor220.github.io/other-project"), ["https://dangor220.github.io/other-project"]);
  // The user site at the root is not the project page.
  assert.deepEqual(await fresher(listed, "https://dangor220.github.io/"), ["https://dangor220.github.io/"]);
  // A rejected user site does not take its projects with it, and another user's host is another site.
  assert.deepEqual(await fresher(list("https://dangor220.github.io"), "https://dangor220.github.io/p1", "https://dangor220.github.io/"), ["https://dangor220.github.io/p1"]);
  assert.deepEqual(await fresher(listed, "https://someone-else.github.io/developer-portfolio"), ["https://someone-else.github.io/developer-portfolio"]);
});

test("known: on a host where many people live under paths, only the same path is known", async () => {
  const listed = list("https://dub.sh/ankitdey", "https://muse.ai/s/neel-patel-portfolio/abc123", "https://dinq.me/sam");
  assert.deepEqual(await fresher(listed, "https://dub.sh/ankitdey", "https://www.dub.sh/ankitdey/"), []);
  assert.deepEqual(await fresher(listed, "https://dub.sh/", "https://dub.sh/someone-else", "https://muse.ai/s/another-person/xyz", "https://dinq.me/keith"), [
    "https://dub.sh/",
    "https://dub.sh/someone-else",
    "https://muse.ai/s/another-person/xyz",
    "https://dinq.me/keith",
  ]);
  assert.deepEqual(await fresher(listed, "https://muse.ai/s/neel-patel-portfolio/abc123"), []);
});

test("known: each ~name on a shared host is a person's own site", async () => {
  const listed = list("https://people.uni.edu/~ann");
  assert.deepEqual(await fresher(listed, "https://people.uni.edu/~ann/cv", "https://people.uni.edu/~bob", "https://people.uni.edu/~cy/about"), ["https://people.uni.edu/~bob", "https://people.uni.edu/~cy/about"]);
  assert.deepEqual(await fresher(listed, "https://people.uni.edu/%7Eann"), []);
});

test("known: sites found twice in one run, with and without a path, are one site", async () => {
  const db = await fresh();
  const out = await newItems(db, ["https://jane.dev/", "https://jane.dev/en", "https://www.jane.dev/work"].map((url) => ({ url, source: "hn" })), { listed: new Set() });
  assert.deepEqual(out.map((i) => i.url), ["https://jane.dev/"]);
  // One nearer the home page than those before it is new too: they may fail their check.
  assert.deepEqual(await fresher(new Set(), "https://jane.dev/work/orion", "https://jane.dev/work/lyra", "https://jane.dev/work", "https://jane.dev/", "https://jane.dev/en"), ["https://jane.dev/work/orion", "https://jane.dev/work", "https://jane.dev/"]);
});

// ---------------------------------------------------------------- redirects

const page = (body, head = "<title>Alex Kim | Developer</title>") => `<!doctype html><html lang="en"><head>${head}</head><body>${body}</body></html>`;
const LONG = "I'm Alex Kim, a software engineer. My projects, about me and contact. ".repeat(20);
const GOOD = page(`${LONG}<a href="https://github.com/alexkim">GitHub</a>`);

/** A fetchPage stand-in: `redirects` maps an address to the address it ends on. */
const web = (redirects = {}, bodies = {}) => async (url) => {
  if (url.endsWith("/robots.txt")) return new Response("", { status: 404 });
  const res = new Response(bodies[url] ?? GOOD, { status: 200, headers: { "content-type": "text/html" } });
  Object.defineProperty(res, "url", { value: redirects[url] ?? url });
  return res;
};
const run = (db, items, fetchPage, listed = new Set(), at = NOW) =>
  runDiscovery({ db, io: { fetchPage }, caps: discoveryCaps('{"found": 50}'), sources: [{ key: `s${at.getTime()}`, every: 1, read: async () => ({ items, cursor: {} }) }], now: at, listed, log: () => {} });
const src = (...urls) => urls.map((url) => ({ url, source: "github" }));
const row = (db, url) => seen(db, url);

test("redirect: a page that ends on an excluded host is a duplicate, whatever path it ends on", async () => {
  const db = await fresh();
  const s = await run(db, src("https://old-alex.dev/"), web({ "https://old-alex.dev/": "https://alexkim.dev/en" }), list("https://alexkim.dev"));
  assert.deepEqual(s.check.outcomes, { duplicate: 1 });
  assert.equal((await row(db, "https://old-alex.dev/")).status, "dropped");
  // And the other way round: the list has the path, the redirect lands on the root.
  const db2 = await fresh();
  const s2 = await run(db2, src("https://old-alex.dev/"), web({ "https://old-alex.dev/": "https://www.alexkim.dev/" }), list("https://alexkim.dev/en"));
  assert.deepEqual(s2.check.outcomes, { duplicate: 1 });
});

test("redirect: a redirect to a sibling github.io project does not hide a site", async () => {
  const db = await fresh();
  const s = await run(db, src("https://old-alex.dev/"), web({ "https://old-alex.dev/": "https://alex.github.io/new" }), list("https://alex.github.io/excluded-one"));
  assert.deepEqual(s.check.outcomes, { pending: 1 });
});

test("redirect: a redirect to a domain not seen yet is remembered, so finding that domain later is the same site", async () => {
  const db = await fresh();
  const fetchPage = web({ "https://old-alex.dev/": "https://alexkim.dev/" });
  const first = await run(db, src("https://old-alex.dev/"), fetchPage);
  assert.deepEqual(first.check.outcomes, { pending: 1 });
  // The live row now sits at the address the visitor ends on, and the old address is remembered as the same site.
  const live = await row(db, "https://alexkim.dev/");
  assert.equal(live.status, "pending");
  assert.equal((await row(db, "https://old-alex.dev/")).status, "dropped");
  assert.equal((await row(db, "https://old-alex.dev/")).reason, "duplicate");
  // Later the new domain is found (and the old one again): neither becomes a second candidate.
  const later = await run(db, src("https://alexkim.dev/", "https://www.old-alex.dev/"), fetchPage, new Set(), new Date(NOW.getTime() + 86_400_000));
  assert.deepEqual(later.sources[Object.keys(later.sources)[0]].new, 0);
  const rows = await db.execute("SELECT status, COUNT(*) AS n FROM discovery_sites GROUP BY status ORDER BY status");
  assert.deepEqual(rows.rows.map((r) => [r.status, Number(r.n)]), [["dropped", 1], ["pending", 1]]);
});

test("redirect: the row at the final address is the one that moves on, with the source and the address it was found at", async () => {
  const db = await fresh();
  await addFound(db, [{ url: "https://old-alex.dev/", source: "hn" }], { now: NOW });
  await run(db, [], web({ "https://old-alex.dev/": "https://alexkim.dev/About" }));
  const r = await db.execute("SELECT status, source, url FROM discovery_sites WHERE status = 'pending'");
  assert.deepEqual(r.rows.map((x) => [x.status, x.source, x.url]), [["pending", "hn", "https://alexkim.dev/About"]]);
});

/** Every row by address, as { address: [status, reason] }: what is left of each site after a run. */
const left = async (db, ...urls) => Object.fromEntries(await Promise.all(urls.map(async (u) => [new URL(u).host, await row(db, u).then((r) => r && [r.status, r.reason])])));
/** Found at the given times, so the queue hands them to the run in this order. */
const foundInOrder = async (db, ...urls) => {
  for (const [i, url] of urls.entries()) await addFound(db, src(url), { now: new Date(NOW.getTime() - (urls.length - i) * 60_000) });
  assert.deepEqual((await queue(db, "found", 50)).map((r) => r.url), urls);
};

test("redirect: a site found under both its addresses in one run is kept once, whichever comes first", async () => {
  const [old, own] = ["https://old-alex.dev/", "https://alexkim.dev/"];
  for (const order of [[old, own], [own, old]]) {
    const db = await fresh();
    await foundInOrder(db, ...order);
    const s = await run(db, [], web({ [old]: own }));
    assert.deepEqual(s.check.outcomes, { pending: 1, duplicate: 1 }, order.join(" then "));
    assert.deepEqual(await left(db, old, own), { "old-alex.dev": ["dropped", "duplicate"], "alexkim.dev": ["pending", null] }, order.join(" then "));
  }
});

test("redirect: several addresses of one site in one run leave one row, at the site's own address when it was found", async () => {
  const [one, two, own] = ["https://one.dev/", "https://two.dev/", "https://alexkim.dev/"];
  const to = { [one]: own, [two]: own };
  for (const order of [[one, two, own], [one, own, two], [own, one, two]]) {
    const db = await fresh();
    await foundInOrder(db, ...order);
    const s = await run(db, [], web(to));
    assert.deepEqual(s.check.outcomes, { pending: 1, duplicate: 2 }, order.join(" then "));
    assert.deepEqual((await left(db, own))["alexkim.dev"], ["pending", null], order.join(" then "));
  }
  // The address itself was never found: the first one found moves there with its date, the second is its duplicate.
  const db = await fresh();
  await foundInOrder(db, one, two);
  const { firstSeen } = await row(db, one);
  assert.deepEqual((await run(db, [], web(to))).check.outcomes, { pending: 1, duplicate: 1 });
  assert.deepEqual(await left(db, one, two, own), { "one.dev": ["dropped", "duplicate"], "two.dev": ["dropped", "duplicate"], "alexkim.dev": ["pending", null] });
  assert.equal((await row(db, own)).firstSeen, firstSeen);
});

test("redirect: an address that leads to another path of a site found in the same run is that site", async () => {
  const [old, own] = ["https://old-alex.dev/", "https://alexkim.dev/"];
  for (const order of [[old, own], [own, old]]) {
    const db = await fresh();
    await foundInOrder(db, ...order);
    assert.deepEqual((await run(db, [], web({ [old]: "https://alexkim.dev/en" }))).check.outcomes, { pending: 1, duplicate: 1 }, order.join(" then "));
    assert.deepEqual(await left(db, old, own), { "old-alex.dev": ["dropped", "duplicate"], "alexkim.dev": ["pending", null] }, order.join(" then "));
  }
});

test("redirect: when the site itself fails its check, the address that leads to it is still a duplicate and the site is looked at again", async () => {
  const [old, own] = ["https://old-alex.dev/", "https://alexkim.dev/"];
  const db = await fresh();
  await foundInOrder(db, old, own);
  const good = web({ [old]: own });
  const s = await run(db, [], async (url) => {
    if (url.startsWith(own)) throw Object.assign(new Error("fetch failed"), { cause: { code: "ECONNRESET" } });
    return good(url);
  });
  assert.deepEqual(s.check.outcomes, { duplicate: 1, dead: 1 });
  const again = await db.execute("SELECT url, reason FROM discovery_sites WHERE recheck_at IS NOT NULL");
  assert.deepEqual(again.rows.map((r) => [r.url, r.reason]), [[own, "dead"]]);
});

test("redirect: a run stopped in the middle of a move keeps the site the next time", async () => {
  const [old, own] = ["https://jane.dev/", "https://janedoe.com/"];
  const kept = { "jane.dev": ["dropped", "duplicate"], "janedoe.com": ["pending", null] };
  const db = await fresh();
  await addFound(db, src(old), { now: NOW });
  const batch = db.batch.bind(db);
  let writes = 0;
  db.batch = async (stmts, mode) => {
    if (mode === "write" && stmts.some((s) => /discovery_sites/.test(s.sql)) && ++writes === 2) throw new Error("stopped");
    return batch(stmts, mode);
  };
  await assert.rejects(run(db, [], web({ [old]: own })), /stopped/);
  db.batch = batch;
  await run(db, [], web({ [old]: own }), new Set(), TOMORROW);
  assert.deepEqual(await left(db, old, own), kept);
  // The hardest case it can leave: both addresses wait, found at the same moment, and the one that only leads to the site comes first.
  const both = await fresh();
  await addFound(both, src(old, own), { now: NOW });
  assert.deepEqual((await queue(both, "found", 9)).map((r) => r.url), [old, own]);
  await run(both, [], web({ [old]: own }), new Set(), TOMORROW);
  assert.deepEqual(await left(both, old, own), kept);
});

test("redirect: a site that answers at /index.html is at its own address", async () => {
  const [old, own, index] = ["https://old-alex.dev/", "https://alexkim.dev/", "https://alexkim.dev/index.html"];
  const fetchPage = web({ [old]: index, [own]: index });
  for (const order of [[old, own], [own, old]]) {
    const kept = { "old-alex.dev": ["dropped", "duplicate"], "alexkim.dev": ["pending", null] };
    const db = await fresh();
    await foundInOrder(db, ...order);
    await run(db, [], fetchPage);
    assert.deepEqual(await left(db, old, own), kept, order.join(" then "));
    // The same in two runs.
    const two = await fresh();
    await run(two, src(order[0]), fetchPage);
    await run(two, src(order[1]), fetchPage, new Set(), TOMORROW);
    assert.deepEqual(await left(two, old, own), kept, order.join(", a day later "));
  }
  // And a project page's index.html is the project page the list has.
  const db = await fresh();
  const s = await run(db, src(old), web({ [old]: "https://alex.github.io/index.html" }), list("https://alex.github.io"));
  assert.deepEqual(s.check.outcomes, { duplicate: 1 });
});

// ---------------------------------------------------------------- several pages of one site

/** The addresses a run kept, and nothing else: every other row is a duplicate. */
const keptOnly = async (db) => {
  const rows = (await db.execute("SELECT status, reason, url FROM discovery_sites WHERE url IS NOT NULL ORDER BY url")).rows;
  assert.deepEqual([...new Set(rows.filter((r) => r.status !== "pending").map((r) => `${r.status}: ${r.reason}`))].filter((x) => x !== "dropped: duplicate"), []);
  return rows.filter((r) => r.status === "pending").map((r) => String(r.url));
};

test("pages: of the pages of one site found together, the home page is kept", async () => {
  const [home, about, project, old] = ["https://alexkim.dev/", "https://alexkim.dev/about", "https://alexkim.dev/projects/orion", "https://old-alex.dev/"];
  const cases = [
    // [what is found, where each leads, what is kept]
    [[home, project], {}, home],
    [[about, project], {}, about],
    // A home page that moves on to its own /en is still the home page, and its row moves there.
    [[home, about, project], { [home]: "https://alexkim.dev/en" }, "https://alexkim.dev/en"],
    // The home page itself was never found: the address that leads to it takes its place.
    [[old, project], { [old]: home }, home],
    // An address that leads to another page never replaces a page the site has.
    [[old, about], { [old]: "https://alexkim.dev/work" }, about],
    // The home page leads to a page that was found too: that page is kept, and nothing else.
    [[home, "https://alexkim.dev/en", project], { [home]: "https://alexkim.dev/en" }, "https://alexkim.dev/en"],
  ];
  for (const [found, to, kept] of cases) {
    for (const order of [found, [...found].reverse()]) {
      const db = await fresh();
      await foundInOrder(db, ...order);
      await run(db, [], web(to));
      assert.deepEqual(await keptOnly(db), [kept], order.join(" then "));
    }
  }
});

test("pages: a page that fails its check does not keep the site's home page out, read in one run", async () => {
  const [home, project] = ["https://alexkim.dev/", "https://alexkim.dev/projects/orion"];
  const pages = web({}, { [project]: page("Nothing here yet.", "<title>Orion</title>") });
  const statuses = async (db) => [(await row(db, project)).status, (await row(db, home))?.status];
  const db = await fresh();
  await run(db, src(project, home), pages);
  assert.deepEqual(await statuses(db), ["dropped", "pending"]);
  // Also when that page was dropped by an earlier run and is only read again.
  const later = await fresh();
  await run(later, src(project), pages);
  await run(later, src(project, home), pages, new Set(), TOMORROW);
  assert.deepEqual(await statuses(later), ["dropped", "pending"]);
  // Two sources of one run take a site once between them, and the nearer page from the second.
  const newOf = async (...urls) => {
    const sources = urls.map((url, i) => ({ key: `s${i}`, every: 1, read: async () => ({ items: src(url), cursor: {} }) }));
    const s = await runDiscovery({ db: await fresh(), io: { fetchPage: pages }, caps: discoveryCaps("{}"), sources, now: NOW, log: () => {} });
    return urls.map((_, i) => s.sources[`s${i}`].new);
  };
  assert.deepEqual([await newOf(home, project), await newOf(project, home)], [[1, 0], [1, 1]]);
});

test("pages: an is-a.dev name, checked last, still goes before another page of it", async () => {
  const [home, project] = ["https://alex.is-a.dev/", "https://alex.is-a.dev/projects/orion"];
  const db = await fresh();
  await addFound(db, [{ url: home, source: "is-a-dev" }], { now: NOW });
  await addFound(db, src(project), { now: NOW });
  await run(db, [], web());
  assert.deepEqual(await keptOnly(db), [home]);
});

test("pages: a page of a site that was listed or taken off while it waited is a duplicate", async () => {
  for (const [waiting, listed] of [["https://alexkim.dev/about", "https://alexkim.dev"], ["https://alexkim.dev/", "https://alexkim.dev/en"], ["https://alexkim.dev/", "https://alexkim.dev"]]) {
    const db = await fresh();
    await foundInOrder(db, waiting);
    assert.deepEqual((await run(db, [], web(), list(listed))).check.outcomes, { duplicate: 1 }, `${waiting} with ${listed}`);
    // Also when the address leads on to another domain by now: that is where the site on the list went.
    const moved = await fresh();
    await foundInOrder(moved, waiting);
    assert.deepEqual((await run(moved, [], web({ [waiting]: "https://alex-kim.com/" }), list(listed))).check.outcomes, { duplicate: 1 }, `${waiting} moved, with ${listed}`);
  }
  // Another project of the same GitHub account is another site.
  const db = await fresh();
  await foundInOrder(db, "https://alex.github.io/new");
  assert.deepEqual((await run(db, [], web(), list("https://alex.github.io/old"))).check.outcomes, { pending: 1 });
});

test("pages: a site kept by an earlier run is not kept again at another address, whatever it waits for", async () => {
  const [home, about, old] = ["https://alexkim.dev/", "https://alexkim.dev/about", "https://old-alex.dev/"];
  const later = async (first, status, found, to) => {
    const db = await fresh();
    await run(db, src(first), web());
    if (status !== "pending") await settle(db, [{ key: seenKey(first), status, reason: "not_portfolio", trialRules: ["work-link"] }], { now: NOW });
    return (await run(db, src(found), web(to), new Set(), TOMORROW)).check.outcomes;
  };
  for (const status of ["pending", "review", "approved", "held"]) {
    assert.deepEqual(await later(home, status, about), { duplicate: 1 }, `${status}: another page of it`);
    assert.deepEqual(await later(home, status, old, { [old]: "https://alexkim.dev/en" }), { duplicate: 1 }, `${status}: an address that leads to another page of it`);
    assert.deepEqual(await later("https://alexkim.dev/en", status, about), { duplicate: 1 }, `${status}: two pages, no home page`);
  }
  // Also when it was added at /index.html (/add keeps an address as it was typed).
  const db = await fresh();
  await addFound(db, [{ url: `${home}index.html`, source: "tools" }], { now: NOW });
  await settle(db, [{ key: seenKey(`${home}index.html`), status: "pending" }], { now: NOW });
  assert.deepEqual((await run(db, src(home), web(), new Set(), TOMORROW)).check.outcomes, { duplicate: 1 });
  // A page that was dropped says nothing about the site's other pages.
  assert.deepEqual(await later(home, "dropped", about), { pending: 1 });
  // The home page is kept when only a page further in was: the listing takes one of the two (discovery-listing.test.mjs).
  assert.deepEqual(await later(about, "approved", home), { pending: 1 });
  assert.deepEqual(await later(about, "approved", old, { [old]: home }), { pending: 1 });
});
