// The presence profile's tables (lib/schema.mjs applies them with the rest).
//
// presence_profiles: one row per signed-in GitHub account, made on its first
//   visit to /me with the switch on. `handle` is the GitHub login in lower
//   case, the address of the public page (/u/<handle>); `links` and
//   `target_roles` are JSON arrays (./rules.mjs). Private until the owner
//   says otherwise.
// presence_files: what the owner uploaded, at most one per slot (photo,
//   linkedin, resume): a new upload replaces the old one. The bytes are in
//   the bucket under `object_key` (./storage.ts); `text` is what code could
//   read out of a document, for the audit to use later. A LinkedIn export is
//   stored only as the text of its profile tables (./files.mjs), and `kept`
//   is a JSON array of the files that text came from.
// presence_upload_days: uploads per account per UTC day, for the daily cap.
// presence_takedowns: every time the admin took a public page down or allowed
//   it again, with the reason, who and when (./takedown.mjs). An account's
//   latest row says whether its page is down.
// presence_invites: the GitHub logins that may use the profile while it is by
//   invitation, and the account each was first used by (./invites.mjs).
// presence_file_deletes: files in the bucket that no row names: an upload that
//   has no record yet, and one that was removed or replaced, or whose account
//   was deleted, until the bucket has deleted it (./deletes.mjs). `tries`
//   counts the hourly task's. It outlives the account the file was from, so
//   it names none.

export const PRESENCE_PROFILE_TABLES = [
  `CREATE TABLE IF NOT EXISTS presence_profiles (
    rater_id TEXT PRIMARY KEY,
    login TEXT NOT NULL,
    handle TEXT NOT NULL,
    display_name TEXT NOT NULL DEFAULT '',
    headline TEXT NOT NULL DEFAULT '',
    photo_source TEXT NOT NULL DEFAULT 'github',
    links TEXT NOT NULL DEFAULT '[]',
    visibility TEXT NOT NULL DEFAULT 'private',
    public_score INTEGER NOT NULL DEFAULT 0,
    public_surfaces INTEGER NOT NULL DEFAULT 0,
    linkedin_goal TEXT,
    target_roles TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS presence_profiles_handle_idx ON presence_profiles (handle)`,
  `CREATE TABLE IF NOT EXISTS presence_files (
    id TEXT PRIMARY KEY,
    rater_id TEXT NOT NULL,
    slot TEXT NOT NULL,
    format TEXT NOT NULL,
    object_key TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    bytes INTEGER NOT NULL,
    text TEXT,
    kept TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS presence_files_slot_idx ON presence_files (rater_id, slot)`,
  `CREATE TABLE IF NOT EXISTS presence_upload_days (
    rater_id TEXT NOT NULL,
    day TEXT NOT NULL,
    n INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (rater_id, day)
  )`,
  `CREATE TABLE IF NOT EXISTS presence_takedowns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    rater_id TEXT NOT NULL,
    action TEXT NOT NULL,
    reason TEXT,
    actor TEXT NOT NULL,
    at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS presence_takedowns_rater_idx ON presence_takedowns (rater_id, id)`,
  `CREATE TABLE IF NOT EXISTS presence_invites (
    login TEXT PRIMARY KEY,
    rater_id TEXT,
    added_at TEXT NOT NULL,
    used_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS presence_file_deletes (
    object_key TEXT PRIMARY KEY,
    tries INTEGER NOT NULL DEFAULT 0,
    added_at TEXT NOT NULL
  )`,
];
