// What Settings says after "Delete my account" (lib/account-delete.mjs). The
// browser side, with a database that refuses, is in claim-account-e2e.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DELETE_WORDS, deleteOutcome } from "../lib/account-delete.mjs";

const said = (status, body) => ({ status, body });

test("a deleted account is never called not deleted", () => {
  assert.equal(deleteOutcome(said(200, { deleted: {}, signedOut: true })), "done");
  assert.equal(deleteOutcome(said(200, { deleted: {}, signedOut: false })), "still-in");
  // An answer whose body was cut off is still the route's yes.
  assert.equal(deleteOutcome(said(200, null)), "done");
  // Pressed again once the account is gone, whatever comes back.
  for (const again of [null, said(500, null), said(500, { error: "not_deleted" }), said(403, { error: "bad_origin" })]) assert.equal(deleteOutcome(again, "still-in"), "still-in");
  assert.equal(deleteOutcome(said(401, { error: "signin_required" }), "still-in"), "done", "the session had ended after all");
});

test("nothing was deleted: only when the route says so, and no press before it may have", () => {
  for (const [status, error] of [[403, "bad_origin"], [400, "confirm_mismatch"], [500, "not_deleted"]]) {
    assert.equal(deleteOutcome(said(status, { error })), "kept", error);
    assert.equal(deleteOutcome(said(status, { error }), "kept"), "kept", error);
    assert.equal(deleteOutcome(said(status, { error }), "unsure"), "unsure", `${error}, after a press that may have deleted it`);
  }
  for (const answer of [null, said(500, null), said(502, undefined), said(500, { error: "delete_unsure" }), said(429, { error: "slow_down" })]) assert.equal(deleteOutcome(answer), "unsure");
  // Signed out already: by the press before this one, perhaps, so it promises nothing.
  for (const before of [null, "kept", "unsure"]) assert.equal(deleteOutcome(said(401, { error: "signin_required" }), before), "ended");
  assert.deepEqual(Object.entries(DELETE_WORDS).filter(([, words]) => /nothing was deleted/i.test(words)).map(([outcome]) => outcome), ["kept"]);
});
