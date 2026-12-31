// Presence profiles in the database (./schema.mjs): one row per signed-in
// GitHub account, and at most one uploaded file per slot. Every function
// takes the libSQL client, so the tests run them on a throwaway database.
//
// Who may read what is decided here and nowhere else:
//   the owner       their own profile and every file of theirs
//   anyone else     a profile whose visibility is "public" (publicView: the
//                   name, the one line, the links and the photo), and the
//                   uploaded photo only while it is the one in use on a
//                   public profile (mayReadFile). Never a document.
//                   While the admin has taken the page down (./takedown.mjs),
//                   nothing at all.

import { DROP_ENDED_STEPS, auditObjectKeys } from "../audit/jobs.mjs";
import { AUDIT_KEY } from "../keys.mjs";
import { deleteOrRemember, writeDown } from "./deletes.mjs";
import { HANDLE, LIMITS, handleOf } from "./rules.mjs";

/** Uploads an account may make in one UTC day (every slot together). */
export const UPLOADS_PER_DAY = 30;

const iso = (now) => new Date(now).toISOString();
const list = (v) => {
  try {
    const a = JSON.parse(String(v ?? "[]"));
    return Array.isArray(a) ? a : [];
  } catch {
    return [];
  }
};

/** Only a GitHub account (gh:<id>) has a presence profile. */
export const isGithubAccount = (raterId) => /^gh:\d{1,12}$/.test(String(raterId ?? ""));

/** The account's GitHub avatar, from its id alone (no API call). */
export const githubAvatar = (raterId, size = 460) => `https://avatars.githubusercontent.com/u/${String(raterId).slice(3)}?v=4&s=${size}`;

const profileOf = (r) =>
  r && {
    raterId: String(r.rater_id),
    login: String(r.login),
    handle: String(r.handle),
    displayName: String(r.display_name),
    headline: String(r.headline),
    photoSource: r.photo_source === "upload" ? "upload" : "github",
    links: list(r.links).filter((l) => l && typeof l.url === "string" && typeof l.kind === "string"),
    visibility: r.visibility === "public" ? "public" : "private",
    publicScore: Number(r.public_score) === 1,
    publicSurfaces: Number(r.public_surfaces) === 1,
    linkedinGoal: r.linkedin_goal == null ? null : String(r.linkedin_goal),
    targetRoles: list(r.target_roles).filter((x) => typeof x === "string"),
    takenDown: r.taken_down == null ? null : String(r.taken_down),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };

const fileOf = (r) =>
  r && {
    id: String(r.id),
    raterId: String(r.rater_id),
    slot: String(r.slot),
    format: String(r.format),
    objectKey: String(r.object_key),
    name: String(r.name),
    bytes: Number(r.bytes),
    textChars: r.text_chars == null ? null : Number(r.text_chars),
    kept: r.kept == null ? null : list(r.kept).filter((x) => typeof x === "string"),
    createdAt: String(r.created_at),
  };

/** Every column but the text itself, which only the audit reads (fileText). */
const FILE_COLS = "id, rater_id, slot, format, object_key, name, bytes, length(text) AS text_chars, kept, created_at";

/**
 * The reason the page of the profile row `p` is down, or NULL: from the
 * account's latest take down or allow (./takedown.mjs).
 */
export const TAKEN_DOWN_REASON =
  "(SELECT CASE WHEN t.action = 'down' THEN t.reason END FROM presence_takedowns t WHERE t.rater_id = p.rater_id ORDER BY t.id DESC LIMIT 1)";
const PROFILES = `SELECT p.*, ${TAKEN_DOWN_REASON} AS taken_down FROM presence_profiles p`;

export async function getProfile(db, raterId) {
  return profileOf((await db.execute({ sql: `${PROFILES} WHERE p.rater_id = ?`, args: [raterId] })).rows[0]) ?? null;
}

/** The profile at /u/<handle>, whoever may see it; null for anything that is not a handle. */
export async function profileByHandle(db, handle) {
  const h = handleOf(handle);
  if (!HANDLE.test(h)) return null;
  return profileOf((await db.execute({ sql: `${PROFILES} WHERE p.handle = ?`, args: [h] })).rows[0]) ?? null;
}

/**
 * The account's profile, made on its first visit (private, the GitHub avatar,
 * the login as its name). A login changed on GitHub since then is followed,
 * and a handle someone else's row still holds (they renamed away from it) is
 * taken from that row, so the address always belongs to the login's holder.
 */
export async function ensureProfile(db, { raterId, login, now = Date.now() }) {
  if (!isGithubAccount(raterId)) throw new Error("presence profiles are for GitHub accounts");
  const handle = handleOf(login);
  if (!HANDLE.test(handle)) throw new Error("not a GitHub login");
  const existing = await getProfile(db, raterId);
  if (existing && existing.login === login && existing.handle === handle) return existing;
  const at = iso(now);
  await db.batch(
    [
      { sql: "UPDATE presence_profiles SET handle = '~' || rater_id WHERE handle = ? AND rater_id != ?", args: [handle, raterId] },
      {
        sql: `INSERT INTO presence_profiles (rater_id, login, handle, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
              ON CONFLICT (rater_id) DO UPDATE SET login = excluded.login, handle = excluded.handle, updated_at = excluded.updated_at`,
        args: [raterId, login, handle, String(login).slice(0, LIMITS.name), at, at],
      },
    ],
    "write"
  );
  return getProfile(db, raterId);
}

const PATCH_COLUMNS = ["display_name", "headline", "links", "visibility", "photo_source", "public_score", "public_surfaces", "linkedin_goal", "target_roles"];

/** Applies a checked change (./rules.mjs cleanPatch) and returns the profile. */
export async function updateProfile(db, raterId, patch, { now = Date.now() } = {}) {
  const cols = Object.keys(patch).filter((c) => PATCH_COLUMNS.includes(c));
  if (cols.length) {
    await db.execute({
      sql: `UPDATE presence_profiles SET ${cols.map((c) => `${c} = ?`).join(", ")}, updated_at = ? WHERE rater_id = ?`,
      args: [...cols.map((c) => patch[c]), iso(now), raterId],
    });
  }
  return getProfile(db, raterId);
}

/** The account's files by slot: { photo, linkedin, resume }, each a file or null. */
export async function filesOf(db, raterId) {
  const rows = (await db.execute({ sql: `SELECT ${FILE_COLS} FROM presence_files WHERE rater_id = ?`, args: [raterId] })).rows.map(fileOf);
  const by = (slot) => rows.find((f) => f.slot === slot) ?? null;
  return { photo: by("photo"), linkedin: by("linkedin"), resume: by("resume") };
}

export async function fileById(db, id) {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(String(id ?? ""))) return null;
  return fileOf((await db.execute({ sql: `SELECT ${FILE_COLS} FROM presence_files WHERE id = ?`, args: [id] })).rows[0]) ?? null;
}

/** The text code read out of the account's document in `slot`, for the audit; null when there is none. */
export async function fileText(db, raterId, slot) {
  const row = (await db.execute({ sql: "SELECT text FROM presence_files WHERE rater_id = ? AND slot = ?", args: [raterId, slot] })).rows[0];
  return row?.text == null ? null : String(row.text);
}

/**
 * Gives a stored upload its record in its slot, replacing the one there. An
 * uploaded photo becomes the photo in use. The file has to be written down
 * already (./deletes.mjs, by saveUpload below); this write strikes it out, and
 * writes down the file it takes the place of. `replaced` is that file's object
 * key, for the caller to delete from the bucket: read in the same write, so of
 * two uploads at once each hands back a different file. `stored` is false, and
 * nothing at all is changed, when the account has no profile (it was deleted
 * while the file was on its way) or when the hourly task has already taken the
 * file on to delete it.
 * @param {import("@libsql/client").Client} db
 * @param {{ id: string, raterId: string, slot: string, format: string, objectKey: string, name: string, bytes: number,
 *   text?: string | null, kept?: string[] | null, now?: number }} file
 * @returns {Promise<{ stored: boolean, replaced: string | null }>}
 */
export async function putFile(db, { id, raterId, slot, format, objectKey, name, bytes, text = null, kept = null, now = Date.now() }) {
  const at = iso(now);
  const may = "EXISTS (SELECT 1 FROM presence_profiles WHERE rater_id = ?) AND EXISTS (SELECT 1 FROM presence_file_deletes WHERE object_key = ? AND tries = 0)";
  const given = [raterId, objectKey];
  const [, old, added] = await db.batch(
    [
      { sql: `INSERT OR IGNORE INTO presence_file_deletes (object_key, added_at) SELECT object_key, ? FROM presence_files WHERE rater_id = ? AND slot = ? AND ${may}`, args: [at, raterId, slot, ...given] },
      { sql: `DELETE FROM presence_files WHERE rater_id = ? AND slot = ? AND ${may} RETURNING object_key`, args: [raterId, slot, ...given] },
      {
        sql: `INSERT INTO presence_files (id, rater_id, slot, format, object_key, name, bytes, text, kept, created_at)
              SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${may}`,
        args: [id, raterId, slot, format, objectKey, name, bytes, text, kept ? JSON.stringify(kept) : null, at, ...given],
      },
      ...(slot === "photo" ? [{ sql: "UPDATE presence_profiles SET photo_source = 'upload', updated_at = ? WHERE rater_id = ? AND EXISTS (SELECT 1 FROM presence_files WHERE object_key = ?)", args: [at, raterId, objectKey] }] : []),
      { sql: "DELETE FROM presence_file_deletes WHERE object_key = ? AND EXISTS (SELECT 1 FROM presence_files WHERE object_key = ?)", args: [objectKey, objectKey] },
    ],
    "write"
  );
  return { stored: added.rowsAffected > 0, replaced: old.rows[0] ? String(old.rows[0].object_key) : null };
}

/**
 * Keeps an upload, in the one order that never leaves a file nobody knows of:
 * it is written down, stored, given its record, and then the file it replaced
 * is deleted. Cut off anywhere, or when a step throws, the new file is still
 * written down and the hourly task deletes it (./deletes.mjs). It is not
 * deleted on the spot then: its record may have been written just before the
 * connection broke. Returns the profile it is now in, or null when the account
 * was deleted while the file was on its way: then nothing is kept.
 * @param {{ db: import("@libsql/client").Client, put: (key: string, bytes: Uint8Array, contentType: string) => Promise<void>,
 *   discard: (keys: (string | null)[]) => Promise<unknown> }} to `discard` deletes files, or remembers them
 * @param {{ id: string, raterId: string, slot: string, format: string, objectKey: string, name: string,
 *   text?: string | null, kept?: string[] | null, now?: number }} file
 * @param {Uint8Array} bytes
 * @param {string} contentType
 */
export async function saveUpload({ db, put, discard }, file, bytes, contentType) {
  await db.execute(writeDown([file.objectKey], file.now));
  await put(file.objectKey, bytes, contentType);
  const { stored, replaced } = await putFile(db, { ...file, bytes: bytes.length });
  // The account may have gone before the record was written, or right after: then the new file goes too.
  const profile = await getProfile(db, file.raterId);
  await discard(stored && profile ? [replaced] : [file.objectKey, replaced]);
  if (profile && !stored) throw new Error("the upload took too long to store and was deleted");
  return profile;
}

/**
 * Deletes the account's own file `id` and writes it down for the bucket
 * (./deletes.mjs). Removing the uploaded photo puts the GitHub avatar back in
 * use. Returns its object key, for the caller to delete, or null when the
 * account has no such file.
 */
export async function removeFile(db, raterId, id, { now = Date.now() } = {}) {
  const at = iso(now);
  const [, gone] = await db.batch(
    [
      { sql: "INSERT OR IGNORE INTO presence_file_deletes (object_key, added_at) SELECT object_key, ? FROM presence_files WHERE id = ? AND rater_id = ?", args: [at, id, raterId] },
      { sql: "DELETE FROM presence_files WHERE id = ? AND rater_id = ? RETURNING object_key", args: [id, raterId] },
      // Not when a new photo took its place just before.
      { sql: "UPDATE presence_profiles SET photo_source = 'github', updated_at = ? WHERE rater_id = ? AND photo_source = 'upload' AND NOT EXISTS (SELECT 1 FROM presence_files WHERE rater_id = ? AND slot = 'photo')", args: [at, raterId, raterId] },
    ],
    "write"
  );
  return gone.rows[0] ? String(gone.rows[0].object_key) : null;
}

/**
 * Counts one upload for today and says whether the account is still within
 * UPLOADS_PER_DAY. Nothing is written for an account with no profile (it was
 * deleted while the file was on its way); putFile then keeps nothing either.
 */
export async function countUpload(db, raterId, { now = Date.now(), cap = UPLOADS_PER_DAY } = {}) {
  const day = iso(now).slice(0, 10);
  const res = await db.batch(
    [
      {
        sql: `INSERT INTO presence_upload_days (rater_id, day, n) SELECT ?, ?, 1 WHERE EXISTS (SELECT 1 FROM presence_profiles WHERE rater_id = ?)
              ON CONFLICT (rater_id, day) DO UPDATE SET n = n + 1`,
        args: [raterId, day, raterId],
      },
      { sql: "SELECT n FROM presence_upload_days WHERE rater_id = ? AND day = ?", args: [raterId, day] },
      // Earlier days are of no use once the day has turned.
      { sql: "DELETE FROM presence_upload_days WHERE rater_id = ? AND day < ?", args: [raterId, day] },
    ],
    "write"
  );
  return Number(res[1].rows[0]?.n ?? 0) <= cap;
}

/** The bucket keys of everything the account has in the private bucket (its uploads, and what its audits' captures stored), for deleting them with the account. */
export async function presenceObjectKeys(db, raterId) {
  const uploads = (await db.execute({ sql: "SELECT object_key FROM presence_files WHERE rater_id = ?", args: [raterId] })).rows.map((r) => String(r.object_key));
  return [...uploads, ...(await auditObjectKeys(db, raterId))];
}

const captured = (path) =>
  `SELECT k.value AS object_key FROM presence_audits a, json_each(CASE WHEN json_valid(a.capture) THEN a.capture END, '${path}') k WHERE a.rater_id = ?1 AND k.type = 'text'`;

/**
 * The same keys as SQL over ?1 (the account's id), by the table whose rows
 * name them. The write that deletes those rows reads them itself (lib/account.mjs
 * deleteAccount), so it also finds a file that came after presenceObjectKeys.
 */
export const OBJECT_KEYS = {
  presence_files: "SELECT object_key FROM presence_files WHERE rater_id = ?1",
  // The two lists a capture names its files in (../audit/artifacts.mjs captureKeys).
  presence_audits: `${captured("$.manifest.keys")} UNION ${captured("$.keys")}`,
};

/**
 * presenceObjectKeys for an account that is about to be deleted. Its running
 * audit is ended first: a browser capture hands its files over only to an
 * audit that still runs, and deletes them itself otherwise, so none can
 * arrive between this list and the delete and be left in the bucket. It ends
 * like any other (../audit/jobs.mjs): its working state and steps go in the
 * same write. So does every address waiting for an email about an audit of
 * theirs: if the delete then fails, nobody is written to (../audit/ending.mjs).
 */
export async function closeObjectKeys(db, raterId, { now = Date.now() } = {}) {
  await db.batch(
    [
      { sql: "UPDATE presence_audits SET status = 'failed', stage = NULL, state = NULL, finished_at = ? WHERE rater_id = ? AND status IN ('queued', 'running')", args: [iso(now), raterId] },
      { sql: "UPDATE presence_audits SET notify_email = NULL WHERE rater_id = ? AND notify_email IS NOT NULL", args: [raterId] },
      DROP_ENDED_STEPS,
    ],
    "write"
  );
  return presenceObjectKeys(db, raterId);
}

/**
 * Deletes a deleted account's files (`keys`, from closeObjectKeys) from the
 * bucket, and then their records: deleteAccount wrote them down in
 * presence_file_deletes with the rows it deleted. What the bucket refuses
 * stays written down for the hourly retry (./deletes.mjs). So does every file
 * of an audit, although it is deleted here: the audit may have been running,
 * and its capture job may still be storing files this delete came too early
 * for. The job deletes them itself (../audit/handover.mjs), but not when it is
 * killed, so the hourly task deletes them once more after the job's time is
 * up. Returns null, or the error the bucket gave.
 */
export const deleteClosedObjects = (db, store, keys) => deleteOrRemember(db, store, keys, { stays: (key) => AUDIT_KEY.test(key) });

/**
 * Whether `viewerId` (a rater id, or null for a signed-out visitor) may read
 * the file: its owner always; anyone else only the uploaded photo while it is
 * the photo in use on a public profile.
 */
export function mayReadFile({ file, profile, viewerId }) {
  if (!file || !profile || file.raterId !== profile.raterId) return false;
  if (viewerId && viewerId === file.raterId) return true;
  return file.slot === "photo" && profile.visibility === "public" && !profile.takenDown && profile.photoSource === "upload";
}

const fileUrl = (file) => `/api/presence/files/${file.id}`;

/** The photo in use: the upload when the owner chose it and it exists, else the GitHub avatar. */
export function photoOf(profile, files) {
  const upload = files.photo ? { id: files.photo.id, url: fileUrl(files.photo) } : null;
  const source = profile.photoSource === "upload" && upload ? "upload" : "github";
  const github = githubAvatar(profile.raterId);
  return { source, url: source === "upload" ? upload.url : github, github, upload };
}

const documentOf = (file) =>
  file && { id: file.id, format: file.format, name: file.name, bytes: file.bytes, textChars: file.textChars, kept: file.kept, createdAt: file.createdAt, url: fileUrl(file) };

/** Everything the owner's own page shows and edits. */
export function ownerView(profile, files) {
  return {
    login: profile.login,
    handle: profile.handle,
    displayName: profile.displayName || profile.login,
    headline: profile.headline,
    photo: photoOf(profile, files),
    links: profile.links,
    visibility: profile.visibility,
    publicScore: profile.publicScore,
    publicSurfaces: profile.publicSurfaces,
    linkedinGoal: profile.linkedinGoal,
    targetRoles: profile.targetRoles,
    takenDown: profile.takenDown,
    linkedin: documentOf(files.linkedin),
    resume: documentOf(files.resume),
  };
}

/** What anyone may see of a public profile; null for a private or taken down one. No documents, goals or roles. */
export function publicView(profile, files) {
  if (!profile || profile.visibility !== "public" || profile.takenDown) return null;
  const photo = photoOf(profile, files);
  return {
    login: profile.login,
    handle: profile.handle,
    displayName: profile.displayName || profile.login,
    headline: profile.headline,
    photo: { source: photo.source, url: photo.url },
    links: profile.links,
  };
}
