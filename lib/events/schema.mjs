// The measurement events (docs/COMMERCIALIZATION_PRD.md "Instrumentation"):
// one row per thing a person did that tells whether claims, reports, /add and
// votes help (lib/events/core.mjs builds and records them). Nothing here names
// anyone: every identifier is a keyed hash, every other text column holds a
// short code from a closed list, and core.mjs refuses a row that holds
// anything else (tests/events.test.mjs checks both, and the columns below).
// Additive and idempotent: lib/schema.mjs applies it with the rest. Rows are
// deleted EVENT_DAYS after they happen (pipeline/retention.mjs).
//
//   id           the event id, "<name>:<keyed hash>": a completion recorded
//                twice (a retried request, a reload) lands on the same id
//                and is counted once
//   name         the event (core.mjs EVENTS)
//   at           when it happened (ISO, the server's clock)
//   actor        a keyed hash of the account or the practice-vote id, or null
//   session      a keyed hash of a browser tab's random session id (kept in
//                that tab's sessionStorage only), or null
//   site         a keyed hash of the portfolio's site key, or null; never
//                the address
//   device       mobile | tablet | desktop | unknown (from the User-Agent)
//   source       how the tab arrived: direct | search | social | referral |
//                email | internal | unknown, or null
//   stage        the event's own step or kind (core.mjs EVENTS), or null
//   reason       why it failed, or which check a fix passed, or null
//   duration_ms  how long it took, where meaningful, or null
//   rubric       the rubric version the measurement used, or null
//   traffic      human | bot | internal: bots and the site's own checks and
//                owner are kept apart, never mixed into the rates
export const EVENT_TABLES = [
  `CREATE TABLE IF NOT EXISTS events (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    at TEXT NOT NULL,
    actor TEXT,
    session TEXT,
    site TEXT,
    device TEXT NOT NULL,
    source TEXT,
    stage TEXT,
    reason TEXT,
    duration_ms INTEGER,
    rubric INTEGER,
    traffic TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS events_name_at_idx ON events (name, at)`,
  `CREATE INDEX IF NOT EXISTS events_at_idx ON events (at)`,
];

/** Every column of the events table, in order: tests/events.test.mjs fails when one is added without the guard knowing it. */
export const EVENT_COLUMNS = ["id", "name", "at", "actor", "session", "site", "device", "source", "stage", "reason", "duration_ms", "rubric", "traffic"];
