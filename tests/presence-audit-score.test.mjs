// The presence audit's arithmetic (lib/presence/audit/score.mjs,
// docs/PRESENCE-AUDIT.md): a surface's score from its checklist, the overall
// score with surfaces missing, what a fix is worth, and the order of fixes.
// Every expected number here is worked out by hand in the comment beside it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CRITERIA, HIRING_PULL, SURFACES, aiKeys, checkId, criterionOf, hiringPull } from "../lib/presence/audit/criteria.mjs";
import { EFFORT_COST, SURFACE_WEIGHTS, blankChecks, claimsOn, countStatuses, expectedGain, hiringGain, makeCheck, overallScore, rankFindings, shareCheck, statusOfShare, surfaceScore } from "../lib/presence/audit/score.mjs";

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
  // github now: (3*0 + 2*0.5 + 1*1) / 6 = 33.3. With profile_basics passed: (0 + 2 + 1) / 6 = 50. Gain 16.7.
  // Overall it is 20 of the 50 points of weight that were read: 16.7 * 20 / 50 = 6.7.
  const gain = expectedGain(["github.profile_basics"], { github, site });
  assert.deepEqual(gain.bySurface, { github: 17 });
  assert.equal(gain.overall, 6.7);
  // A check we could not judge promises nothing.
  assert.deepEqual(expectedGain(["github.same_story"], { github, site }), { bySurface: {}, overall: 0 });
  // A check that already passes, or one that is not there, adds nothing.
  assert.equal(expectedGain(["github.activity", "resume.links"], { github, site }).overall, 0);
  // Two surfaces at once: site.links passed adds 2/3 = 66.7 to the site; github.readmes passed adds 3/6 = 50 to GitHub.
  // Overall: 66.7 * 30 / 50 + 50 * 20 / 50 = 40 + 20 = 60.
  const both = expectedGain(["site.links", "github.readmes"], { github, site });
  assert.deepEqual(both.bySurface, { github: 50, site: 67 });
  assert.equal(both.overall, 60);
});

test("a check that several fixes claim is shared out among them, so the gains add up to the check and no more", () => {
  const github = [makeCheck("github", "readmes", "fail"), makeCheck("github", "profile_basics", "fail"), makeCheck("github", "activity", "pass")];
  const five = [1, 2, 3, 4, 5].map((n) => draft(`readme-${n}`, "5min", ["github.readmes"]));
  assert.deepEqual(claimsOn([...five, draft("bio", "5min", ["github.profile_basics", "github.profile_basics"])]), { "github.readmes": 5, "github.profile_basics": 1 });
  // GitHub alone: readmes is 3 of 6 points of weight = 50 of 100, so each of the five gets 10. The bio is 2 of 6 = 33.3.
  const ranked = rankFindings([...five, draft("bio", "5min", ["github.profile_basics"])], { github });
  assert.deepEqual(ranked.map((f) => [f.id, f.overallGain]), [["bio", 33.3], ...five.map((f) => [f.id, 10])]);
  assert.equal(five.length * 10, 50, "together they are worth the one check");
});

test("the fixes start with what changes a hiring decision most, not with what is quick", () => {
  const all = (surface, open) => CRITERIA[surface].map((c) => makeCheck(surface, c.key, open.includes(c.key) ? "fail" : "pass"));
  const checks = { site: all("site", ["first_project_depth", "best_work_first", "meta", "links"]), github: all("github", ["profile_basics", "readmes"]), photo: all("photo", ["framing"]) };
  const ranked = rankFindings(
    [
      draft("crop", "5min", ["photo.framing"]),
      draft("tags", "5min", ["site.meta"]),
      draft("projects-up", "1hour", ["site.first_project_depth", "site.best_work_first"]),
      draft("dead-link", "5min", ["site.links"]),
      draft("bio", "5min", ["github.profile_basics"]),
      draft("readme-a", "5min", ["github.readmes"]),
      draft("readme-b", "5min", ["github.readmes"]),
      draft("nothing", "5min", []),
      draft("also-nothing", "5min", [], "a title that sorts first"),
    ],
    checks
  );
  // Weights: site 30, GitHub 20, photo 15 of 65 read, so the site is 46.2 of 100, GitHub 30.8, the photo 23.1.
  // The site's checks weigh 29 together, GitHub's 12, the photo's 12. Points overall, and what orders them: the pull (HIRING_PULL), all of it lacking, over the time.
  //   projects-up  (2 + 3) / 29 * 46.2 = 8;      2 for the main check + half of 3, over 1.25 = 2.8
  //   bio          2 / 12 * 30.8 = 5.1;          2
  //   dead-link    2 / 29 * 46.2 = 3.2;          2, a tie the bigger gain settles
  //   readme-a     3 / 12 * 30.8 = 7.7, shared: 3.8;  1
  //   crop         2 / 12 * 23.1 = 3.8;          0.5
  //   readme-b     as readme-a: 3.8;             1, halved by readme-a = 0.5, a tie with the crop and the same gain, so by title
  //   tags         1 / 29 * 46.2 = 1.6;          0.5
  assert.deepEqual(ranked.map((f) => f.id), ["projects-up", "bio", "dead-link", "readme-a", "crop", "readme-b", "tags", "also-nothing", "nothing"]);
  assert.deepEqual(ranked.map((f) => f.overallGain), [8, 5.1, 3.2, 3.8, 3.8, 3.8, 1.6, 0, 0]);
  assert.deepEqual(ranked[1].expectedGain, { github: 17 });

  // Between two equals the quick one wins, and time never does more than that.
  assert.deepEqual(EFFORT_COST, { "5min": 1, "1hour": 1.25, weekend: 1.6 });
  assert.deepEqual(rankFindings([draft("slow", "weekend", ["github.readmes"]), draft("fast", "5min", ["github.readmes"])], checks).map((f) => f.id), ["fast", "slow"]);
  // A check id that does not exist is dropped, and the order does not depend on the order they were written in.
  const again = rankFindings([draft("nothing", "5min", []), draft("dead-link", "5min", ["site.links"]), draft("bio", "5min", ["github.profile_basics", "github.made_up"])], checks);
  assert.deepEqual(again.map((f) => [f.id, f.resolves]), [["bio", ["github.profile_basics"]], ["dead-link", ["site.links"]], ["nothing", []]]);
});

test("a fix is placed by the check it is mainly about: the first counts whole, the others half", () => {
  const lacking = new Map([["site.five_second", 0.5], ["site.primary_action", 1], ["photo.framing", 1], ["photo.light", 1]]);
  assert.equal(hiringGain(["site.five_second"], lacking), 1.5, "3 for the first screen, half of it lacking");
  assert.equal(hiringGain(["site.primary_action", "site.five_second"], lacking), 2.75, "2 + half of 1.5");
  assert.equal(hiringGain(["photo.framing", "photo.light"], lacking), 0.75);
  assert.equal(hiringGain(["site.five_second"], lacking, { "site.five_second": 1 }), 0.75, "a fix further up is about the same check");
  assert.equal(hiringGain(["github.readmes"], lacking), 0, "a check that passes, or could not be judged");

  // The button's fix also helps the first screen. That takes nothing away from the fix that is about the first screen.
  const all = (surface, open) => CRITERIA[surface].map((c) => makeCheck(surface, c.key, open.includes(c.key) ? "fail" : "pass"));
  const checks = { site: all("site", ["five_second", "primary_action", "voice"]), photo: all("photo", ["framing", "light", "background", "expression_fit"]) };
  const ranked = rankFindings(
    [draft("crop", "5min", ["photo.framing", "photo.light", "photo.background", "photo.expression_fit"]), draft("voice", "5min", ["site.voice"]), draft("button", "5min", ["site.primary_action", "site.five_second"]), draft("role", "5min", ["site.five_second"])],
    checks
  );
  // button 2 + 1.5 = 3.5, role 3, crop 0.5 + 3 x 0.25 = 1.25, voice 1. The photo's few checks weigh far more in its score: that plays no part.
  assert.deepEqual(ranked.map((f) => f.id), ["button", "role", "crop", "voice"]);
});

test("the pull table names real checks only, and what it does not name counts once", () => {
  for (const [id, pull] of Object.entries(HIRING_PULL)) {
    assert.ok(criterionOf(id), `${id} is a check`);
    assert.ok([3, 2, 0.5].includes(pull), id);
  }
  assert.equal(hiringPull("github.readmes"), 1);
});
