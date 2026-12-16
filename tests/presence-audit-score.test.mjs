// The presence audit's arithmetic (lib/presence/audit/score.mjs,
// docs/PRESENCE-AUDIT.md): a surface's score from its checklist, the overall
// score with surfaces missing, what a fix is worth, and the order of fixes.
// Every expected number here is worked out by hand in the comment beside it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CRITERIA, SURFACES, aiKeys, checkId, criterionOf } from "../lib/presence/audit/criteria.mjs";
import { EFFORT_COST, SURFACE_WEIGHTS, blankChecks, countStatuses, expectedGain, makeCheck, overallScore, rankFindings, shareCheck, statusOfShare, surfaceScore } from "../lib/presence/audit/score.mjs";

const draft = (id, effort, resolves, title = id) => ({ id, surface: resolves[0]?.split(".")[0] ?? "site", title, evidence: [], whyItMatters: "", peerComparison: { measured: false, text: "" }, fix: "", copyText: null, effort, thenEffort: null, resolves });

test("the criteria table: every surface has criteria, ids are unique, weights are 1 to 3", () => {
  const ids = new Set();
  for (const s of SURFACES) {
    assert.ok(CRITERIA[s].length >= 3, s);
    assert.ok(aiKeys(s).length >= 2, `${s} has judgment calls`);
    assert.ok(CRITERIA[s].some((c) => c.by === "code"), `${s} has something code measures`);
    for (const c of CRITERIA[s]) {
      assert.ok([1, 2, 3].includes(c.weight), `${s}.${c.key} weight`);
      assert.ok(!ids.has(checkId(s, c.key)));
      ids.add(checkId(s, c.key));
      assert.equal(criterionOf(checkId(s, c.key)), c);
    }
  }
  assert.equal(criterionOf("site.nope"), null);
  assert.equal(Object.values(SURFACE_WEIGHTS).reduce((a, b) => a + b, 0), 100, "the surface weights are shares of 100");
  assert.deepEqual(Object.keys(SURFACE_WEIGHTS).sort(), [...SURFACES].sort());
});

test("a check's value: pass 1, fail 0, partial a half or its measured share, the rest nothing", () => {
  assert.equal(makeCheck("site", "https", "pass").value, 1);
  assert.equal(makeCheck("site", "https", "fail").value, 0);
  assert.equal(makeCheck("site", "https", "partial").value, 0.5);
  assert.equal(makeCheck("site", "https", "partial", { value: 0.8 }).value, 0.8);
  assert.equal(makeCheck("site", "https", "partial", { value: 7 }).value, 0.5, "a share outside 0 to 1 is not believed");
  assert.equal(makeCheck("site", "https", "pass", { value: 0.2 }).value, 1, "a pass is a pass");
  assert.equal(makeCheck("site", "https", "unsure").value, null);
  assert.equal(makeCheck("site", "https", "not_checked", { value: 1 }).value, null);
  assert.throws(() => makeCheck("site", "nope", "pass"), /no criterion/);
  const c = makeCheck("github", "pin_metadata", "partial");
  assert.deepEqual([c.id, c.surface, c.by, c.weight], ["github.pin_metadata", "github", "code", 2]);
  assert.equal(makeCheck("photo", "same_image", "pass", { by: "ai" }).by, "ai");

  assert.deepEqual([statusOfShare(1), statusOfShare(0), statusOfShare(0.4), statusOfShare(1.4), statusOfShare(-1)], ["pass", "fail", "partial", "pass", "fail"]);
  const half = shareCheck("github", "pin_metadata", 3 / 6);
  assert.deepEqual([half.status, half.value], ["partial", 0.5]);
  assert.deepEqual([shareCheck("github", "pin_metadata", 6 / 6).status, shareCheck("github", "pin_metadata", 0).status], ["pass", "fail"]);
});

test("a surface's score is the weighted share of its checks passed, leaving out what could not be judged", () => {
  // together: one_story (3) pass, same_identity (3) fail, cross_links (2) partial 0.5
  // = (3*1 + 3*0 + 2*0.5) / 8 = 4/8 = 50
  const together = [makeCheck("together", "one_story", "pass"), makeCheck("together", "same_identity", "fail"), makeCheck("together", "cross_links", "partial")];
  assert.equal(surfaceScore(together), 50);
  // An unsure check is left out of both sides: (3*1 + 2*0.5) / 5 = 80
  assert.equal(surfaceScore([together[0], makeCheck("together", "same_identity", "unsure"), together[2]]), 80);
  assert.equal(surfaceScore([together[0], makeCheck("together", "same_identity", "not_checked"), together[2]]), 80);
  // A measured share counts as measured: (3*1 + 3*0 + 2*0.75) / 8 = 56.25 -> 56
  assert.equal(surfaceScore([together[0], together[1], shareCheck("together", "cross_links", 0.75)]), 56);
  assert.equal(surfaceScore(blankChecks("site")), null, "nothing judged, no score");
  assert.equal(surfaceScore([]), null);
  assert.deepEqual(countStatuses([...together, makeCheck("site", "https", "unsure")]), { pass: 1, partial: 1, fail: 1, unsure: 1, not_checked: 0 });
  assert.equal(blankChecks("resume").length, CRITERIA.resume.length);
});

test("the overall score is the weighted mean of the surfaces read; a missing surface is left out, not counted as zero", () => {
  // All six: (30*80 + 20*60 + 15*40 + 15*100 + 10*50 + 10*70) / 100 = 69
  const all = overallScore({ site: 80, github: 60, linkedin: 40, photo: 100, resume: 50, together: 70 });
  assert.equal(all.score, 69);
  assert.deepEqual([all.surfacesRead, all.surfacesTotal], [6, 6]);
  // Site and GitHub only: (30*80 + 20*60) / 50 = 72; their weights become 0.6 and 0.4.
  const two = overallScore({ site: 80, github: 60, linkedin: null });
  assert.equal(two.score, 72);
  assert.deepEqual(two.weights, { site: 0.6, github: 0.4 });
  assert.deepEqual([two.surfacesRead, two.surfacesTotal], [2, 6]);
  assert.match(two.formula, /Weighted mean of the surfaces read/);
  // A surface that was read and scored 0 does count.
  assert.equal(overallScore({ site: 80, github: 0 }).score, 48);
  const none = overallScore({});
  assert.deepEqual([none.score, none.surfacesRead], [null, 0]);
  // The audit of the owner by hand (site 78, GitHub 62, photo 55, together 60):
  // (30*78 + 20*62 + 15*55 + 10*60) / 75 = 5005 / 75 = 66.7 -> 67
  assert.equal(overallScore({ site: 78, github: 62, photo: 55, together: 60 }).score, 67);
});

test("what a fix is worth: the score with its checks passed, minus the score now", () => {
  const github = [makeCheck("github", "readmes", "fail"), makeCheck("github", "profile_basics", "partial"), makeCheck("github", "activity", "pass"), makeCheck("github", "same_story", "unsure")];
  const site = [makeCheck("site", "https", "pass"), makeCheck("site", "links", "fail")];
  // github now: (3*0 + 2*0.5 + 1*1) / 6 = 33. With profile_basics passed: (0 + 2 + 1) / 6 = 50. Gain 17.
  // site now: (1 + 0) / 3 = 33. Overall now: (30*33 + 20*33) / 50 = 33. After: (30*33 + 20*50) / 50 = 39.8. Gain 6.8.
  const gain = expectedGain(["github.profile_basics"], { github, site });
  assert.deepEqual(gain.bySurface, { github: 17 });
  assert.equal(gain.overall, 6.8);
  // A check we could not judge promises nothing.
  assert.deepEqual(expectedGain(["github.same_story"], { github, site }), { bySurface: {}, overall: 0 });
  // A check that already passes, or one that is not there, adds nothing.
  assert.equal(expectedGain(["github.activity", "resume.links"], { github, site }).overall, 0);
  // Two surfaces at once: site.links passed makes site 100 (+67); github readmes passed makes it (3 + 1 + 1) / 6 = 83 (+50).
  // Overall after: (30*100 + 20*83) / 50 = 93.2; now 33; gain 60.2.
  const both = expectedGain(["site.links", "github.readmes"], { github, site });
  assert.deepEqual(both.bySurface, { github: 50, site: 67 });
  assert.equal(both.overall, 60.2);
});

test("fixes are ordered by what they are worth for the time they take", () => {
  const github = [makeCheck("github", "readmes", "fail"), makeCheck("github", "profile_basics", "fail"), makeCheck("github", "activity", "pass")];
  const site = [makeCheck("site", "https", "pass"), makeCheck("site", "links", "fail")];
  const ranked = rankFindings(
    [
      draft("readmes", "weekend", ["github.readmes"]),
      draft("bio", "5min", ["github.profile_basics", "github.made_up"]),
      draft("link", "1hour", ["site.links"]),
      draft("nothing", "5min", []),
      draft("also-nothing", "5min", [], "a title that sorts first"),
    ],
    { github, site }
  );
  // github now 1/6 = 17, site now 33, overall (30*33 + 20*17) / 50 = 26.6
  // bio: github (2 + 1) / 6 = 50 -> overall 39.8, gain 13.2, per effort 13.2
  // link: site 100 -> overall 66.8, gain 40.2, per effort 13.4
  // readmes: github (3 + 1) / 6 = 67 -> overall 46.6, gain 20, per effort 2.2
  assert.deepEqual(ranked.map((f) => f.id), ["link", "bio", "readmes", "also-nothing", "nothing"]);
  assert.deepEqual(ranked.map((f) => f.overallGain), [40.2, 13.2, 20, 0, 0]);
  assert.deepEqual(ranked[1].resolves, ["github.profile_basics"], "a check id that does not exist is dropped");
  assert.deepEqual(ranked[1].expectedGain, { github: 33 });
  assert.deepEqual(EFFORT_COST, { "5min": 1, "1hour": 3, weekend: 9 });
  // The order does not depend on the order they were written in.
  const again = rankFindings([draft("nothing", "5min", []), draft("link", "1hour", ["site.links"]), draft("bio", "5min", ["github.profile_basics"])], { github, site });
  assert.deepEqual(again.map((f) => f.id), ["link", "bio", "nothing"]);
});
