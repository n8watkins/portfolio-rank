// A profile shows a change to its very next visitor: what its owner chose, the results of a
// re-check, whether the site works, and that it was added at all. Everything goes through
// the real routes and the real hourly job. What keeps a page is a stand-in: the edge
// (worker/edge-cache.ts) and the app's own copies (worker/app-cache.ts), in two data
// centers. Offline: a throwaway database, no server, no network (./helpers/kept-pages.mjs).
import { before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, HOUR, LISTED, MINUTE, SECOND, db, edge, holdPages, hourlyJob, logs, made, own, pass, post, purging, r2, settled, sites, start, visit } from "./helpers/kept-pages.mjs";

const [ann, ben, cho, dee, eli, fay, gus, hal, ida, jon, kim] = LISTED.map((p) => p.url);
const OWNER = "gh:1001";
const REPORT = "report: no title yet";

before(start);
beforeEach(() => logs.splice(0));

/** Visitors before the change, a minute ahead of it: every place a page is kept has one. */
async function visitorsBefore(url, expected) {
  assert.equal(await visit(url), expected, "the first visitor");
  assert.equal(await visit(url, { from: "Sydney", cookie: "pr_anon=1" }), expected, "a first visitor elsewhere");
  await pass(MINUTE);
}

/** Everyone from now on: the next visitor, those after them, here and elsewhere, and still six hours later. */
async function everyoneSees(url, expected) {
  assert.equal(await visit(url), expected, "the next visitor");
  assert.equal(await visit(url), expected, "the one after");
  assert.equal(await visit(url, { from: "Sydney" }), expected, "the next visitor elsewhere");
  for (const from of ["Paris", "Sydney"]) assert.equal(await visit(url, { from, cookie: "pr_anon=1" }), expected, `a visitor the edge does not answer, in ${from}`);
  await pass(6 * HOUR);
  assert.equal(await visit(url), expected, "a visitor six hours later");
  assert.equal(await visit(url, { cookie: "pr_anon=1" }), expected, "one the edge does not answer, six hours later");
}

test("an owner hides the report, then shows it again", async () => {
  await own(ann, OWNER);
  await visitorsBefore(ann, REPORT);
  await post("/api/owner/actions", { url: ann, action: "hide_grade" }, { as: OWNER });
  await everyoneSees(ann, "report hidden");

  await visitorsBefore(ann, "report hidden");
  await post("/api/owner/actions", { url: ann, action: "show_grade" }, { as: OWNER });
  await everyoneSees(ann, REPORT);
});

test("an owner removes the site, and the admin takes that back", async () => {
  await own(ben, OWNER);
  await post("/api/owner/actions", { url: ben, action: "remove", confirm: true }, { as: OWNER });
  await pass(24 * HOUR);
  await visitorsBefore(ben, REPORT);
  await hourlyJob();
  await everyoneSees(ben, "not found");

  await visitorsBefore(ben, "not found");
  await post("/api/admin/removals", { url: ben, action: "undo" }, { as: ADMIN });
  await everyoneSees(ben, REPORT);
});

test("a removal the owner cancels leaves the profile as it is", async () => {
  await own(cho, OWNER);
  await visitorsBefore(cho, REPORT);
  await post("/api/owner/actions", { url: cho, action: "remove", confirm: true }, { as: OWNER });
  await visitorsBefore(cho, REPORT);
  await post("/api/owner/actions", { url: cho, action: "cancel_remove" }, { as: OWNER });
  await pass(24 * HOUR);
  await hourlyJob();
  await everyoneSees(cho, REPORT);
});

test("an owner re-checks the site", async () => {
  await own(dee, OWNER);
  await visitorsBefore(dee, REPORT);
  sites.set(new URL(dee).hostname, "A new title");
  await post("/api/recheck", { url: dee }, { as: OWNER });
  await everyoneSees(dee, "report: A new title");
});

test("a site stops working, then works again", async () => {
  /** What the health check writes (pipeline/health.mjs): the site's state, and that its pages are to be brought in line. */
  const checked = (health, pending) =>
    db().batch(
      [
        { sql: "INSERT INTO portfolios (url, status, health) VALUES (?, 'live', ?) ON CONFLICT(url) DO UPDATE SET health = excluded.health", args: [eli, health] },
        { sql: "INSERT INTO health_marks (url, purge_pending) VALUES (?, ?) ON CONFLICT(url) DO UPDATE SET purge_pending = excluded.purge_pending", args: [eli, pending] },
      ],
      "write"
    );
  const pending = async () => Number((await db().execute({ sql: "SELECT purge_pending FROM health_marks WHERE url = ?", args: [eli] })).rows[0].purge_pending);

  await visitorsBefore(eli, REPORT);
  await checked("down", 1);
  await hourlyJob();
  await everyoneSees(eli, "not found");
  assert.equal(await pending(), 0, "one run is enough");

  await visitorsBefore(eli, "not found");
  await checked("live", 2);
  await hourlyJob();
  await everyoneSees(eli, REPORT);
  assert.equal(await pending(), 0, "one run is enough");
});

test("a site is added whose address answered not found a minute before, under any spelling", async () => {
  for (const asked of ["https://one.example/", "https://two.example", "https://www.three.example/", "http://four.example"]) {
    const host = new URL(asked).hostname.replace("www.", "");
    await visitorsBefore(asked, "not found");
    sites.set(host, `The portfolio at ${host}`);
    const { path } = await post("/api/add", { url: host });
    assert.equal(path, `/p/${encodeURIComponent(`https://${host}/`)}`);
    await everyoneSees(asked, `report: The portfolio at ${host}`);
    await everyoneSees(`https://${host}/`, `report: The portfolio at ${host}`);
  }
});

test("a page that was being made during the change makes way for a new one", async () => {
  /** A page that has read its data before the change and is ready only after it. */
  const during = async (change) => {
    const letGo = holdPages();
    const underWay = visit(fay);
    await settled();
    await change();
    letGo();
    await underWay;
    await pass(15 * SECOND);
  };
  await own(fay, OWNER);
  await during(() => post("/api/owner/actions", { url: fay, action: "hide_grade" }, { as: OWNER }));
  await everyoneSees(fay, "report hidden");

  await post("/api/owner/actions", { url: fay, action: "remove", confirm: true }, { as: OWNER });
  await pass(24 * HOUR);
  await during(hourlyJob);
  await everyoneSees(fay, "not found");
});

test("someone who looks in the middle of a purge does not bring the page from before back", async () => {
  await own(ida, OWNER);
  await visitorsBefore(ida, REPORT);
  purging.step = () => visit(ida);
  await post("/api/owner/actions", { url: ida, action: "hide_grade" }, { as: OWNER });
  purging.step = async () => {};
  await everyoneSees(ida, "report hidden");
});

test("a purge the edge or the app's store refuses is logged and tried again", async () => {
  await own(gus, OWNER);
  for (const [store, action, expected] of [[edge, "hide_grade", "report hidden"], [r2, "show_grade", REPORT]]) {
    await visit(gus);
    logs.splice(0);
    store.refuse = 1;
    await post("/api/owner/actions", { url: gus, action }, { as: OWNER });
    assert.equal(store.refuse, 0, "asked");
    assert.ok(logs.some((line) => line.event === "edge.purge_failed"), "logged");
    await pass(15 * SECOND);
    await everyoneSees(gus, expected);
  }
});

test("a removal whose purge is refused twice is purged by the next hourly job", async () => {
  for (const [store, url] of [[edge, jon], [r2, kim]]) {
    await own(url, OWNER);
    await post("/api/owner/actions", { url, action: "remove", confirm: true }, { as: OWNER });
    await pass(24 * HOUR);
    await visitorsBefore(url, REPORT);
    store.refuse = 2;
    await hourlyJob();
    await visit(url);
    await pass(HOUR);
    assert.equal(store.refuse, 0, "asked twice");
    await hourlyJob();
    await everyoneSees(url, "not found");
  }
});

test("with nothing changed, one page serves everyone for five minutes, and is then made again in the background", async () => {
  await visit(hal);
  const { pages } = made;
  const past = { cookie: "pr_anon=1" };
  for (const from of ["Paris", "Sydney", "Dallas"]) {
    await visit(hal, { from });
    await visit(hal, { from, ...past });
  }
  await pass(5 * MINUTE - SECOND);
  await visit(hal, past);
  assert.equal(made.pages, pages, "kept by the edge, and by the app for five minutes");
  await pass(2 * SECOND);
  await visit(hal, past);
  assert.equal(made.pages, pages + 1, "made again once it is older");
  await visit(hal, past);
  assert.equal(made.pages, pages + 1, "and kept again");
});
