// The retired visitor grader's addresses (lib/retired-grader.mjs) with the
// production switches from wrangler.jsonc: never a redirect into a 404, and
// /me stays the visitor's own page. tests/home-ui.test.mjs checks the same
// on the e2e build, where TOOLS_ENABLED is on.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { parseJsonc } from "../scripts/check-worker-exports.mjs";
import { RETIRED_GRADER_PATHS, retiredGraderRedirects, retiredGraderTarget } from "../lib/retired-grader.mjs";

const prodToolsOn = /^true$/i.test(String(parseJsonc(fs.readFileSync("wrangler.jsonc", "utf8")).vars.TOOLS_ENABLED));

test("with production switches (/add on since 2026-12-13), the old grader's addresses go to /add for good", () => {
  assert.equal(prodToolsOn, true, "production has /add on");
  assert.deepEqual(retiredGraderTarget(prodToolsOn), { destination: "/add", permanent: true });
  assert.deepEqual(
    retiredGraderRedirects(prodToolsOn),
    RETIRED_GRADER_PATHS.map((source) => ({ source, destination: "/add", permanent: true }))
  );
});

test("while /add is off, they go home, not to /add (a 404 then)", () => {
  assert.deepEqual(retiredGraderTarget(false), { destination: "/", permanent: false });
  for (const r of retiredGraderRedirects(false)) assert.equal(r.destination, "/");
});

test("once /add is on, they go there for good", () => {
  assert.deepEqual(retiredGraderTarget(true), { destination: "/add", permanent: true });
  for (const r of retiredGraderRedirects(true)) assert.equal(r.destination, "/add");
});

test("/me is not redirected: it stays the visitor's page, with no old-grade parts", () => {
  assert.ok(!RETIRED_GRADER_PATHS.includes("/me"));
  assert.doesNotMatch(fs.readFileSync("next.config.ts", "utf8"), /source: "\/me"/);
  const page = fs.readFileSync("app/me/page.tsx", "utf8");
  assert.doesNotMatch(page, /Queued|Regrade|grade_jobs|myPortfolio|on the AI grade alone|What Gemini saw/);
  const route = fs.readFileSync("app/grade/[id]/route.ts", "utf8");
  assert.match(route, /retiredGraderTarget\(toolsEnabled\(\)\)/, "an unknown report id follows the same rule");
});
