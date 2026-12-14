// The browser's events (POST /api/events, app/api/events/route.ts): the few a
// server never sees happen, such as a home page view served from the cache
// or a prompt copied to the clipboard (lib/events/core.mjs EVENTS, client:
// true). Everything else is recorded where the server already does the work.
// Pure: the route passes the database, the request's facts and the rate
// limiter in, so tests/events.test.mjs drives it without a server.
//
// A request is refused, and nothing stored, unless it is exactly
//   { name, id, session, stage?, source?, site?, durationMs? }
// with name an event the browser may send, id and session random tokens of
// the browser's own (they are hashed before they are stored), stage and
// source from their lists, and site a page address (hashed too). The
// address of the page is never stored, nor anything else the body carries.
//
// Limits, before anything is written: CLIENT_LIMITS per tab session and per
// network an hour.
import { EVENTS, keyedHash, recordEvent } from "./core.mjs";
import { SESSION_ID } from "./source.mjs";

export const CLIENT_LIMITS = { session: { limit: 120, windowMs: 60 * 60 * 1000 }, network: { limit: 600, windowMs: 60 * 60 * 1000 } };

/** The largest body accepted, in bytes. */
export const MAX_BODY = 1024;

const TOKEN = SESSION_ID;
const FIELDS = new Set(["name", "id", "session", "stage", "source", "site", "durationMs"]);
/** The events that are about one portfolio, and must say which. */
const SITE_EVENTS = new Set(["fix_prompt_copied", "report_shared"]);

const refuse = (status, error, headers) => ({ status, body: { error }, ...(headers ? { headers } : {}) });

/**
 * @param {{ db: any, body: unknown, ua?: string, mobileHint?: string, actor?: string|null, internal?: boolean, network: string,
 *   rateLimit: (key: string, o: { limit: number, windowMs: number, now: number }) => Promise<{ ok: boolean, retryAfterSec: number }>,
 *   now?: number, secret?: string, env?: Record<string, string|undefined>, log?: (f: object) => void }} o
 * @returns {Promise<{ status: number, body: object, headers?: Record<string, string> }>}
 */
export async function takeClientEvent({ db, body, ua = "", mobileHint = "", actor = null, internal = false, network, rateLimit, now = Date.now(), secret, env, log }) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return refuse(400, "bad_request");
  const b = /** @type {Record<string, unknown>} */ (body);
  if (Object.keys(b).some((k) => !FIELDS.has(k))) return refuse(400, "bad_field");
  const name = typeof b.name === "string" ? b.name : "";
  if (!EVENTS[name]?.client) return refuse(400, "bad_name");
  if (typeof b.id !== "string" || !TOKEN.test(b.id)) return refuse(400, "bad_id");
  if (typeof b.session !== "string" || !TOKEN.test(b.session)) return refuse(400, "bad_session");
  for (const k of ["stage", "source"]) {
    if (b[k] != null && (typeof b[k] !== "string" || b[k].length > 40)) return refuse(400, `bad_${k}`);
  }
  let site = null;
  if (SITE_EVENTS.has(name)) {
    if (typeof b.site !== "string" || b.site.length > 500 || !/^https?:\/\//i.test(b.site)) return refuse(400, "bad_site");
    site = b.site;
  } else if (b.site != null) return refuse(400, "bad_site");
  if (b.durationMs != null && (typeof b.durationMs !== "number" || !Number.isFinite(b.durationMs) || b.durationMs < 0)) return refuse(400, "bad_duration");

  for (const [key, lim] of [
    [`events:s:${keyedHash("limit", b.session, secret)}`, CLIENT_LIMITS.session],
    [`events:n:${network}`, CLIENT_LIMITS.network],
  ]) {
    const r = await rateLimit(/** @type {string} */ (key), { ...lim, now });
    if (!r.ok) return refuse(429, "rate_limited", { "retry-after": String(r.retryAfterSec) });
  }
  const out = await recordEvent(
    db,
    {
      name,
      key: ["client", b.session, b.id],
      at: new Date(now),
      actor,
      session: b.session,
      site,
      ua,
      mobileHint,
      source: /** @type {string|null} */ (b.source ?? null),
      stage: /** @type {string|null} */ (b.stage ?? null),
      durationMs: /** @type {number|null} */ (b.durationMs ?? null),
      internal,
    },
    { secret, strict: true, env, log }
  );
  if (out.error) return out.error.startsWith("bad_") ? refuse(400, out.error) : refuse(503, "unavailable");
  return { status: 200, body: { ok: true, recorded: out.recorded } };
}
