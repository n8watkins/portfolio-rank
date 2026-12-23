// The presence audit's tables (lib/schema.mjs applies them with the rest;
// docs/PRESENCE-AUDIT.md "Running an audit for an account").
//
// presence_audits: one row per audit an account started, kept as history.
//   status   queued (made, nothing run yet), running, done, failed
//   plan     JSON: the stages this audit runs, in order (./job.mjs)
//   stage    the stage running now, or "capture" while the browser works
//   state    JSON: the engine's state after the last finished stage
//            (./run.mjs createState); a crash resumes from it
//   capture  JSON: where the browser capture stands and, once it is in, the
//            manifest of what it stored in the private bucket (./artifacts.mjs)
//   result   JSON: the finished audit (./types.ts AuditResult)
//   score, surfaces   the overall score and a JSON map of surface scores,
//            copied out of the result so the public page and the history
//            never open the whole result
//   heartbeat_at   moved on every step; a running audit whose heartbeat is
//            old has lost its runner (./jobs.mjs STALLED_MS)
//   lease, lease_until   who is working on it right now and until when: one
//            runner at a time, decided by the database (./jobs.mjs claimAudit)
//   notify_email   the address to tell when this audit ends, typed by its
//            owner. It is here only until then: it is taken out before the
//            email is sent, whatever ended the audit (./ending.mjs), and
//            no backup holds it (scripts/lib/snapshot.mjs BLANK_COLUMNS)
//   A partial unique index allows one queued or running audit per account.
// presence_audit_steps: what a running audit is doing, one row per progress
//   step as it happens, for the page to narrate (the same steps end up in
//   state and result).
// presence_audit_days: audits started per account per UTC day, for the cap.
// presence_audit_spend: what each audit reserved and cost, for the site's
//   daily count and budget (./budget.mjs). It names no account, so it stays
//   when an account is deleted. spent_usd is what its answered questions
//   cost, held_usd the most those still out (or lost with their runner) can
//   cost. open is no longer used.

/** Columns added after a table was first created (lib/schema.mjs COLUMNS). */
export const PRESENCE_AUDIT_COLUMNS = [
  ["presence_audits", "notify_email TEXT"],
  ["presence_audit_spend", "held_usd REAL NOT NULL DEFAULT 0"],
];

export const PRESENCE_AUDIT_TABLES = [
  `CREATE TABLE IF NOT EXISTS presence_audits (
    id TEXT PRIMARY KEY,
    rater_id TEXT NOT NULL,
    status TEXT NOT NULL,
    plan TEXT NOT NULL DEFAULT '[]',
    stage TEXT,
    state TEXT,
    capture TEXT,
    result TEXT,
    score INTEGER,
    surfaces TEXT,
    error TEXT,
    runner TEXT,
    created_at TEXT NOT NULL,
    started_at TEXT,
    heartbeat_at TEXT,
    finished_at TEXT,
    lease TEXT,
    lease_until TEXT,
    notify_email TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS presence_audits_rater_idx ON presence_audits (rater_id, created_at)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS presence_audits_active_idx ON presence_audits (rater_id) WHERE status IN ('queued', 'running')`,
  `CREATE TABLE IF NOT EXISTS presence_audit_steps (
    audit_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    step TEXT NOT NULL,
    PRIMARY KEY (audit_id, seq)
  )`,
  `CREATE TABLE IF NOT EXISTS presence_audit_days (
    rater_id TEXT NOT NULL,
    day TEXT NOT NULL,
    n INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (rater_id, day)
  )`,
  `CREATE TABLE IF NOT EXISTS presence_audit_spend (
    audit_id TEXT PRIMARY KEY,
    day TEXT NOT NULL,
    reserved_usd REAL NOT NULL,
    spent_usd REAL NOT NULL DEFAULT 0,
    calls INTEGER NOT NULL DEFAULT 0,
    open INTEGER NOT NULL DEFAULT 0,
    settled INTEGER NOT NULL DEFAULT 0,
    held_usd REAL NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS presence_audit_spend_day_idx ON presence_audit_spend (day)`,
];
