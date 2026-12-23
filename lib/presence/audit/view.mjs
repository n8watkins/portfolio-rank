// @ts-check
// What the pages are given of an audit. Decided here and nowhere else:
//
//   the owner    their running audit's steps as they happen, their latest
//                result (without the model's bill and the raw step log), what
//                changed since the audit before, and their history of scores
//   anyone else  on a public profile, the overall score only when the owner
//                ticked "show my presence score", and each surface's score
//                only when they ticked "show a score per surface"
//                (publicScoreView). Never a finding, a reason, a piece of
//                evidence or a picture.
import { SURFACES } from "./criteria.mjs";

/** @typedef {import("./types").AuditResult} AuditResult */
/** @typedef {import("./types").SurfaceId} SurfaceId */

/** The result as the owner's page uses it: no step log, no bill, and a check without its raw evidence. */
export function ownerResult(/** @type {AuditResult} */ r) {
  return {
    version: r.version,
    auditedAt: r.auditedAt,
    overall: { score: r.overall.score, surfacesRead: r.overall.surfacesRead, surfacesTotal: r.overall.surfacesTotal },
    headline: r.headline,
    ...(r.notice ? { notice: r.notice } : {}),
    surfaces: Object.fromEntries(
      Object.values(r.surfaces).map((s) => [
        s.id,
        {
          id: s.id,
          status: s.status,
          score: s.score,
          ...(s.potentialScore != null ? { potentialScore: s.potentialScore } : {}),
          ...(s.advice?.length ? { advice: s.advice } : {}),
          ...(s.caveats?.length ? { caveats: s.caveats } : {}),
          source: s.source,
          summary: s.summary,
          checks: s.checks.map((c) => ({ id: c.id, by: c.by, criterion: c.criterion, status: c.status, note: c.note })),
          counts: s.counts,
          ...(s.needs ? { needs: s.needs } : {}),
          ...(s.error ? { error: s.error } : {}),
        },
      ])
    ),
    fixes: r.fixes,
    alsoWorthDoing: r.alsoWorthDoing,
    critic: { ran: r.critic.ran, kept: r.critic.kept, rewritten: r.critic.rewritten, removed: r.critic.removed.length },
    caveats: r.caveats,
  };
}

/**
 * What changed between the audit before and this one: the scores then, and
 * the fixes from then that this audit confirms (every check the fix was to
 * turn to a pass is a pass now). Null when there is no audit before.
 * @param {AuditResult | null | undefined} latest
 * @param {{ result: AuditResult | null, score: number | null, surfaces: Partial<Record<SurfaceId, number | null>> | null, finishedAt: string | null } | null | undefined} previous
 */
export function auditChanges(latest, previous) {
  if (!latest || !previous || previous.score == null) return null;
  /** @type {Map<string, string>} */
  const now = new Map();
  for (const s of Object.values(latest.surfaces)) for (const c of s.checks) now.set(c.id, c.status);
  const before = previous.result ? [...previous.result.fixes, ...previous.result.alsoWorthDoing] : [];
  const verified = before
    .filter((f) => f.resolves.length > 0 && f.resolves.every((id) => now.get(id) === "pass"))
    .map((f) => ({ id: f.id, title: f.title, surface: f.surface }));
  /** @type {Partial<Record<SurfaceId, { before: number | null, now: number | null }>>} */
  const surfaces = {};
  for (const id of SURFACES) {
    const was = previous.surfaces?.[id] ?? null;
    const is = latest.surfaces[id]?.status === "read" ? latest.surfaces[id].score : null;
    if (was != null || is != null) surfaces[id] = { before: was, now: is };
  }
  return { auditedAt: previous.finishedAt, score: { before: previous.score, now: latest.overall.score }, surfaces, verified };
}

/**
 * A running audit as the page narrates it: the steps so far, and each
 * surface's state (waiting, looking now, read with its score, failed), how
 * long it has been going and how long ago its runner last gave a sign of life.
 * @param {import("./jobs.mjs").AuditRow} row
 * @param {import("./types").ProgressStep[]} steps
 * @param {{ now?: number }} [options]
 */
export function runningView(row, steps, { now = Date.now() } = {}) {
  /** @type {Partial<Record<SurfaceId, { state: "waiting" | "looking" | "read" | "failed", score: number | null }>>} */
  const surfaces = {};
  for (const stage of row.plan) if (stage !== "critic") surfaces[stage] = { state: "waiting", score: null };
  for (const step of steps) {
    if (step.stage === "critic" || step.job || !surfaces[step.stage]) continue;
    if (step.kind === "surface_done") surfaces[step.stage] = { state: step.score == null && /could not be read/.test(step.log ?? "") ? "failed" : "read", score: step.score ?? null };
    else if (surfaces[step.stage]?.state === "waiting") surfaces[step.stage] = { state: "looking", score: null };
  }
  return {
    id: row.id,
    startedAt: row.startedAt ?? row.createdAt,
    // From the moment they pressed the button, as spans: the browser's clock may be wrong.
    elapsedMs: Math.max(0, now - Date.parse(row.createdAt)),
    quietMs: Math.max(0, now - Date.parse(row.heartbeatAt ?? row.createdAt)),
    stage: row.stage,
    plan: row.plan,
    capture: row.capture?.status ?? "none",
    steps: steps.map((s) => ({ seq: s.seq, stage: s.stage, kind: s.kind, by: s.by, ...(s.narration ? { narration: s.narration } : {}), ...(s.question ? { question: s.question } : {}), ...(s.log ? { log: s.log } : {}), ...(s.shot ? { shot: s.shot } : {}) })),
    surfaces,
  };
}

/**
 * What a public profile shows of its owner's audit, or null for nothing.
 * @param {{ publicScore: boolean, publicSurfaces: boolean }} choices the owner's two ticks
 * @param {{ score: number | null, surfaces: Partial<Record<SurfaceId, number | null>>, auditedAt: string } | null | undefined} scores the latest finished audit's scores
 */
export function publicScoreView(choices, scores) {
  if (!scores || scores.score == null) return null;
  if (!choices?.publicScore && !choices?.publicSurfaces) return null;
  /** @type {{ auditedAt: string, score?: number, surfaces?: { id: SurfaceId, score: number }[] }} */
  const out = { auditedAt: scores.auditedAt };
  if (choices.publicScore) out.score = scores.score;
  if (choices.publicSurfaces) {
    out.surfaces = SURFACES.filter((id) => typeof scores.surfaces?.[id] === "number").map((id) => ({ id, score: /** @type {number} */ (scores.surfaces[id]) }));
  }
  return out;
}
