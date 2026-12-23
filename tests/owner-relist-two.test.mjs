// Two sites the owner removed on 2026-11-13 (their captures were blocked) and
// relisted on 2026-11-29 after both read as real portfolios: www.abhishekg.com.np
// and dheerajgupta.netlify.app. No review row backs the ruling (both rows were
// "review" rows the owner rejected), so the ruling lives in the data files:
// off data/excluded.json, and www.abhishekg.com.np (not on the community list)
// in data/additions.json with source "owner_relist", a source the daily relist
// step (pipeline/review-additions.mjs) leaves alone. The daily sync must keep
// such a site listed and never remove it again. The sync's part is checked on
// lists of its own; the data files are checked for the ruling only, which a
// site that later stops working, or whose owner asks to leave, does not break.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { buildFeed } from "../pipeline/build-feed.mjs";
import { planReviewAdditions } from "../pipeline/review-additions.mjs";
import { listKey } from "../pipeline/list-key.mjs";

const read = (f) => JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "..", "data", f), "utf8"));
const urlOf = (e) => (typeof e === "string" ? e : e.url);
const has = (list, url) => list.some((e) => listKey(urlOf(e)) === listKey(url));

// Ours (not on the community list), and one the community list has.
const OURS = "https://www.relisted-ours.example";
const THEIRS = "https://relisted-theirs.example";
const REVIEW = "https://review-only.example";
const additions = [
  { name: "Ann Ours", url: OURS, source: "owner_relist" },
  { name: "Rae Review", url: REVIEW, source: "review" },
];
const excluded = [{ url: "https://gone.example", name: "Gone", removed: "2026-11-13", kind: "dead", reason: "The domain no longer resolves" }];

test("data: nothing puts the two relisted sites back under the ruling the owner lifted, and Abhishek is one of our own additions", () => {
  const list = read("excluded.json");
  for (const url of ["https://www.abhishekg.com.np", "https://dheerajgupta.netlify.app"]) {
    const entry = list.find((e) => listKey(urlOf(e)) === listKey(url));
    assert.ok(!entry || ["dead", "owner_request"].includes(entry.kind), `${url}: ${JSON.stringify(entry)}`);
  }
  const mine = read("additions.json").find((a) => listKey(a.url) === listKey("https://www.abhishekg.com.np"));
  assert.equal(mine?.source, "owner_relist");
});

test("the daily rebuild lists both, one from the community list and one from our additions", () => {
  const entries = [{ name: "Theo Theirs", url: `${THEIRS}/#` }];
  const r = buildFeed({ entries, excluded, additions, current: [], today: "2026-11-30" });
  assert.equal(has(r.feed, THEIRS), true);
  assert.equal(has(r.feed, OURS), true);
  // Dropped from the community list later, it still stays (nothing excludes it).
  const later = buildFeed({ entries: [], excluded, additions, current: r.feed, today: "2026-12-01" });
  assert.equal(has(later.feed, THEIRS), true);
  assert.equal(has(later.feed, OURS), true);
});

test("the daily relist step neither withdraws nor re-excludes them, with or without review rows", () => {
  const base = { additions, excluded, feed: [{ name: "Ann Ours", url: OURS }, { name: "Theo Theirs", url: THEIRS }, { name: "Rae Review", url: REVIEW }] };
  for (const extra of [{ relists: [] }, { relists: [{ url: "https://example.dev", name: "Example", decidedAt: "2026-11-29T00:00:00Z" }] }]) {
    const plan = planReviewAdditions({ ...base, ...extra });
    // A "review" entry whose relist row is gone is withdrawn; an "owner_relist" one never is.
    assert.equal(has(plan.withdrawn, REVIEW), true);
    assert.equal(has(plan.withdrawn, OURS), false);
    assert.equal(has(plan.additions, OURS), true);
    assert.equal(has(plan.feed, OURS), true);
    assert.equal(has(plan.feed, THEIRS), true);
    assert.equal(has(plan.excluded, OURS) || has(plan.excluded, THEIRS), false);
  }
});
