// Tests take their sites from tests/helpers/sites.mjs, so the nightly change
// to data/*.json never breaks one that has nothing to do with it: the sites it
// hands out are ordinary, no two files share one, and no test reads the live
// list on its own.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import feed from "../data/feed.json" with { type: "json" };
import { PAGES_SITE_OF, SITES_OF, hasPlainTagline, isOrdinary, listedPagesSite, listedSites } from "./helpers/sites.mjs";

const all = (list) => [...Object.keys(SITES_OF).flatMap((t) => listedSites(t, list)), ...PAGES_SITE_OF.map((t) => listedPagesSite(t, list))].map((s) => s.url);

test("every test file gets its own ordinary sites, from the list in any order", () => {
  const long = { name: "Someone With A Remarkably Long Name Indeed", url: "https://a.dev/portfolio/?ref=list#home" };
  for (const list of [feed, [...feed].reverse(), feed.flatMap((p) => [long, p])]) {
    const urls = all(list);
    assert.equal(new Set(urls).size, urls.length, "no site twice");
    for (const t of Object.keys(SITES_OF)) assert.ok(listedSites(t, list).every(isOrdinary), t);
    assert.ok(listedSites("profile-next-e2e", list).every(hasPlainTagline));
  }
  assert.throws(() => listedSites("undo-ui", feed.slice(0, 50)), /cut short/);
  assert.throws(() => listedSites("a-new-test"), /add a-new-test/);
});

test("only the tests of the data itself read the live data files", () => {
  // These check the files' own rules, or need the exclusions the site was built with.
  const allowed = ["community-removal", "excluded-recheck", "listed-sites", "owner-relist-two", "ownership-e2e", "sticky-spelling"];
  const reads = /(from|import\(|URL\()\s*"\.\.\/data\/\w+\.json"|"data",\s*("\w+\.json"|f\b)/;
  const dir = import.meta.dirname;
  const found = fs.readdirSync(dir).filter((f) => f.endsWith(".test.mjs") && reads.test(fs.readFileSync(path.join(dir, f), "utf8")));
  assert.deepEqual(found.map((f) => f.replace(".test.mjs", "")).filter((f) => !allowed.includes(f)), [], "take sites from tests/helpers/sites.mjs");
});
