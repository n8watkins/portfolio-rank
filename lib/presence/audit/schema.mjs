// @ts-check
// The shapes the model must answer in (JSON Schema, sent as
// output_config.format) and the check that an answer has that shape. The API
// constrains the answer to the schema already; validate() is our own second
// look, so a refusal, a cut-off answer or a fallback model's stray field can
// never reach the score. Only the subset of JSON Schema that structured
// outputs accept is used: types, enum, anyOf, required on every property and
// additionalProperties false.
import { aiKeys } from "./criteria.mjs";

/** @typedef {Record<string, unknown>} Schema */

const str = { type: "string" };
const bool = { type: "boolean" };
const num = { type: "number" };
const int = { type: "integer" };
/** @param {Record<string, Schema>} properties */
const obj = (properties) => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });
const arr = (/** @type {Schema} */ items) => ({ type: "array", items });
const oneOf = (/** @type {string[]} */ values) => ({ type: "string", enum: values });
const orNull = (/** @type {Schema} */ s) => ({ anyOf: [s, { type: "null" }] });

export const EFFORTS = ["5min", "1hour", "weekend"];
export const AI_STATUSES = ["pass", "partial", "fail", "unsure"];
export const REMOVE_REASONS = ["generic", "wrong", "unkind", "unsupported", "duplicate"];
export const PHOTO_KINDS = ["photograph", "illustration", "logo_or_graphic", "not_a_person", "unsure"];

const EVIDENCE = obj({
  kind: oneOf(["quote", "screenshot", "measurement"]),
  source: str,
  text: str,
  region: orNull(obj({ x: num, y: num, w: num, h: num })),
});

const verdict = (/** @type {string[]} */ keys) =>
  obj({ criterion: oneOf(keys), status: oneOf(AI_STATUSES), note: str, evidence: arr(EVIDENCE) });

const finding = (/** @type {string[]} */ resolveIds) =>
  obj({
    title: str,
    evidence: arr(EVIDENCE),
    why_it_matters: str,
    peer: obj({ measured: bool, text: str }),
    fix: str,
    copy_text: orNull(str),
    effort: oneOf(EFFORTS),
    then_effort: orNull(oneOf(EFFORTS)),
    resolves: arr(resolveIds.length ? oneOf(resolveIds) : str),
  });

/**
 * A surface's answer: a verdict per AI criterion, the findings, a summary.
 * @param {import("./types").SurfaceId} surface
 * @param {{ resolveIds: string[], extra?: Record<string, Schema> }} opts `resolveIds` the check ids a finding may claim to fix
 */
export function surfaceSchema(surface, { resolveIds, extra = {} }) {
  return obj({ summary: str, verdicts: arr(verdict(aiKeys(surface))), findings: arr(finding(resolveIds)), caveats: arr(str), ...extra });
}

export const FIVE_SECOND_ANSWERS = ["yes", "partly", "no"];
const fiveSecondPart = obj({ answer: oneOf(FIVE_SECOND_ANSWERS), saw: str });
/** The five-second test in three answers; code turns them into the criterion's result (site.mjs fiveSecondCheck). */
export const SITE_EXTRA = { five_second: obj({ who: fiveSecondPart, what: fiveSecondPart, next: fiveSecondPart }) };

/** The photo answer: every picture judged on its own, then which are the same picture. */
export function photoSchema(/** @type {string[]} */ imageIds, /** @type {string[]} */ resolveIds) {
  const keys = aiKeys("photo");
  return obj({
    summary: str,
    photos: arr(obj({ id: oneOf(imageIds), kind: oneOf(PHOTO_KINDS), people: int, description: str, verdicts: arr(verdict(keys)) })),
    same_picture_groups: arr(arr(oneOf(imageIds))),
    advice: arr(obj({ picture: oneOf(imageIds), criterion: oneOf([...keys, "none"]), text: str })),
    verdict: str,
    findings: arr(finding(resolveIds)),
    caveats: arr(str),
  });
}

export const TOGETHER_EXTRA = {
  mismatches: arr(obj({ what: str, values: arr(obj({ where: str, value: str })) })),
};

/** The critic's answer: one decision for every finding, and the headline. */
export function criticSchema(/** @type {string[]} */ findingIds) {
  return obj({
    headline: str,
    decisions: arr(
      obj({
        id: findingIds.length ? oneOf(findingIds) : str,
        decision: oneOf(["keep", "rewrite", "remove"]),
        reason: oneOf(["none", ...REMOVE_REASONS]),
        note: str,
        rewrite: orNull(obj({ title: str, why_it_matters: str, fix: str, copy_text: orNull(str) })),
      })
    ),
    caveats: arr(str),
  });
}

const typeOf = (/** @type {unknown} */ v) =>
  v === null ? "null" : Array.isArray(v) ? "array" : typeof v === "number" ? (Number.isInteger(v) ? "integer" : "number") : typeof v;

/**
 * Why `value` does not fit `schema`: a list of "path: problem" lines, empty
 * when it fits.
 * @param {any} schema
 * @param {unknown} value
 * @param {string} [path]
 * @returns {string[]}
 */
export function validate(schema, value, path = "$") {
  if (Array.isArray(schema.anyOf)) {
    const tries = schema.anyOf.map((/** @type {any} */ s) => validate(s, value, path));
    return tries.some((/** @type {string[]} */ e) => !e.length) ? [] : [`${path}: matches none of the allowed shapes (${tries[0][0] ?? "?"})`];
  }
  const t = typeOf(value);
  const want = schema.type;
  if (want && !(t === want || (want === "number" && t === "integer"))) return [`${path}: expected ${want}, got ${t}`];
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) return [`${path}: ${JSON.stringify(value)} is not one of the allowed values`];
  if (want === "number" && !Number.isFinite(value)) return [`${path}: not a finite number`];
  /** @type {string[]} */
  const errors = [];
  if (want === "array" && schema.items) {
    /** @type {unknown[]} */ (value).forEach((v, i) => errors.push(...validate(schema.items, v, `${path}[${i}]`)));
  }
  if (want === "object") {
    const o = /** @type {Record<string, unknown>} */ (value);
    const props = schema.properties ?? {};
    for (const k of schema.required ?? []) if (!(k in o)) errors.push(`${path}.${k}: missing`);
    for (const [k, v] of Object.entries(o)) {
      if (props[k]) errors.push(...validate(props[k], v, `${path}.${k}`));
      else if (schema.additionalProperties === false) errors.push(`${path}.${k}: not an allowed field`);
    }
  }
  return errors;
}
