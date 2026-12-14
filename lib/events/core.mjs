// The measurement events (docs/COMMERCIALIZATION_PRD.md "Instrumentation";
// the table is lib/events/schema.mjs). Plain JavaScript, so the routes, the
// Worker's nightly retention (pipeline/retention.mjs), the owner's report
// (scripts/events-report.mjs) and the tests share it.
//
// What a row may hold is decided here and nowhere else:
//   - every identifier (account, tab session, portfolio, the event id itself)
//     is a keyed hash (HMAC-SHA256 with AUTH_SECRET), never the raw value: no
//     address, no account id, no token reaches the table;
//   - every other text value comes from a closed list below (stage, reason,
//     source, device, traffic); a value off the list is stored as "other" by
//     the server and refused from the browser (lib/events/intake.mjs);
//   - assertClean() checks the finished row against all of it before any
//     insert, so a later change that lets free text through fails loudly
//     (tests/events.test.mjs).
//
// Completion events are idempotent by event id: the id is the event's name
// and a keyed hash of what makes it one event (a vote's row id, a claim's id,
// a recheck's lease time), and the insert ignores an id it already has.
// Recording never throws: a failure is logged and the action it describes
// goes on as if nothing happened.
import { createHmac } from "node:crypto";
import { siteKeyOf } from "../grader/url.mjs";
import { EVENT_COLUMNS } from "./schema.mjs";

/** Days an event is kept (pipeline/retention.mjs): a year, so a cohort can be followed for months and compared a year on. */
export const EVENT_DAYS = 365;

/** The longest duration stored (a day); anything longer is not a duration worth keeping. */
export const MAX_DURATION_MS = 24 * 60 * 60 * 1000;

export const DEVICES = ["mobile", "tablet", "desktop", "unknown"];
export const SOURCES = ["direct", "search", "social", "referral", "email", "internal", "unknown"];
export const TRAFFIC = ["human", "bot", "internal"];

/** The home page's ways in (components/home, data-entry): which one a visitor used. */
export const ENTRIES = ["faceoff", "leaderboard", "top_ten", "recent", "live", "play", "potd", "about", "polls", "showcase", "other"];

/** Why an /add failed (app/api/add: lib/tools/exists.mjs's reasons, the caps, the checks' own failure). */
export const GRADE_FAIL_REASONS = ["unreachable", "not_ok", "not_html", "empty", "parked", "redirects_away", "redirect_loop", "add_limit", "daily_limit", "error", "other"];

/** The code checks a recheck can show fixed (pipeline/rubric.mjs codeChecks). */
export const FIX_CHECKS = ["resume", "github", "contact", "project_links", "own_domain", "fresh_footer", "original", "other"];

/** How a claim was proven (lib/games/claims.mjs, app/api/owner/*). */
export const CLAIM_METHODS = ["github_pages", "file", "meta", "github_link", "manual", "other"];

/**
 * Every event, what its stage and reason may be, and whether the browser may
 * send it (app/api/events). The rest are recorded by the server, where it
 * already sees the action. Not here: reason_submitted (the face-off has no
 * reason to give: nothing to measure yet) and the builder's and revenue
 * events (those features don't exist).
 * @type {Record<string, { client?: boolean, stages?: string[], clientStages?: string[], reasons?: string[] }>}
 */
export const EVENTS = {
  // Arrival.
  homepage_view: { client: true },
  entry_selected: { client: true, stages: ENTRIES },
  signup_completed: { stages: ["github", "email"] },
  // The existing site: /add's checks are the measurement a visitor starts.
  grade_started: { stages: ["add"] },
  grade_completed: { stages: ["add"] },
  grade_failed: { stages: ["add"], reasons: GRADE_FAIL_REASONS },
  portfolio_claimed: { stages: CLAIM_METHODS },
  fix_prompt_copied: { client: true },
  portfolio_rechecked: {},
  fix_verified: { reasons: FIX_CHECKS },
  report_shared: { client: true, stages: ["download", "email", "link"], clientStages: ["link"] },
  // Votes.
  battle_completed: { stages: ["official", "practice"] },
};

export const EVENT_NAMES = Object.keys(EVENTS);

const ID = /^[a-z_]+:[A-Za-z0-9_-]{22}$/;
const HASH = /^[A-Za-z0-9_-]{22}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** Whether events are recorded: on unless EVENTS_ENABLED is "false" (they hold nothing personal). */
export const eventsEnabled = (env = globalThis.process?.env) => !/^false$/i.test(String(env?.EVENTS_ENABLED ?? ""));

/** A keyed hash of `value` for `scope`: the database never stores who, which tab or which site. */
export function keyedHash(scope, value, secret = globalThis.process?.env?.AUTH_SECRET ?? "") {
  return createHmac("sha256", String(secret)).update(`events-${scope}\n${value}`).digest("base64url").slice(0, 22);
}

/** The device class a User-Agent names; `mobileHint` is the sec-ch-ua-mobile header ("?1" on a phone). */
export function deviceOf(ua, mobileHint) {
  const s = String(ua ?? "");
  // The browser's own hint wins: a phone's Chrome can send a User-Agent reduced to "Android" alone.
  if (mobileHint === "?1") return "mobile";
  if (/iPad|Tablet|PlayBook|Silk|Android(?!.*Mobile)/i.test(s)) return "tablet";
  if (/Mobi|iPhone|iPod|Android|Windows Phone/i.test(s)) return "mobile";
  if (/^Mozilla\//.test(s)) return "desktop";
  return "unknown";
}

const BOT_UA = /bot\b|bot\/|crawl|spider|slurp|archiver|headless|lighthouse|pagespeed|facebookexternalhit|embedly|quora link|whatsapp|curl\/|wget|python|httpx|aiohttp|node-fetch|undici|axios|go-http|java\/|okhttp|playwright|puppeteer|phantomjs|selenium|monitor|uptime|pingdom/i;

/** The site's own scheduled checks and scripts (scripts/smoke.mjs, the Worker's jobs) name themselves. */
const OWN_UA = /portfolio-?rank/i;

/**
 * Whose traffic this is: "internal" for the site's own checks and the owner's
 * account, "bot" for crawlers, scripts and headless browsers (anything that
 * isn't a browser's Mozilla/ string), else "human". Kept apart, never mixed.
 * No User-Agent at all (null or undefined, not "") means no request of the
 * person's is behind the event (the owner confirming someone's claim, say):
 * it is that person's, so "human", on an "unknown" device.
 */
export function trafficOf({ ua, internal = false } = {}) {
  if (internal) return "internal";
  if (ua == null) return "human";
  const s = String(ua);
  if (OWN_UA.test(s)) return "internal";
  if (!/^Mozilla\//.test(s) || BOT_UA.test(s)) return "bot";
  return "human";
}

export class EventError extends Error {
  constructor(code) {
    super(`event refused: ${code}`);
    this.code = code;
  }
}

/** A value from `list`, or "other" when it has one and the value is off it (server events), else an error. */
function fromList(value, list, code, { strict }) {
  if (value == null || value === "") return null;
  if (list.includes(value)) return value;
  if (!strict && list.includes("other")) return "other";
  throw new EventError(code);
}

/**
 * The row for one event, every value checked (see the top of this file).
 * `key` is what makes it one event (parts joined and hashed into the id);
 * `actor`, `session` and `site` are raw and are hashed here. `strict` (the
 * browser's events): a stage or reason off its list is refused, not stored as
 * "other".
 * @param {{ name: string, key: (string|number)[], at?: Date, actor?: string|null, session?: string|null, site?: string|null,
 *   ua?: string|null, mobileHint?: string|null, source?: string|null, stage?: string|null, reason?: string|null,
 *   durationMs?: number|null, rubric?: number|null, internal?: boolean }} e
 * @param {{ secret?: string, strict?: boolean }} [o]
 */
export function buildEvent(e, { secret, strict = false } = {}) {
  const spec = EVENTS[e?.name];
  if (!spec) throw new EventError("bad_name");
  if (!Array.isArray(e.key) || !e.key.length || !e.key.every((p) => typeof p === "string" || typeof p === "number")) throw new EventError("bad_key");
  // An event with stages always names one (which entry, which proof, which kind of vote); one without has none.
  const stages = strict && spec.clientStages ? spec.clientStages : spec.stages;
  if (!stages && e.stage != null) throw new EventError("bad_stage");
  const stage = stages ? fromList(e.stage, stages, "bad_stage", { strict }) : null;
  if (stages && !stage) throw new EventError("bad_stage");
  // A reason only where the event has a list of them: why a grade failed, which check a fix passed.
  if (!spec.reasons && e.reason != null) throw new EventError("bad_reason");
  const reason = spec.reasons ? fromList(e.reason, spec.reasons, "bad_reason", { strict }) : null;
  if (e.name === "fix_verified" && !reason) throw new EventError("bad_reason");
  const source = e.source == null ? null : fromList(e.source, SOURCES, "bad_source", { strict });
  let duration = null;
  if (e.durationMs != null) {
    const d = Number(e.durationMs);
    if (!Number.isFinite(d) || d < 0) throw new EventError("bad_duration");
    duration = Math.min(Math.round(d), MAX_DURATION_MS);
  }
  let rubric = null;
  if (e.rubric != null) {
    rubric = Number(e.rubric);
    if (!Number.isInteger(rubric) || rubric < 1 || rubric > 999) throw new EventError("bad_rubric");
  }
  let site = null;
  if (e.site != null && e.site !== "") {
    try {
      site = keyedHash("site", siteKeyOf(String(e.site)), secret);
    } catch {
      throw new EventError("bad_site");
    }
  }
  const at = e.at instanceof Date ? e.at : new Date();
  const row = {
    id: `${e.name}:${keyedHash("id", [e.name, ...e.key].join("\n"), secret)}`,
    name: e.name,
    at: at.toISOString(),
    actor: e.actor ? keyedHash("actor", String(e.actor), secret) : null,
    session: e.session ? keyedHash("session", String(e.session), secret) : null,
    site,
    device: deviceOf(e.ua, e.mobileHint),
    source,
    stage,
    reason,
    duration_ms: duration,
    rubric,
    traffic: trafficOf({ ua: e.ua, internal: e.internal }),
  };
  assertClean(row);
  return row;
}

/**
 * Throws unless `row` is exactly an events row with nothing in it but hashes,
 * codes from the lists above, numbers and the time: the last guard before the
 * table, whatever built the row.
 */
export function assertClean(row) {
  const keys = Object.keys(row ?? {});
  if (keys.length !== EVENT_COLUMNS.length || !EVENT_COLUMNS.every((c) => keys.includes(c))) throw new EventError("unclean");
  const ok =
    ID.test(row.id) &&
    row.id.startsWith(`${row.name}:`) &&
    EVENTS[row.name] !== undefined &&
    ISO.test(row.at) &&
    [row.actor, row.session, row.site].every((v) => v === null || HASH.test(v)) &&
    DEVICES.includes(row.device) &&
    (row.source === null || SOURCES.includes(row.source)) &&
    (row.stage === null || (EVENTS[row.name].stages ?? []).includes(row.stage)) &&
    (row.reason === null || (EVENTS[row.name].reasons ?? []).includes(row.reason)) &&
    (row.duration_ms === null || (Number.isInteger(row.duration_ms) && row.duration_ms >= 0 && row.duration_ms <= MAX_DURATION_MS)) &&
    (row.rubric === null || Number.isInteger(row.rubric)) &&
    TRAFFIC.includes(row.traffic);
  if (!ok) throw new EventError("unclean");
}

/**
 * Inserts a built row once: true when it is new, false when the event was
 * already recorded (the same id). Throws on a database error; recordEvent
 * below is the one that never does.
 */
export async function insertEvent(db, row) {
  assertClean(row);
  const res = await db.execute({
    sql: `INSERT INTO events (${EVENT_COLUMNS.join(", ")}) VALUES (${EVENT_COLUMNS.map(() => "?").join(", ")}) ON CONFLICT(id) DO NOTHING`,
    args: EVENT_COLUMNS.map((c) => row[c]),
  });
  return res.rowsAffected > 0;
}

/**
 * Builds and records one event; never throws. Returns { recorded } (false
 * for a repeat or when events are off) or { error }.
 * @param {*} db
 * @param {Parameters<typeof buildEvent>[0]} e
 * @param {{ secret?: string, strict?: boolean, env?: Record<string, string|undefined>, log?: (fields: object) => void }} [o]
 */
export async function recordEvent(db, e, { secret, strict = false, env, log = (f) => console.log(JSON.stringify(f)) } = {}) {
  if (!eventsEnabled(env)) return { recorded: false, off: true };
  try {
    return { recorded: await insertEvent(db, buildEvent(e, { secret, strict })) };
  } catch (err) {
    const error = err instanceof EventError ? err.code : String(err?.message ?? err).slice(0, 200);
    log({ event: "events.record_failed", name: String(e?.name ?? "").slice(0, 40), error });
    return { recorded: false, error };
  }
}

/** Deletes events older than EVENT_DAYS (the nightly retention). Returns how many. */
export async function pruneEvents(db, { now = new Date(), days = EVENT_DAYS } = {}) {
  const before = new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
  return (await db.execute({ sql: "DELETE FROM events WHERE at < ?", args: [before] })).rowsAffected;
}
