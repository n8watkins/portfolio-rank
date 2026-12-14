// Where the retired visitor grader's addresses lead (owner, 2026-12-13: /add
// is the one way to get a report). Never into a 404: while TOOLS_ENABLED is
// off, /add is a 404, so they go home instead, with a temporary redirect so
// browsers don't keep "/" once /add opens. /me is not one of them: it stays
// the visitor's own page (app/me/page.tsx).

/** The old grader's start page and its emailed report links. */
export const RETIRED_GRADER_PATHS = ["/grade", "/api/grade/link"];

/** Where a retired grader address with no site of its own goes, and whether that answer is permanent (308) or not (307). */
export function retiredGraderTarget(toolsOn) {
  return toolsOn ? { destination: "/add", permanent: true } : { destination: "/", permanent: false };
}

/** next.config.ts redirects() entries for RETIRED_GRADER_PATHS. */
export function retiredGraderRedirects(toolsOn) {
  return RETIRED_GRADER_PATHS.map((source) => ({ source, ...retiredGraderTarget(toolsOn) }));
}
