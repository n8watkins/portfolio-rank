// @ts-check
// A recorded audit, played back: for the end-to-end tests, which must never
// call the model or leave the machine (tests/presence-audit-e2e.test.mjs).
// Node only, and reachable only where test stand-ins are allowed
// (./service.ts, lib/test-mode.mjs).
//
// A fixture is a folder:
//   state.json      the engine's state as a real audit left it after its last
//                   stage (every surface's draft, the critic's decisions, the
//                   progress steps, the model calls as billed)
//   manifest.json   that audit's capture manifest (./artifacts.mjs), with each
//                   `key` a file name in files/
//   files/          the capture's pictures and pages
//
// replayStage stands in for the engine's runStage: it gives a stage's
// recorded steps back one at a time, then the state with that stage's
// recorded outcome in it. Everything around the engine runs for real: the
// job (./job.mjs), its rows, the capture store, the result.
//
// recordStage and recordCapture write such a folder from a live audit
// (PRESENCE_AUDIT_RECORD, set for a local run with the real key).
import fs from "node:fs";
import path from "node:path";
import { auditKey } from "../keys.mjs";
import { contentTypeOf } from "./artifacts.mjs";

/** @typedef {import("./types").AuditState} AuditState */

const read = (/** @type {string} */ file) => JSON.parse(fs.readFileSync(file, "utf8"));

/** Calls `visit` on every stored image and page of a manifest: anything with a `key`. */
function eachStored(/** @type {any} */ manifest, /** @type {(holder: any, field: string) => void} */ visit) {
  const m = manifest ?? {};
  const images = [m.site?.desktopTop, m.site?.phoneTop, ...(m.site?.desktopSections ?? []), ...(m.site?.phoneSections ?? []), ...(m.site?.portraits ?? []), ...(m.also ?? []).map((/** @type {any} */ a) => a.desktopTop)];
  for (const image of images) if (image?.key) visit(image, "key");
  if (m.site?.html) visit(m.site, "html");
  for (const a of m.also ?? []) if (a.html) visit(a, "html");
}

/**
 * A stand-in for run.mjs runStage that plays the fixture's stage back.
 * @param {string} dir the fixture folder
 * @param {{ stepMs?: number }} [options] how long each step takes, so a page has something to watch
 * @returns {typeof import("./run.mjs").runStage}
 */
export function replayStage(dir, { stepMs = 0 } = {}) {
  /** @type {AuditState} */
  const recorded = read(path.join(dir, "state.json"));
  return async (_input, prior, stage, deps) => {
    const now = deps.now ?? (() => new Date());
    /** @type {AuditState} */
    const state = { ...prior, done: prior.done.filter((s) => s !== stage), surfaces: { ...prior.surfaces }, steps: [...prior.steps], calls: [...prior.calls] };
    for (const step of recorded.steps.filter((s) => s.stage === stage && !s.job)) {
      const full = { ...step, seq: state.steps.length, at: now().toISOString() };
      state.steps.push(full);
      deps.onProgress?.(full);
      if (stepMs) await new Promise((r) => setTimeout(r, stepMs));
    }
    if (stage === "critic") state.critic = recorded.critic;
    else if (recorded.surfaces[stage]) state.surfaces[stage] = recorded.surfaces[stage];
    else state.surfaces[stage] = { id: stage, status: "failed", source: "", summary: "", checks: [], findings: [], facts: {}, corpus: [], imageIds: [], caveats: [], error: "The recorded audit has nothing for this part." };
    state.calls.push(...recorded.calls.filter((c) => c.stage === stage || String(c.stage).startsWith(`${stage}.`)));
    state.done.push(stage);
    return state;
  };
}

/**
 * Puts the fixture's capture in the store as the capture of audit `auditId`
 * and returns its manifest, as the capture job would have written it.
 * @param {string} dir
 * @param {import("./artifacts.mjs").FileStore} store
 * @param {{ env: string, auditId: string }} where
 */
export async function installCapture(dir, store, { env, auditId }) {
  const manifest = read(path.join(dir, "manifest.json"));
  /** @type {string[]} */
  const keys = [];
  /** @type {[any, string][]} */
  const stored = [];
  eachStored(manifest, (holder, field) => stored.push([holder, field]));
  for (const [holder, field] of stored) {
    const name = String(holder[field]);
    const key = auditKey(env, auditId, name);
    await store.put(key, new Uint8Array(fs.readFileSync(path.join(dir, "files", name))), contentTypeOf(key));
    holder[field] = key;
    keys.push(key);
  }
  return { ...manifest, keys };
}

/** Wraps a runStage so the state after every stage is written to `dir`/state.json. */
export function recordStage(/** @type {string} */ dir, /** @type {typeof import("./run.mjs").runStage} */ runStage) {
  return /** @type {typeof import("./run.mjs").runStage} */ (
    async (input, prior, stage, deps) => {
      const state = await runStage(input, prior, stage, deps);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify(state, null, 1));
      return state;
    }
  );
}

/** Writes an audit's capture into `dir` as manifest.json and files/. */
export async function recordCapture(/** @type {string} */ dir, /** @type {import("./artifacts.mjs").FileStore} */ store, /** @type {any} */ manifest) {
  if (!manifest) return;
  const copy = JSON.parse(JSON.stringify(manifest));
  fs.mkdirSync(path.join(dir, "files"), { recursive: true });
  /** @type {[any, string][]} */
  const stored = [];
  eachStored(copy, (holder, field) => stored.push([holder, field]));
  for (const [holder, field] of stored) {
    const key = String(holder[field]);
    const name = key.slice(key.lastIndexOf("/") + 1);
    const bytes = await store.get(key);
    if (bytes) fs.writeFileSync(path.join(dir, "files", name), bytes);
    holder[field] = name;
  }
  copy.keys = [];
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(copy, null, 1));
}
