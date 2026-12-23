import { randomBytes } from "crypto";
import { db, ensureSchema } from "@/lib/db";
import { workerEnv } from "@/lib/grader/server";
import { testStandInsAllowed } from "@/lib/test-mode.mjs";
import { bucketStore, folderStore, type FileStore } from "@/lib/presence/audit/artifacts.mjs";
import { PREFIX, envSlug, isPresenceKey } from "@/lib/presence/keys.mjs";
import { deleteOrRemember } from "./deletes.mjs";

// Where presence keeps files: the private bucket (wrangler.jsonc r2_buckets
// PRESENCE_PRIVATE, "portfoliorank-private"), which has no public address of
// any kind: no r2.dev address, no custom domain. A file leaves it only
// through this Worker, which checks who is asking first
// (/api/presence/files/<id>, ./store.mjs mayReadFile; an audit's screenshots
// through /api/presence/audit/shots, the audit's owner alone).
//
//   private/presence/<SITE_ENV>/<random key>            an uploaded photo, LinkedIn text or resume
//   private/presence/<SITE_ENV>/audits/<audit id>/...   what an audit's browser capture kept
//
// The key of an upload is 32 random bytes, unrelated to the file's id and
// never sent to a browser (lib/presence/keys.mjs has the patterns; every read
// and write checks its key against them).
//
// Where there are no bindings (local development, the test runs:
// lib/cloudflare-context.ts) the files go to a local folder,
// PRESENCE_TEST_FILES_DIR, honoured only where test stand-ins are
// (lib/test-mode.mjs).

function testDir(): string | undefined {
  if (!testStandInsAllowed(process.env)) return undefined;
  return process.env.PRESENCE_TEST_FILES_DIR || undefined;
}

/** A new file's public id (in its URL) and its bucket key (never shown). */
export function newFileKeys(): { id: string; objectKey: string } {
  return { id: randomBytes(16).toString("base64url"), objectKey: `${PREFIX}${envSlug(process.env.SITE_ENV)}/${randomBytes(32).toString("base64url")}` };
}

/** The store presence files live in, or null when this environment has none. */
export async function presenceStore(): Promise<FileStore | null> {
  const dir = testDir();
  if (dir) return folderStore(dir);
  const env = await workerEnv();
  const bucket = (env as unknown as { PRESENCE_PRIVATE?: Parameters<typeof bucketStore>[0] }).PRESENCE_PRIVATE;
  return bucket ? bucketStore(bucket) : null;
}

/** Stores the bytes; throws when there is nowhere to store them. */
export async function putObject(key: string, bytes: Uint8Array, contentType: string): Promise<void> {
  if (!isPresenceKey(key)) throw new Error("not a presence file key");
  const store = await presenceStore();
  if (!store) throw new Error("no bucket to store presence files in");
  await store.put(key, bytes, contentType);
}

/** The stored bytes, or null when the file is gone. */
export async function getObject(key: string): Promise<Uint8Array | null> {
  if (!isPresenceKey(key)) return null;
  const store = await presenceStore();
  return store ? store.get(key) : null;
}

/**
 * Deletes the files; keys that are not presence files are ignored. Never
 * throws: what the bucket refuses is remembered and tried again every hour
 * (./deletes.mjs). Only if that cannot be written down either are the keys
 * logged, since nothing else would know of the files.
 */
export async function deleteObjects(keys: (string | null | undefined)[]): Promise<void> {
  const own = keys.filter((k): k is string => isPresenceKey(k));
  if (!own.length) return;
  const report = (event: string, e: unknown, extra: Record<string, unknown> = {}) => console.error(JSON.stringify({ event, n: own.length, ...extra, error: String((e as Error)?.message ?? e).slice(0, 200) }));
  try {
    await ensureSchema();
    const failed = await deleteOrRemember(db(), await presenceStore().catch(() => null), own);
    if (failed) report("presence_file_delete_failed", failed);
  } catch (e) {
    report("presence_file_delete_lost", e, { keys: own });
  }
}
