// The log of what discovery decided on its own (owner, 2026-12-14): sites a rule cleared or
// dropped keep their address there for the owner to check later, even when the seen-set
// forgets it; the owner's own review decisions are not logged.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@libsql/client";
import { DISCOVERY_TABLES, addFound, drop, seenKey, settle } from "../lib/discovery/sites.mjs";
import { RULE_ACTOR } from "../pipeline/discovery/route.mjs";
import { decisionsIn } from "../scripts/discovery-decisions.mjs";

const NOW = new Date("2026-12-15T22:00:00Z");
const fresh = async () => {
  const db = createClient({ url: ":memory:" });
  await db.batch(DISCOVERY_TABLES, "write");
  return db;
};

test("a rule's listing and drops keep their address in the log; the owner's decisions are not logged", async () => {
  const db = await fresh();
  const urls = ["https://jane.dev/", "https://acme.example.org/", "https://gone.dev/", "https://owner-said-no.dev/"];
  await addFound(db, urls.map((url) => ({ url, source: "hn" })), { now: NOW });
  await settle(
    db,
    [
      { key: seenKey(urls[0]), status: "approved", decidedBy: RULE_ACTOR },
      { key: seenKey(urls[1]), status: "dropped", reason: "not_portfolio" },
      { key: seenKey(urls[2]), status: "dropped", reason: "dead" },
      { key: seenKey(urls[3]), status: "dropped", reason: "not_portfolio", decidedBy: "owner" },
    ],
    { now: NOW }
  );
  // The seen-set keeps a dropped site's address too, so a site seen again is not checked again.
  const kept = (await db.execute({ sql: "SELECT url, status FROM discovery_sites WHERE id = ?", args: [BigInt(seenKey(urls[1]))] })).rows[0];
  assert.deepEqual([kept.url, kept.status], [urls[1], "dropped"]);
  const out = await decisionsIn(db, { since: "2026-12-14" });
  assert.deepEqual(out.listed.map((r) => r.url), [urls[0]]);
  assert.deepEqual(out.dropped.map((r) => [r.url, r.reason]).sort(), [[urls[1], "not_portfolio"], [urls[2], "dead"]]);
  assert.deepEqual(out.byReason, { not_portfolio: 1, dead: 1 });
  assert.ok(!JSON.stringify(out).includes("owner-said-no"));
});

test("a site decided twice shows once, at its latest decision, and the window bounds the list", async () => {
  const db = await fresh();
  const url = "https://twice.dev/";
  await addFound(db, [{ url, source: "hn" }], { now: NOW });
  await settle(db, [{ key: seenKey(url), status: "dropped", reason: "dead" }], { now: NOW });
  await settle(db, [{ key: seenKey(url), status: "approved", decidedBy: RULE_ACTOR }], { now: new Date("2026-12-16T22:00:00Z") });
  const out = await decisionsIn(db, { since: "2026-12-14" });
  assert.equal(out.listed.length, 1);
  assert.equal(out.dropped.length, 0);
  assert.equal((await decisionsIn(db, { since: "2026-12-14", until: "2026-12-16" })).dropped.length, 1);
});

test("drop() logs too, and moves that are not decisions (found, review) are not logged", async () => {
  const db = await fresh();
  const urls = ["https://dropped-direct.dev/", "https://unsure.dev/"];
  await addFound(db, urls.map((url) => ({ url, source: "github" })), { now: NOW });
  await drop(db, { url: urls[0], reason: "not_portfolio", now: NOW });
  await settle(db, [{ key: seenKey(urls[1]), status: "review" }], { now: NOW });
  const out = await decisionsIn(db, { since: "2026-12-14" });
  assert.deepEqual(out.dropped.map((r) => r.url), [urls[0]]);
  assert.equal(out.listed.length, 0);
});
