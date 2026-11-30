// Two sites the owner removed on 2026-11-13 (their captures were blocked) and
// relisted on 2026-11-29 after both read as real portfolios: www.abhishekg.com.np
// and dheerajgupta.netlify.app. No review row backs the ruling (both rows were
// "review" rows the owner rejected), so the ruling lives in the data files:
// off data/excluded.json, and www.abhishekg.com.np (not on the community list)
// in data/additions.json with source "owner_relist", a source the daily relist
// step (pipeline/review-additions.mjs) leaves alone. The daily sync must keep
// both listed and never remove them again.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { buildFeed } from "../pipeline/build-feed.mjs";
import { planReviewAdditions } from "../pipeline/review-additions.mjs";
import { excludedUrl } from "../pipeline/exclusions.mjs";
import { listKey } from "../pipeline/list-key.mjs";

const read = (f) => JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "..", "data", f), "utf8"));
const ABHISHEK = "https://www.abhishekg.com.np";
const DHEERAJ = "https://dheerajgupta.netlify.app";
const has = (list, url) => list.some((e) => listKey(typeof e === "string" ? e : e.url ?? excludedUrl(e)) === listKey(url));

test("the two relisted sites are off data/excluded.json and Abhishek is one of our own additions", () => {
  const excluded = read("excluded.json");
  assert.equal(has(excluded, ABHISHEK), false);
  assert.equal(has(excluded, DHEERAJ), false);
  const mine = read("additions.json").find((a) => listKey(a.url) === listKey(ABHISHEK));
  assert.equal(mine?.source, "owner_relist");
});

test("the daily rebuild lists both, Dheeraj from the community list and Abhishek from our additions", () => {
  const entries = [{ name: "Dheeraj Gupta", url: "https://dheerajgupta.netlify.app/#" }];
  const r = buildFeed({ entries, excluded: read("excluded.json"), additions: read("additions.json"), current: [], today: "2026-11-30" });
  assert.equal(has(r.feed, DHEERAJ), true);
  assert.equal(has(r.feed, ABHISHEK), true);
  // Dropped from the community list later, Dheeraj still stays (nothing excludes him).
  const later = buildFeed({ entries: [], excluded: read("excluded.json"), additions: read("additions.json"), current: r.feed, today: "2026-12-01" });
  assert.equal(has(later.feed, DHEERAJ), true);
  assert.equal(has(later.feed, ABHISHEK), true);
});

test("the daily relist step neither withdraws nor re-excludes them, with or without review rows", () => {
  const base = { additions: read("additions.json"), excluded: read("excluded.json"), feed: [{ name: "Abhishek Ghimire", url: ABHISHEK }, { name: "Dheeraj Gupta", url: DHEERAJ }] };
  for (const extra of [{ relists: [] }, { relists: [{ url: "https://example.dev", name: "Example", decidedAt: "2026-11-29T00:00:00Z" }] }]) {
    const plan = planReviewAdditions({ ...base, ...extra });
    // With no relist rows the step withdraws our own "review" entries (a test double of an empty table); never these.
    assert.equal(has(plan.withdrawn, ABHISHEK), false);
    assert.equal(has(plan.additions, ABHISHEK), true);
    assert.equal(has(plan.feed, ABHISHEK), true);
    assert.equal(has(plan.feed, DHEERAJ), true);
    assert.equal(has(plan.excluded, ABHISHEK) || has(plan.excluded, DHEERAJ), false);
  }
});
