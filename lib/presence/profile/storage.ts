import { randomBytes } from "crypto";
import { workerEnv } from "@/lib/grader/server";
import { testStandInsAllowed } from "@/lib/test-mode.mjs";

// Where a presence profile's uploaded files live: the SHOTS bucket, as the
// repo's other private files do (grade screenshots, draft media), under
// private/presence/<SITE_ENV>/<random key>. The site serves a file through
// /api/presence/files/<id> alone, which checks who is asking (./store.mjs
// mayReadFile); /shots only answers 16-hex capture keys (worker/shots.ts).
// The bucket also has an r2.dev address (for the pipeline), which answers any
// key it is given, so the key is what keeps a file private there: 32 random
// bytes, unrelated to the file's id, and never sent to a browser.
//
// Test runs have no bindings (lib/cloudflare-context.ts), so there the files
// go to a local folder, PRESENCE_TEST_FILES_DIR, honoured only where test
// stand-ins are (lib/test-mode.mjs).

type Bucket = CloudflareEnv["SHOTS"];

const PREFIX = "private/presence/";
const KEY = /^private\/presence\/[a-z0-9-]{1,24}\/[A-Za-z0-9_-]{43}$/;

function testDir(): string | undefined {
  if (!testStandInsAllowed(process.env)) return undefined;
  return process.env.PRESENCE_TEST_FILES_DIR || undefined;
}

/** A new file's public id (in its URL) and its bucket key (never shown). */
export function newFileKeys(): { id: string; objectKey: string } {
  const env = String(process.env.SITE_ENV ?? "local").toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 24) || "local";
  return { id: randomBytes(16).toString("base64url"), objectKey: `${PREFIX}${env}/${randomBytes(32).toString("base64url")}` };
}

async function bucket(): Promise<Bucket | null> {
  const env = await workerEnv();
  return (env.SHOTS as Bucket | undefined) ?? null;
}

/** The test folder's file for a key: the key with its slashes flattened, so nothing can leave the folder. */
async function localFile(dir: string, key: string) {
  const path = await import("node:path");
  return path.join(/*turbopackIgnore: true*/ dir, key.replaceAll("/", "__"));
}

/** Stores the bytes; throws when there is nowhere to store them. */
export async function putObject(key: string, bytes: Uint8Array, contentType: string): Promise<void> {
  if (!KEY.test(key)) throw new Error("not a presence file key");
  const dir = testDir();
  if (dir) {
    const fs = await import("node:fs/promises");
    await fs.mkdir(/*turbopackIgnore: true*/ dir, { recursive: true });
    await fs.writeFile(/*turbopackIgnore: true*/ await localFile(dir, key), bytes);
    return;
  }
  const b = await bucket();
  if (!b) throw new Error("no bucket to store presence files in");
  await b.put(key, bytes, { httpMetadata: { contentType } });
}

/** The stored bytes, or null when the file is gone. */
export async function getObject(key: string): Promise<Uint8Array | null> {
  if (!KEY.test(key)) return null;
  const dir = testDir();
  if (dir) {
    const fs = await import("node:fs/promises");
    try {
      return new Uint8Array(await fs.readFile(/*turbopackIgnore: true*/ await localFile(dir, key)));
    } catch {
      return null;
    }
  }
  const b = await bucket();
  const obj = b ? await b.get(key) : null;
  return obj ? new Uint8Array(await obj.arrayBuffer()) : null;
}

/** Deletes the files; keys that are not presence files are ignored. Never throws: a file left behind is unreachable without its record. */
export async function deleteObjects(keys: (string | null | undefined)[]): Promise<void> {
  const own = keys.filter((k): k is string => typeof k === "string" && KEY.test(k));
  if (!own.length) return;
  try {
    const dir = testDir();
    if (dir) {
      const fs = await import("node:fs/promises");
      for (const key of own) await fs.rm(/*turbopackIgnore: true*/ await localFile(dir, key), { force: true });
      return;
    }
    const b = await bucket();
    if (b) await b.delete(own);
  } catch (e) {
    console.error(JSON.stringify({ event: "presence_file_delete_failed", n: own.length, error: String((e as Error)?.message ?? e).slice(0, 200) }));
  }
}
