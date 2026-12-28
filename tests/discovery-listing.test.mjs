// How a site discovery found joins the list (owner, 2026-12-13): clearly a
// portfolio -> listed by itself, a capped number a day, oldest first;
// anything unsure -> the owner's /admin/review. And the trial of that day's
// wider rules: tagged on every kept site that needed them, the tag kept all
// the way to the listed site, a report, and a reversible cleanup. On a
// throwaway database with the real schema; no network, no AI.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createClient } from "@libsql/client";
import { migrate } from "../lib/schema.mjs";
import { TRIAL, addFound, addPending, seen, seenKey, settle } from "../lib/discovery/sites.mjs";
import { trialField, trialSites } from "../lib/discovery/trial.mjs";
import { DISCOVERY_BATCH, GROUPS, confirmedRelists, decideReviews } from "../lib/reviews/store.mjs";
import { AUTO_LISTING, AUTO_LIST_PER_DAY, MIN_TEXT_CHARS, REVIEW_WAITING_MAX, confidence, signalsOf, unsureText } from "../pipeline/discovery/confidence.mjs";
import { filterPage, trialRules } from "../pipeline/discovery/filter.mjs";
import { RULE_ACTOR, route } from "../pipeline/discovery/route.mjs";
import { DISCOVERY_SOURCE, listDiscovered, planDiscoveryAdditions } from "../pipeline/discovery/list.mjs";
import { planReviewAdditions } from "../pipeline/review-additions.mjs";
import { compare, isGone, listedSites, markdown, spread } from "../scripts/discovery-trial-report.mjs";
import { CLEANUP_BATCH, cleanupTrial, planCleanup } from "../scripts/discovery-trial-cleanup.mjs";
import { bulkWords, declineOf, hintOf, outcomeOf } from "../components/admin/review-labels.ts";

const NOW = new Date("2026-12-14T20:00:00Z"); // 12:00 Pacific
const NEXT_DAY = new Date("2026-12-15T20:00:00Z");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "disco-list-"));
async function freshDb() {
  const db = createClient({ url: `file:${path.join(tmp(), "db.sqlite")}` });
  await migrate(db);
  return db;
}

/** A page that is clearly a portfolio: a person, a role, shown work, a way to contact, enough text. */
const CLEAR = {
  title: "Jane Rivera | Software Engineer",
  description: "I build web apps with React and TypeScript.",
  text: "Hi, I'm Jane Rivera, a software engineer in Austin. Projects, experience and contact below. ".repeat(10),
  textChars: 900,
  person: "Jane Rivera",
  contact: true,
  repoLinks: 3,
  liveLinks: 2,
  headings: ["Projects", "Contact"],
  linksGithub: true,
  template: null,
  jsShell: false,
};

// ---------------------------------------------------------------- the rule

test("confidence: clear only with a person, a role, shown work and a way to contact, and nothing against it", () => {
  assert.deepEqual(confidence(signalsOf(CLEAR, { field: "software" })), { auto: true, why: [] });
  const why = (e, f = { field: "software" }) => confidence(signalsOf({ ...CLEAR, ...e }, f)).why;
  assert.deepEqual(why({ person: null }), ["person"]);
  assert.deepEqual(why({ title: "Jane Rivera", description: "", text: "Hello there and welcome. ".repeat(40) }), ["role"]);
  assert.deepEqual(why({ repoLinks: 0, liveLinks: 0, headings: ["About"], text: "Hi, I'm Jane Rivera, a software engineer in Austin. Get in touch below. ".repeat(12) }), ["work"]);
  assert.deepEqual(why({ contact: false }), ["contact"]);
  assert.deepEqual(why({ description: "Our SaaS platform helps teams. Pricing and sign up." }), ["product"]);
  assert.deepEqual(why({ title: "Jane's Blog | Software Engineer" }), ["blog"]);
  assert.deepEqual(why({ template: "address" }), ["demo"]);
  assert.deepEqual(why({}, { field: "other" }), ["unclearField"]);
  assert.deepEqual(why({ textChars: MIN_TEXT_CHARS - 1 }), ["thin"]);
  assert.deepEqual(why({ jsShell: true }), ["thin"]);
  // A template credit or a page not in English is no question: they are notes.
  assert.deepEqual(why({ template: "page:html5 up" }), []);
  assert.equal(unsureText(["person", "thin"]), "no person's name; very thin page");
  // The pace and the queue's size are named constants.
  assert.equal(AUTO_LIST_PER_DAY, 150);
  assert.equal(REVIEW_WAITING_MAX, 25);
});

// ---------------------------------------------------------------- the trial tag

test("trial: only the sites the old rules would have left out are tagged, with the rules that let them in", () => {
  assert.deepEqual(trialRules("software", []), []);
  assert.deepEqual(trialRules("video", ["work-link", "wider-words"]), ["field:video", "work-link", "wider-words"]);
  assert.deepEqual(trialRules("software", ["work-link"]), ["work-link"]);
  // From the filter: a developer with GitHub is not trial; a designer with only Dribbble is.
  assert.deepEqual(filterPage({ ...CLEAR, lang: "en" }).trialRules, []);
  assert.deepEqual(
    filterPage({ title: "Ana Kim | Product Designer", description: "UX and UI design for fintech apps.", text: "Case studies made in Figma.", workLinks: ["dribbble"], admittedBy: ["work-link"] }).trialRules,
    ["field:design", "work-link"]
  );
  // Not English and a template are notes, never trial reasons.
  assert.deepEqual(filterPage({ lang: "es", title: "María López | Desarrolladora", description: "Soy desarrolladora web", text: "Mis proyectos", linksGithub: true, template: "readme" }).trialRules, []);
  assert.equal(trialField(["field:qa", "work-link"]), "qa");
  assert.equal(trialField(["work-link"]), "software");
});

test("trial: the tag is written with the row, kept through the route and the listing, and cleared only by a drop", async () => {
  const db = await freshDb();
  await addFound(db, [{ url: "https://sam.video/", source: "hn" }, { url: "https://gone.video/", source: "hn" }], { now: NOW });
  const work = { evidence: { ...CLEAR, title: "Sam Ortiz | Video Editor", person: "Sam Ortiz" }, field: "video", notes: {}, trialRules: ["field:video", "work-link"] };
  await settle(db, ["https://sam.video/", "https://gone.video/"].map((u) => ({ key: seenKey(u), status: "pending", work })), { now: NOW });
  const tag = async (u) => (await db.execute({ sql: "SELECT trial, trial_rules, name FROM discovery_sites WHERE id = ?", args: [BigInt(seenKey(u))] })).rows[0];
  assert.deepEqual({ ...(await tag("https://sam.video/")) }, { trial: TRIAL, trial_rules: '["field:video","work-link"]', name: "Sam Ortiz" });
  await route(db, { now: NOW });
  assert.equal((await seen(db, "https://sam.video/")).status, "approved");
  assert.equal((await tag("https://sam.video/")).trial, TRIAL);
  // Listed: the public additions entry has no tag; the database keeps it with the address for good.
  const dir = dataDir();
  await listDiscovered(db, { dataDir: dir, now: NOW, perDay: AUTO_LIST_PER_DAY });
  const added = JSON.parse(fs.readFileSync(path.join(dir, "additions.json"), "utf8"));
  assert.deepEqual(added.find((a) => a.url === "https://sam.video/"), { name: "Sam Ortiz", url: "https://sam.video/", source: DISCOVERY_SOURCE });
  assert.doesNotMatch(fs.readFileSync(path.join(dir, "additions.json"), "utf8"), /trial|scope-2026/);
  assert.equal((await tag("https://sam.video/")).trial, TRIAL);
  assert.deepEqual((await trialSites(db)).map((s) => [s.url, s.status, s.field]).sort(), [["https://gone.video/", "listed", "video"], ["https://sam.video/", "listed", "video"]]);
  // A drop forgets it with the rest.
  await settle(db, [{ key: seenKey("https://gone.video/"), status: "dropped", reason: "not_portfolio" }], { now: NEXT_DAY });
  assert.deepEqual({ ...(await tag("https://gone.video/")) }, { trial: null, trial_rules: null, name: null });
});

// ---------------------------------------------------------------- the route

const pending = async (db, sites, now = NOW) => {
  for (const [i, s] of sites.entries()) await addFound(db, [{ url: s.url, source: "github" }], { now: new Date(now.getTime() - (sites.length - i) * 1000) });
  await settle(db, sites.map((s) => ({ key: seenKey(s.url), status: "pending", work: { evidence: { ...CLEAR, ...s.e }, field: s.field ?? "software", notes: s.notes ?? {}, trialRules: s.trial ?? [] } })), { now });
};

test("route: clear sites are cleared by the rule; unsure ones go to the owner with the reasons, at most REVIEW_WAITING_MAX waiting", async () => {
  const db = await freshDb();
  await pending(db, [
    { url: "https://clear.dev/" },
    { url: "https://thin.dev/", e: { textChars: 120 } },
    { url: "https://mixed.dev/", e: { description: "Our SaaS platform. Pricing.", contact: false } },
    { url: "https://later.dev/", e: { person: null }, trial: ["work-link"] },
  ]);
  const out = await route(db, { now: NOW, waitingMax: 2 });
  assert.deepEqual([out.approved, out.review, out.waiting], [1, 2, 1]);
  assert.deepEqual(out.why, { thin: 1, contact: 1, product: 1, person: 1 });
  const clear = (await db.execute("SELECT status, decided_by FROM discovery_sites WHERE url = 'https://clear.dev/'")).rows[0];
  assert.deepEqual([clear.status, clear.decided_by], ["approved", RULE_ACTOR]);
  const rows = (await db.execute("SELECT url, batch, grp, current, proposed, off_list, reason, signals, status FROM status_reviews ORDER BY url")).rows;
  assert.deepEqual(rows.map((r) => [r.url, r.batch, r.grp, r.proposed, r.status]), [
    ["https://mixed.dev/", DISCOVERY_BATCH, "discovery_unsure", "relist", "pending"],
    ["https://thin.dev/", DISCOVERY_BATCH, "discovery_unsure", "relist", "pending"],
  ]);
  assert.equal(rows[1].reason, "Not clearly a portfolio: very thin page.");
  assert.deepEqual(JSON.parse(String(rows[0].signals)).discovery.why, ["contact", "product"]);
  // The fourth waits, pending, until the owner has decided some.
  assert.equal((await seen(db, "https://later.dev/")).status, "pending");
  // The owner confirms one and leaves the other off; the next run reads both and makes room.
  const [mixed, thin] = (await db.execute("SELECT id FROM status_reviews ORDER BY url")).rows.map((r) => Number(r.id));
  const ok = await decideReviews(db, { ids: [mixed], action: "confirm", actor: "admin:owner", onFeed: () => false, now: NOW });
  assert.deepEqual(ok.map((r) => r.ok), [true], "a discovery row has no portfolios row to change, and confirming it is fine");
  await decideReviews(db, { ids: [thin], action: "reject", actor: "admin:owner", onFeed: () => false, now: NOW });
  const next = await route(db, { now: NEXT_DAY, waitingMax: 2 });
  assert.deepEqual(next.decisions, { approved: 1, rejected: 1 });
  assert.equal(next.review, 1);
  const m = (await db.execute("SELECT status, decided_by FROM discovery_sites WHERE url = 'https://mixed.dev/'")).rows[0];
  assert.deepEqual([m.status, m.decided_by], ["approved", "admin:owner"]);
  assert.deepEqual([(await seen(db, "https://thin.dev/")).status, (await seen(db, "https://thin.dev/")).reason], ["dropped", "not_portfolio"]);
  // The trial site went to review with its tag in the reason (the admin page may show it).
  assert.match(String((await db.execute("SELECT reason FROM status_reviews WHERE url = 'https://later.dev/'")).rows[0].reason), /Trial site \(work-link\)/);
  // The daily sync's relists never take discovery's rows: discovery lists its own.
  assert.deepEqual(await confirmedRelists(db), []);
});

test("route: a clear site is cleared however many unsure ones wait before it", async () => {
  const waiting = async (unsure) => {
    const db = await freshDb();
    // Unsure names found at one moment, as is-a.dev's first read gives them, then a clear site.
    const names = Array.from({ length: unsure }, (_, i) => `https://n${i}.is-a.dev/`);
    await addFound(db, names.map((url) => ({ url, source: "is-a-dev" })), { now: NOW });
    await settle(db, names.map((u) => ({ key: seenKey(u), status: "pending", work: { evidence: { ...CLEAR, contact: false }, field: "software" } })), { now: NOW });
    await pending(db, [{ url: "https://clear.dev/" }], NEXT_DAY);
    return db;
  };
  const many = await waiting(1000);
  assert.equal((await route(many, { now: NEXT_DAY })).approved, 1);
  assert.equal((await seen(many, "https://clear.dev/")).status, "approved");
  // Three rows to a query: none is read twice or left out, and the next run goes through the waiting ones again.
  const db = await waiting(7);
  const out = await route(db, { now: NEXT_DAY, waitingMax: 2, pageSize: 3 });
  assert.deepEqual([out.approved, out.review, out.waiting], [1, 2, 5]);
  assert.deepEqual([(await route(db, { now: NEXT_DAY, waitingMax: 2, pageSize: 5 })).waiting, (await route(db, { now: NEXT_DAY, waitingMax: 9, pageSize: 1 })).review], [5, 5]);
});

test("route: a site added through /add is never routed; an old pending row with no evidence goes through the code checks first", async () => {
  const db = await freshDb();
  await addFound(db, [{ url: "https://tool.dev/", source: "tools" }, { url: "https://old.dev/", source: "github" }], { now: NOW });
  await settle(db, ["https://tool.dev/", "https://old.dev/"].map((u) => ({ key: seenKey(u), status: "pending" })), { now: NOW });
  const out = await route(db, { now: NOW });
  assert.deepEqual([out.rechecked, out.approved, out.review], [1, 0, 0]);
  assert.equal((await seen(db, "https://tool.dev/")).status, "pending", "pipeline/added.mjs measures it and the owner's OK lists it");
  assert.equal((await seen(db, "https://old.dev/")).status, "found");
});

test("route: a site someone added while the route had it in hand gets no review row of discovery's", async () => {
  const db = await freshDb();
  const [mine, other] = ["https://mine.dev/", "https://other.dev/"];
  await pending(db, [mine, other].map((url) => ({ url, e: { textChars: 120 } })));
  // The add lands after the route has read its queue, right before it writes the review rows.
  let added = null;
  const meanwhile = {
    execute: (...args) => db.execute(...args),
    batch: async (stmts, mode) => {
      if (stmts.some((q) => /INTO status_reviews/.test(q.sql))) added ??= await addPending(db, { url: mine, source: "tools", now: NOW });
      return db.batch(stmts, mode);
    },
  };
  await route(meanwhile, { now: NOW });
  assert.deepEqual(added, { status: "pending", added: true });
  assert.deepEqual((await db.execute("SELECT url, status FROM status_reviews")).rows.map((r) => ({ ...r })), [{ url: other, status: "pending" }], "it comes to the owner as an added site");
  assert.deepEqual([(await seen(db, mine)).status, (await seen(db, other)).status], ["pending", "review"]);
});

// ---------------------------------------------------------------- the listing

function dataDir({ feed = [{ name: "Old", url: "https://old.dev/" }], additions = [], excluded = [] } = {}) {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "feed.json"), JSON.stringify(feed));
  fs.writeFileSync(path.join(dir, "additions.json"), JSON.stringify(additions));
  fs.writeFileSync(path.join(dir, "excluded.json"), JSON.stringify(excluded));
  return dir;
}

/** Who confirms a site on the review page. */
const OWNER = "admin:owner";

/** The addresses planDiscoveryAdditions lists, adds, drops as duplicates, lets wait and keeps out: only the groups that are not empty. */
function planned(approved, files = {}) {
  const p = planDiscoveryAdditions({ approved, additions: [], excluded: [], feed: [], ...files });
  const groups = { list: p.list, added: p.added, duplicates: p.duplicates, behind: p.behind, excluded: p.excludedRows };
  return Object.fromEntries(Object.entries(groups).flatMap(([k, rows]) => (rows.length ? [[k, rows.map((x) => x.url)]] : [])));
}

test("listing plan: the owner's confirmations first and uncapped, then the rule's oldest first within the day's pace", () => {
  const r = (n, decidedBy = RULE_ACTOR) => ({ key: String(n), url: `https://s${n}.dev/`, name: `S ${n}`, decidedBy });
  const p = planDiscoveryAdditions({
    approved: [r(1), r(2), r(3), r(4, "admin:owner"), r(5), r(6)],
    listedToday: 1,
    perDay: 3,
    additions: [],
    excluded: [{ url: "https://s3.dev" }],
    feed: [{ name: "S 5", url: "https://www.s5.dev" }],
  });
  // s4 (owner), s1 and s2 (rule: 3 a day, 1 used); s3 excluded; s5 already on the feed: listed, no place used, no new entry.
  assert.deepEqual(p.list.map((x) => x.key), ["4", "1", "2", "5"]);
  assert.deepEqual(p.excludedRows.map((x) => x.key), ["3"]);
  assert.deepEqual(p.added.map((a) => a.url), ["https://s4.dev/", "https://s1.dev/", "https://s2.dev/"]);
  assert.deepEqual(p.added[0], { name: "S 4", url: "https://s4.dev/", source: DISCOVERY_SOURCE });
  assert.equal(p.feed.length, 4);
  // A listed row whose entry is missing comes back, unless an exclusion keeps it out.
  const back = planDiscoveryAdditions({ approved: [], listed: [r(7), r(8)], additions: [], excluded: [{ url: "https://s8.dev/" }], feed: [] });
  assert.deepEqual(back.added.map((a) => a.url), ["https://s7.dev/"]);
});

test("listing plan: is-a.dev names go after every other source's in the day's pace, and the owner's are not held back", () => {
  const r = (url, source, decidedBy = RULE_ACTOR) => ({ key: url, url, name: null, decidedBy, source });
  const [jane, sam, ali] = ["https://jane.is-a.dev/", "https://sam.is-a.dev/", "https://ali.is-a.dev/"];
  const [one, two] = ["https://one.dev/", "https://two.dev/"];
  const rows = [r(jane, "is-a-dev"), r(one, "github"), r(sam, "is-a-dev"), r(two, "hn")];
  assert.deepEqual(planned(rows, { perDay: 2 }), { list: [one, two], added: [one, two] });
  assert.deepEqual(planned(rows, { perDay: 3 }), { list: [one, two, jane], added: [one, two, jane] });
  assert.deepEqual(planned(rows, { perDay: 9 }).list, [one, two, jane, sam]);
  // By the source, not the address: one that GitHub found has its usual place.
  assert.deepEqual(planned([r(jane, "is-a-dev"), r(ali, "github")], { perDay: 1 }).list, [ali]);
  // Confirmed by the owner: listed at once, also when the day has no room.
  assert.deepEqual(planned([r(one, "github"), r(jane, "is-a-dev", OWNER)], { perDay: 0 }).list, [jane]);
  // One site from both: it has the other source's place, and is still listed at its home page.
  const [home, about] = ["https://alexkim.dev/", "https://alexkim.dev/about"];
  assert.deepEqual(planned([r(home, "is-a-dev"), r(about, "github"), r(two, "hn")], { perDay: 1 }), { list: [home], added: [home], duplicates: [about] });
});

test("listing plan: a site without a person's name is called by its domain, not its whole address", () => {
  const p = planDiscoveryAdditions({ approved: [{ key: "1", url: "https://www.s1.dev/me", name: null, decidedBy: OWNER }], additions: [], excluded: [], feed: [] });
  assert.deepEqual(p.added, [{ name: "s1.dev", url: "https://www.s1.dev/me", source: DISCOVERY_SOURCE }]);
});

test("listing plan: each site is listed once, at its home page when that was cleared too", () => {
  const r = (url, decidedBy = RULE_ACTOR) => ({ key: url, url, name: null, decidedBy });
  const [home, about, en] = ["https://alexkim.dev/", "https://alexkim.dev/about", "https://alexkim.dev/en"];
  // Several addresses of one site cleared: the nearest to its home page is listed, whichever was found first,
  for (const rows of [[r(home), r(about)], [r(about), r(home)]]) assert.deepEqual(planned(rows), { list: [home], added: [home], duplicates: [about] });
  for (const rows of [[home, about], [about, home]]) assert.deepEqual(planned(rows.map((u) => r(u, OWNER))), { list: [home], added: [home], behind: [about] });
  assert.deepEqual(planned([r(about), r(en)]), { list: [about], added: [about], duplicates: [en] });
  // the owner's confirmation before the rule's, and at the place of the one found first, when the day has room for one.
  assert.deepEqual(planned([r(home), r(about, OWNER)]), { list: [about], added: [about], duplicates: [home] });
  assert.deepEqual(planned([r(about), r("https://sam.dev/"), r(home)], { perDay: 1 }), { list: [home], added: [home], duplicates: [about] });
  assert.deepEqual(planned([r(about), r(home)], { perDay: 0 }), {});
  // Listed at another address while it waited, on either file: a duplicate, or waiting when the owner confirmed it. At the same address it is that listing.
  for (const files of [{ feed: [{ url: home }] }, { additions: [{ url: home }] }]) {
    assert.deepEqual(planned([r(about), r(en, OWNER)], files), { duplicates: [about], behind: [en] });
    assert.deepEqual(planned([r(home)], files), { list: [home] });
  }
  // Projects of one GitHub account are sites of their own, and /index.html is the home page.
  const [root, one, two, inside] = ["https://alex.github.io/", "https://alex.github.io/one", "https://alex.github.io/two", "https://alex.github.io/one/docs"];
  assert.deepEqual(planned([r(two), r(inside)], { feed: [{ url: one }] }), { list: [two], added: [two], duplicates: [inside] });
  assert.deepEqual(planned([r(root)], { feed: [{ url: `${root}index.html` }] }), { list: [root] });
  // A link page's address is one person's, never the whole platform's.
  assert.deepEqual(planned([r("https://linktr.ee/ann", OWNER)], { feed: [{ url: "https://linktr.ee/bob" }], excluded: [{ url: "https://linktr.ee/cy", kind: "owner_request" }] }), { list: ["https://linktr.ee/ann"], added: ["https://linktr.ee/ann"] });
  // A duplicate uses no place in the day's pace.
  assert.deepEqual(planned([r(home), r(about), r("https://sam.dev/")], { perDay: 2 }), { list: [home, "https://sam.dev/"], added: [home, "https://sam.dev/"], duplicates: [about] });
  // A listed row is not put back when the list has the site at another address.
  assert.deepEqual(planned([], { listed: [r(home)], feed: [{ url: about }] }), {});
});

test("listing plan: a site taken off stays off, unless the owner confirmed another address of it", () => {
  const r = (url, decidedBy = RULE_ACTOR) => ({ key: url, url, name: null, decidedBy });
  const [home, about] = ["https://alexkim.dev/", "https://alexkim.dev/about"];
  // Taken off at another address while it waited: what the rule cleared stays off, either way round,
  assert.deepEqual(planned([r(about)], { excluded: [{ url: home }] }), { excluded: [about] });
  assert.deepEqual(planned([r(home)], { excluded: [{ url: about }] }), { excluded: [home] });
  // also when a third address of it is on the list: the reason kept is that it was taken off.
  assert.deepEqual(planned([r(about)], { feed: [{ url: home }], excluded: [{ url: "https://alexkim.dev/en" }] }), { excluded: [about] });
  // The owner's word for one address counts for that address, as when a person's main page takes the place of one of its pages,
  assert.deepEqual(planned([r(home, OWNER)], { excluded: [{ url: about, kind: "not_portfolio" }] }), { list: [home], added: [home] });
  // also while the entry of the page taken off is still in additions.json: that entry is not on the list,
  assert.deepEqual(planned([r(home, OWNER)], { additions: [{ url: about }], excluded: [{ url: about, kind: "dead" }] }), { list: [home], added: [home] });
  // but not at the address that was taken off, however it is spelled, nor when its person asked for the site to be taken off.
  assert.deepEqual(planned([r(home, OWNER)], { excluded: [{ url: "https://www.alexkim.dev/index.html" }] }), { excluded: [home] });
  assert.deepEqual(planned([r(home, OWNER)], { excluded: [{ url: about, kind: "owner_request" }] }), { excluded: [home] });
  // The address the list has stays that listing when another page was taken off; taken off itself, it is off.
  assert.deepEqual(planned([r(home)], { feed: [{ url: home }], excluded: [{ url: about }] }), { list: [home] });
  assert.deepEqual(planned([r(home)], { additions: [{ url: home }], excluded: [{ url: home }] }), { excluded: [home] });
  // A listed row whose entry went missing follows the same rule as the owner's word.
  assert.deepEqual(planned([], { listed: [r(home)], excluded: [{ url: about, kind: "not_portfolio" }] }), { added: [home] });
  for (const e of [{ url: home, kind: "not_portfolio" }, { url: about, kind: "owner_request" }]) assert.deepEqual(planned([], { listed: [r(home)], excluded: [e] }), {});
});

test("listing: another address of a listed site is dropped as a duplicate and stops waiting", async () => {
  const db = await freshDb();
  await pending(db, ["https://alexkim.dev/", "https://alexkim.dev/about", "https://sam.dev/"].map((url) => ({ url })));
  await route(db, { now: NOW });
  const dir = dataDir({ additions: [] });
  const r = await listDiscovered(db, { dataDir: dir, now: NOW, perDay: 1 });
  assert.deepEqual([r.listed, r.added, r.duplicates, r.excluded, r.waiting], [1, 1, 1, 0, 1]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "additions.json"), "utf8")).map((a) => a.url), ["https://alexkim.dev/"]);
  const about = await seen(db, "https://alexkim.dev/about");
  assert.deepEqual([about.status, about.reason], ["dropped", "duplicate"]);
});

test("listing: an address the owner confirmed waits until the site's other address has left the list", async () => {
  const [home, work] = ["https://alexkim.dev/", "https://alexkim.dev/work"];
  const db = await freshDb();
  await pending(db, [{ url: home }]);
  await settle(db, [{ key: seenKey(home), status: "approved", decidedBy: OWNER }], { now: NOW });
  // The owner takes the other one off in the same sitting; the list has it until the next export.
  const dir = dataDir({ feed: [{ name: "Alex Kim", url: work }], additions: [{ name: "Alex Kim", url: work }] });
  const first = await listDiscovered(db, { dataDir: dir, now: NOW });
  assert.deepEqual([first.listed, first.duplicates, first.waiting, first.behind, (await seen(db, home)).status], [0, 0, 1, 1, "approved"]);
  fs.writeFileSync(path.join(dir, "feed.json"), "[]");
  fs.writeFileSync(path.join(dir, "excluded.json"), JSON.stringify([{ url: work, kind: "not_portfolio" }]));
  const next = await listDiscovered(db, { dataDir: dir, now: NEXT_DAY });
  assert.deepEqual([next.listed, next.added, next.waiting, next.behind, (await seen(db, home)).status], [1, 1, 0, 0, "listed"]);
});

test("listing: at most the day's pace, oldest first; the next day carries on; files are written before rows are marked", async () => {
  const db = await freshDb();
  await pending(db, [1, 2, 3, 4, 5].map((n) => ({ url: `https://s${n}.dev/` })));
  await route(db, { now: NOW });
  const dir = dataDir({ excluded: [{ url: "https://s5.dev/", kind: "not_portfolio" }] });
  const dry = await listDiscovered(db, { dataDir: dir, now: NOW, perDay: 2, dryRun: true });
  assert.equal(dry.listed, 2);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "additions.json"), "utf8")).length, 0, "a dry run writes nothing");
  const first = await listDiscovered(db, { dataDir: dir, now: NOW, perDay: 2 });
  assert.deepEqual([first.listed, first.added, first.waiting, first.excluded], [2, 2, 2, 1]);
  const again = await listDiscovered(db, { dataDir: dir, now: new Date(NOW.getTime() + 3600_000), perDay: 2 });
  assert.equal(again.listed, 0, "the day's pace is used up");
  const next = await listDiscovered(db, { dataDir: dir, now: NEXT_DAY, perDay: 2 });
  assert.equal(next.listed, 2);
  const additions = JSON.parse(fs.readFileSync(path.join(dir, "additions.json"), "utf8"));
  assert.deepEqual(additions.map((a) => a.url), ["https://s1.dev/", "https://s2.dev/", "https://s3.dev/", "https://s4.dev/"]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "feed.json"), "utf8")).length, 5);
  const listed = (await db.execute("SELECT url, listed_at FROM discovery_sites WHERE status = 'listed' ORDER BY url")).rows;
  assert.deepEqual(listed.map((r) => [r.url, r.listed_at]), [
    ["https://s1.dev/", NOW.toISOString()],
    ["https://s2.dev/", NOW.toISOString()],
    ["https://s3.dev/", NEXT_DAY.toISOString()],
    ["https://s4.dev/", NEXT_DAY.toISOString()],
  ]);
  assert.equal((await seen(db, "https://s5.dev/")).reason, "excluded");
});

test("listing: an is-a.dev name found first waits while other sources fill the day, and is listed when a place is left", async () => {
  const db = await freshDb();
  const [jane, one, two] = ["https://jane.is-a.dev/", "https://one.dev/", "https://two.dev/"];
  await pending(db, [one, two].map((url) => ({ url })));
  await pending(db, [{ url: jane }]);
  await db.execute({ sql: "UPDATE discovery_sites SET source = 'is-a-dev', first_seen = '2026-12-01T00:00:00.000Z' WHERE id = ?", args: [BigInt(seenKey(jane))] });
  await route(db, { now: NOW });
  const dir = dataDir();
  const status = async () => Promise.all([jane, one, two].map(async (u) => (await seen(db, u)).status));
  assert.equal((await listDiscovered(db, { dataDir: dir, now: NOW, perDay: 2 })).waiting, 1);
  assert.deepEqual(await status(), ["approved", "listed", "listed"]);
  assert.equal((await listDiscovered(db, { dataDir: dir, now: NEXT_DAY, perDay: 2 })).listed, 1);
  assert.deepEqual(await status(), ["listed", "listed", "listed"]);
});

test("listing paused: the rule's sites wait as approved, and the owner's confirmations are still listed", async () => {
  assert.equal(AUTO_LISTING, false);
  const db = await freshDb();
  await pending(db, [1, 2].map((n) => ({ url: `https://s${n}.dev/` })));
  await route(db, { now: NOW });
  await db.execute({ sql: "UPDATE discovery_sites SET decided_by = 'admin:owner' WHERE id = ?", args: [BigInt(seenKey("https://s2.dev/"))] });
  const dir = dataDir();
  const r = await listDiscovered(db, { dataDir: dir, now: NOW });
  assert.deepEqual([r.listed, r.waiting], [1, 1]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "additions.json"), "utf8")).map((a) => a.url), ["https://s2.dev/"]);
  assert.equal((await seen(db, "https://s1.dev/")).status, "approved");
});

test("a site listed as an added one stays listed when the owner answers discovery's older row on it later", async () => {
  const db = await freshDb();
  const url = "https://danareyes.dev/";
  const ask = async (batch) => {
    const args = [batch, url, NOW.toISOString()];
    return (await db.execute({ sql: "INSERT INTO status_reviews (batch, url, grp, current, proposed, agreed, verdicts, created_at) VALUES (?, ?, 'x', 'unlisted', 'relist', 0, '{}', ?) RETURNING id", args })).rows[0].id;
  };
  const say = async (id, now) => assert.equal((await decideReviews(db, { ids: [Number(id)], action: "confirm", actor: "admin:owner", onFeed: () => true, now }))[0].ok, true);
  const listed = { url, name: "Dana Reyes" };
  await db.execute({ sql: "INSERT INTO portfolios (url, name, status, added_at) VALUES (?, ?, 'live', ?)", args: [url, listed.name, NOW.toISOString()] });
  const takenOff = async () => planReviewAdditions({ relists: await confirmedRelists(db), additions: [{ ...listed, source: "review" }], excluded: [], feed: [listed] }).withdrawn;
  const [found, added] = [await ask(DISCOVERY_BATCH), await ask("added")];
  await say(added, NOW);
  assert.deepEqual(await takenOff(), [], "listed");
  await say(found, NEXT_DAY);
  assert.deepEqual(await takenOff(), [], "still listed");
});

test("the review page's words for a discovery row: Add to the list, or Leave it off", () => {
  const r = { proposed: "relist", group: "discovery_unsure", current: "unlisted" };
  assert.equal(outcomeOf(r).label, "Add to the list");
  assert.equal(declineOf(r).label, "Leave it off");
  assert.match(hintOf(r), /^Add to the list: on the list after the next daily sync/);
  assert.equal(bulkWords([r, r]).button, "Confirm 2: add these sites to the list");
  assert.ok(GROUPS.discovery_unsure && GROUPS.discovery_trial);
});

// ---------------------------------------------------------------- the trial's report and cleanup

test("trial report: trial against regular by field, with scores, tiers, votes, win rate and dead or taken off", async () => {
  assert.deepEqual(spread([3, 1, 2, null, 4]), { min: 1, p25: 2, median: 3, p75: 3, max: 4 });
  assert.equal(spread([]), null);
  assert.equal(isGone({ health: "down" }), true);
  assert.equal(isGone({ status: "live", delisted: false }), false);
  const db = await freshDb();
  const sites = [
    ["https://dev1.dev/", null, null, 70, "A", 10, 6, 10, "live", null],
    ["https://dev2.dev/", null, null, 50, "B", 4, 1, 4, "dead", null],
    ["https://vid1.video/", TRIAL, '["field:video","work-link"]', 40, "C", 2, 1, 2, "live", "2026-12-20T00:00:00Z"],
  ];
  for (const [url, trial, rules, points, tier, votes, wins, faceoffs, status, delisted] of sites) {
    await addFound(db, [{ url, source: "hn" }], { now: NOW });
    await db.execute({ sql: "UPDATE discovery_sites SET status = 'listed', trial = ?, trial_rules = ? WHERE url = ?", args: [trial, rules, url] });
    await db.execute({ sql: "INSERT INTO portfolios (url, name, status, delisted_at) VALUES (?, ?, ?, ?)", args: [url, url, status, delisted] });
    await db.execute({ sql: "INSERT INTO tier_ratings (url, mu, sigma, rating, bucket, points, tier, votes, wins, faceoffs) VALUES (?, 25, 8, 0, 0, ?, ?, ?, ?, ?)", args: [url, points, tier, votes, wins, faceoffs] });
  }
  const rows = compare(await listedSites(db));
  const regular = rows.find((r) => r.group === "regular");
  const video = rows.find((r) => r.group === "trial" && r.field === "video");
  assert.deepEqual([regular.count, regular.votes, regular.winRate, regular.gone, regular.tiers], [2, 14, 7 / 14, 1, { A: 1, B: 1 }]);
  assert.deepEqual([video.count, video.score.median, video.winRate, video.goneRate], [1, 40, 0.5, 1]);
  assert.match(markdown(rows), /\| trial \| video \| 1 \| 40 \/ 40 \/ 40 \| C 1 \| 2 \| 50% \| 1 \(100%\) \|/);
});

test("trial cleanup: a dry run first; then listed sites leave through the review queue's removal (with Undo), the rest are held; --restore reverses both", async () => {
  const db = await freshDb();
  const mk = async (url, status, rules, onSite) => {
    await addFound(db, [{ url, source: "hn" }], { now: NOW });
    await db.execute({ sql: "UPDATE discovery_sites SET status = ?, trial = ?, trial_rules = ? WHERE url = ?", args: [status, rules ? TRIAL : null, rules ? JSON.stringify(rules) : null, url] });
    if (onSite) await db.execute({ sql: "INSERT INTO portfolios (url, name, status) VALUES (?, ?, 'live')", args: [url, url] });
  };
  await mk("https://vid.video/", "listed", ["field:video"], true);
  await mk("https://new.video/", "listed", ["field:video"], false);
  await mk("https://ds.dev/", "listed", ["field:design"], true);
  await mk("https://wait.video/", "approved", ["field:video"], false);
  await mk("https://ask.video/", "review", ["field:video"], false);
  await mk("https://dev.dev/", "listed", null, true);
  await db.execute({
    sql: `INSERT INTO status_reviews (batch, url, grp, current, proposed, agreed, reason, off_list, verdicts, signals, created_at)
          VALUES (?, 'https://ask.video/', 'discovery_unsure', 'unlisted', 'relist', 0, 'x', 1, '{}', '{}', ?)`,
    args: [DISCOVERY_BATCH, NOW.toISOString()],
  });
  assert.deepEqual(
    Object.fromEntries(Object.entries(planCleanup([{ status: "listed", onSite: true }, { status: "held" }])).map(([k, v]) => [k, v.length])),
    { remove: 1, hold: 0, notOnSiteYet: 0, undo: 0, release: 0, untouched: 1 }
  );
  // Dry run: counts, nothing changed.
  const dry = await cleanupTrial(db, { field: "video", now: NOW });
  assert.deepEqual(dry.counts, { remove: 1, hold: 2, notOnSiteYet: 1, undo: 0, release: 0, untouched: 0 });
  assert.equal(Number((await db.execute({ sql: "SELECT COUNT(*) AS n FROM status_reviews WHERE batch = ?", args: [CLEANUP_BATCH] })).rows[0].n), 0);
  assert.equal((await seen(db, "https://wait.video/")).status, "approved");
  // --write, video only: the design site and the regular site are untouched.
  const done = await cleanupTrial(db, { field: "video", write: true, now: NOW });
  assert.deepEqual(done.results.map((r) => r.ok), [true]);
  const removal = (await db.execute({ sql: "SELECT url, grp, proposed, status, decided_by FROM status_reviews WHERE batch = ?", args: [CLEANUP_BATCH] })).rows;
  assert.deepEqual(removal.map((r) => [r.url, r.grp, r.proposed, r.status]), [["https://vid.video/", "discovery_trial", "remove", "auto_applied"]]);
  const vid = (await db.execute("SELECT health FROM portfolios WHERE url = 'https://vid.video/'")).rows[0];
  assert.equal(vid.health, "down", "off the list through the same path as the owner's Take off");
  assert.equal((await db.execute("SELECT health FROM portfolios WHERE url = 'https://ds.dev/'")).rows[0].health, null);
  assert.equal((await db.execute("SELECT COUNT(*) AS n FROM portfolios")).rows[0].n, 3, "never a hard delete");
  assert.equal((await seen(db, "https://wait.video/")).status, "held");
  assert.equal((await seen(db, "https://ask.video/")).status, "held");
  assert.equal((await db.execute("SELECT status FROM status_reviews WHERE url = 'https://ask.video/'")).rows[0].status, "closed");
  // Run again: nothing new to remove.
  assert.equal((await cleanupTrial(db, { field: "video", write: true, now: NOW })).results.length, 0);
  // --restore: the removal is undone, held rows are cleared again.
  const back = await cleanupTrial(db, { field: "video", restore: true, write: true, now: NEXT_DAY });
  assert.deepEqual(back.results.map((r) => r.ok), [true]);
  assert.notEqual((await db.execute("SELECT health FROM portfolios WHERE url = 'https://vid.video/'")).rows[0].health, "down");
  assert.equal((await seen(db, "https://wait.video/")).status, "approved");
});
