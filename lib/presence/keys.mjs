// @ts-check
// The names of everything presence keeps in the private bucket
// (wrangler.jsonc r2_buckets PRESENCE_PRIVATE, "portfoliorank-private": no
// public address of any kind, read only through this Worker).
//
//   private/presence/<env>/<43 random chars>                 an uploaded file (profile/storage.ts)
//   private/presence/<env>/audits/<audit id>/<name>.<ext>    what an audit's browser capture kept (audit/artifacts.mjs)
//
// <env> is SITE_ENV ("production", "test", ...), so a preview or a test run
// that shares the bucket never touches production's files. Every reader and
// writer checks a key against these patterns first: nothing else in the
// bucket can be reached through presence code.

const ENV = "[a-z0-9-]{1,24}";
export const PREFIX = "private/presence/";
export const FILE_KEY = new RegExp(`^private/presence/${ENV}/[A-Za-z0-9_-]{43}$`);
export const AUDIT_ID = /^[A-Za-z0-9_-]{22}$/;
export const ARTIFACT_NAME = /^[a-z0-9][a-z0-9-]{0,60}\.(jpg|png|webp|gif|html|json)$/;
export const AUDIT_KEY = new RegExp(`^private/presence/${ENV}/audits/[A-Za-z0-9_-]{22}/[a-z0-9][a-z0-9-]{0,60}\\.(jpg|png|webp|gif|html|json)$`);

/** Whether `key` is one of presence's own. */
export const isPresenceKey = (/** @type {unknown} */ key) => typeof key === "string" && (FILE_KEY.test(key) || AUDIT_KEY.test(key));

/** SITE_ENV as it appears in a key. */
export const envSlug = (/** @type {unknown} */ siteEnv) => String(siteEnv ?? "local").toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 24) || "local";

/** The key of one of an audit's files. Throws for anything that is not an audit id or a plain file name. */
export function auditKey(/** @type {string} */ env, /** @type {string} */ auditId, /** @type {string} */ name) {
  const key = `${PREFIX}${envSlug(env)}/audits/${auditId}/${name}`;
  if (!AUDIT_KEY.test(key)) throw new Error("not an audit file name");
  return key;
}
