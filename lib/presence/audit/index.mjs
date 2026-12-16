// @ts-check
// The presence audit: an honest read of how a person looks online (site,
// GitHub, photo, LinkedIn, resume, and all of them together), with a score
// per place, an overall score and a short ranked list of fixes.
// docs/PRESENCE-AUDIT.md is the map; types.ts is the data.
export { AUDIT_MODEL, API_KEY_NAME, PRICES, PresenceAiError, auditAiFromEnv, callCostUsd, createAuditAi, usageTotals } from "./ai.mjs";
export { CRITERIA, SURFACES, checkId, criterionOf } from "./criteria.mjs";
export { EFFORT_COST, MAX_TOP_FIXES, OVERALL_FORMULA, SURFACE_WEIGHTS, expectedGain, overallScore, rankFindings, surfaceScore } from "./score.mjs";
export { AUDIT_VERSION, NEEDS, STAGE_ORDER, createState, finishAudit, givenSurfaces, planAudit, runPresenceAudit, runStage, streamPresenceAudit } from "./run.mjs";
export { imageInfo } from "./image.mjs";
export { validate } from "./schema.mjs";
