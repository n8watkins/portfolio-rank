// @ts-check
// Where an audit's browser capture is kept between the job that takes it and
// the stages that read it: the screenshots, the rendered pages and the
// pictures found on the site go to the private bucket (../keys.mjs), and a
// manifest of them, with everything the browser measured, goes in the
// audit's row (presence_audits.capture). Pictures are never part of the
// engine's state (run.mjs), so a stage loads the ones it needs from here.
//
// A store is { get, put, delete } over keys. Three of them: the Worker's R2
// binding (bucketStore), the same bucket over S3 from the capture job on
// GitHub Actions (s3Store), and a local folder for test runs and local
// development (folderStore).
import { imageInfo } from "./image.mjs";
import { auditKey, isPresenceKey } from "../keys.mjs";

/**
 * @typedef {{
 *   get: (key: string) => Promise<Uint8Array | null>,
 *   put: (key: string, bytes: Uint8Array, contentType: string) => Promise<void>,
 *   delete: (keys: string[]) => Promise<void>,
 * }} FileStore
 */

/** @typedef {{ id: string, label: string, key: string }} StoredImage */
/** @typedef {StoredImage & Omit<import("./pictures.mjs").SitePortrait, "id" | "label" | "data">} StoredPortrait */
/**
 * @typedef {{
 *   version: 1,
 *   capturedAt: string,
 *   site: {
 *     url: string,
 *     measured: Pick<import("./types").SiteCapture, "perf" | "phoneLayout" | "contrast" | "firstProjectScreens" | "pageErrors" | "firstScreen">,
 *     html: string | null,
 *     words?: string | null,
 *     desktopTop: StoredImage | null,
 *     phoneTop: StoredImage | null,
 *     desktopSections: StoredImage[],
 *     phoneSections: StoredImage[],
 *     portraits: StoredPortrait[],
 *   } | null,
 *   also: { url: string, html: string | null, desktopTop: StoredImage | null }[],
 *   keys: string[],
 * }} CaptureManifest
 */

const EXT = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" };
const TYPE = { jpg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", html: "text/html; charset=utf-8", json: "application/json" };

/** The content type a stored file is served with, from its key. */
export const contentTypeOf = (/** @type {string} */ key) => TYPE[/** @type {keyof typeof TYPE} */ (key.slice(key.lastIndexOf(".") + 1))] ?? "application/octet-stream";

const fileName = (/** @type {string} */ id) => String(id).toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 56) || "image";

/** What a portrait says about how it was drawn, when it says anything. */
const drawnFacts = (/** @type {Pick<import("./pictures.mjs").SitePortrait, "fileWidth" | "fileHeight" | "onPhone">} */ p) => ({
  ...(p.fileWidth && p.fileHeight ? { fileWidth: p.fileWidth, fileHeight: p.fileHeight } : {}),
  ...(p.onPhone !== undefined ? { onPhone: p.onPhone } : {}),
});

/** The stored words of a page, or undefined when there are none or they cannot be read. */
function wordsFrom(/** @type {string | undefined} */ json) {
  try {
    const w = JSON.parse(json ?? "null");
    return typeof w?.text === "string" && w.text ? { text: w.text, phoneOnly: (w.phoneOnly ?? []).map(String), aside: (w.aside ?? []).map(String), hidden: (w.hidden ?? []).map(String) } : undefined;
  } catch {
    return undefined;
  }
}

/** @typedef {{ key: string, bytes: Uint8Array, contentType: string }} FileToStore */
/** @typedef {{ url: string, capture?: (import("./types").SiteCapture & { portraits?: import("./pictures.mjs").SitePortrait[] }) | null, also?: import("./types").ExtraSite[] }} CapturedSite */

/**
 * Stores a capture and returns its manifest.
 * @param {FileStore} store
 * @param {{ env: string, auditId: string }} where
 * @param {CapturedSite} site
 * @param {{ now?: Date }} [options]
 * @returns {Promise<CaptureManifest>}
 */
export async function saveCapture(store, where, site, options = {}) {
  const { manifest, files } = planCapture(where, site, options);
  await storeFiles(store, files);
  return manifest;
}

/**
 * Stores every file, or none: half a capture is one nothing would ever read or
 * delete. Throws what broke the storing, also when the clean-up fails too.
 * `discard` takes the files back out: a caller with a database gives one that
 * remembers what the bucket will not delete (./handover.mjs).
 * @param {FileStore} store
 * @param {FileToStore[]} files
 * @param {{ discard?: (keys: string[]) => Promise<unknown> }} [options]
 */
export async function storeFiles(store, files, { discard = (keys) => deleteFiles(store, keys) } = {}) {
  try {
    for (const f of files) await store.put(f.key, f.bytes, f.contentType);
  } catch (e) {
    try {
      await discard(files.map((f) => f.key));
    } catch (left) {
      const said = (/** @type {any} */ x) => String(x?.message ?? x);
      throw new Error(`${said(e)} (and the files already stored could not be deleted: ${said(left)})`, { cause: e });
    }
    throw e;
  }
}

/** Deletes files for good: tried three times, then it throws, so files nobody points at are never left quietly. */
export async function deleteFiles(/** @type {Pick<FileStore, "delete">} */ store, /** @type {string[]} */ keys, { tries = 3, waitMs = 500 } = {}) {
  for (let n = 1; keys.length; n++) {
    try {
      return await store.delete(keys);
    } catch (e) {
      if (n >= tries) throw e;
      await new Promise((r) => setTimeout(r, waitMs * n));
    }
  }
}

/** Every key a row's capture column names: what its manifest lists, and what a capture job said it was about to store (./handover.mjs). */
export function captureKeys(/** @type {any} */ capture) {
  const named = [...(capture?.manifest?.keys ?? []), ...(capture?.keys ?? [])];
  return /** @type {string[]} */ ([...new Set(named)].filter((k) => typeof k === "string"));
}

/**
 * A capture's manifest and the files it names, with nothing stored yet.
 * @param {{ env: string, auditId: string }} where
 * @param {CapturedSite} site
 * @param {{ now?: Date }} [options]
 * @returns {{ manifest: CaptureManifest, files: FileToStore[] }}
 */
export function planCapture({ env, auditId }, site, { now = new Date() } = {}) {
  /** @type {FileToStore[]} */
  const files = [];
  const used = new Set();
  const putImage = (/** @type {import("./types").ImageRef | undefined | null} */ image) => {
    const info = image?.data ? imageInfo(image.data) : null;
    if (!image?.data || !info) return null;
    let name = `${fileName(image.id)}.${EXT[info.mediaType]}`;
    for (let n = 2; used.has(name); n++) name = `${fileName(image.id)}-${n}.${EXT[info.mediaType]}`;
    used.add(name);
    const key = auditKey(env, auditId, name);
    files.push({ key, bytes: image.data, contentType: info.mediaType });
    return { id: image.id, label: image.label, key };
  };
  const putHtml = (/** @type {string} */ name, /** @type {string | undefined} */ html) => {
    if (!html) return null;
    const key = auditKey(env, auditId, `${name}.html`);
    files.push({ key, bytes: new TextEncoder().encode(html.slice(0, 3_000_000)), contentType: TYPE.html });
    return key;
  };
  /** The words the page showed: a file of its own, since the manifest is kept in the audit's row. */
  const putWords = (/** @type {import("./types").SiteCapture["words"]} */ words) => {
    if (!words) return null;
    const key = auditKey(env, auditId, "site-words.json");
    files.push({ key, bytes: new TextEncoder().encode(JSON.stringify(words)), contentType: TYPE.json });
    return key;
  };
  const all = (/** @type {(import("./types").ImageRef | undefined)[] | undefined} */ list) => (list ?? []).map(putImage).filter((stored) => stored !== null);
  const c = site.capture ?? null;
  /** @type {CaptureManifest["site"]} */
  let main = null;
  if (c) {
    /** @type {StoredPortrait[]} */
    const portraits = [];
    for (const p of c.portraits ?? []) {
      const stored = putImage(p);
      if (stored) portraits.push({ ...stored, where: p.where, firstScreen: Boolean(p.firstScreen), shownWidth: p.shownWidth, shownHeight: p.shownHeight, alt: p.alt, src: p.src, ...drawnFacts(p) });
    }
    main = {
      url: site.url,
      measured: { perf: c.perf, phoneLayout: c.phoneLayout, contrast: c.contrast, firstProjectScreens: c.firstProjectScreens, pageErrors: c.pageErrors, firstScreen: c.firstScreen },
      html: putHtml("site", c.renderedHtml),
      words: putWords(c.words),
      desktopTop: putImage(c.desktopTop),
      phoneTop: putImage(c.phoneTop),
      desktopSections: all(c.desktopSections),
      phoneSections: all(c.phoneSections),
      portraits,
    };
  }
  /** @type {CaptureManifest["also"]} */
  const also = [];
  for (const [i, extra] of (site.also ?? []).entries()) {
    if (!extra.capture?.desktopTop && !extra.capture?.renderedHtml) continue;
    also.push({ url: extra.url, html: putHtml(`also-${i + 1}`, extra.capture.renderedHtml), desktopTop: putImage(extra.capture.desktopTop) });
  }
  return { manifest: { version: 1, capturedAt: now.toISOString(), site: main, also, keys: files.map((f) => f.key) }, files };
}

/** Every image a manifest lists, by id. */
export function manifestImages(/** @type {CaptureManifest | null | undefined} */ m) {
  /** @type {Map<string, StoredImage>} */
  const out = new Map();
  if (!m) return out;
  for (const image of [m.site?.desktopTop, m.site?.phoneTop, ...(m.site?.desktopSections ?? []), ...(m.site?.phoneSections ?? []), ...(m.site?.portraits ?? []), ...m.also.map((a) => a.desktopTop)]) {
    if (image && isPresenceKey(image.key)) out.set(image.id, image);
  }
  return out;
}

/**
 * The capture as the engine takes it, read back from the store. `parts`
 * says what to load: a stage that looks at no pictures loads none.
 * @param {FileStore} store
 * @param {CaptureManifest | null | undefined} m
 * @param {{ screens?: boolean, portraits?: boolean }} [parts]
 * @returns {Promise<{ capture: import("./types").SiteCapture | undefined, also: Map<string, NonNullable<import("./types").ExtraSite["capture"]>>, portraits: import("./pictures.mjs").SitePortrait[] }>}
 */
export async function loadCapture(store, m, { screens = false, portraits = false } = {}) {
  /** @type {Map<string, NonNullable<import("./types").ExtraSite["capture"]>>} */
  const also = new Map();
  if (!m?.site) return { capture: undefined, also, portraits: [] };
  const image = async (/** @type {StoredImage | null | undefined} */ s) => {
    if (!s || !isPresenceKey(s.key)) return undefined;
    const data = await store.get(s.key);
    return data ? { id: s.id, label: s.label, data } : undefined;
  };
  const text = async (/** @type {string | null} */ key) => {
    const data = key && isPresenceKey(key) ? await store.get(key) : null;
    return data ? new TextDecoder().decode(data) : undefined;
  };
  const images = async (/** @type {StoredImage[]} */ list) => (await Promise.all(list.map(image))).filter((i) => i !== undefined);
  /** @type {import("./types").SiteCapture | undefined} */
  let capture;
  if (screens) {
    capture = {
      ...m.site.measured,
      renderedHtml: await text(m.site.html),
      words: wordsFrom(await text(m.site.words ?? null)),
      desktopTop: await image(m.site.desktopTop),
      phoneTop: await image(m.site.phoneTop),
      desktopSections: await images(m.site.desktopSections),
      phoneSections: await images(m.site.phoneSections),
    };
    for (const a of m.also) also.set(a.url, { renderedHtml: await text(a.html), desktopTop: await image(a.desktopTop) });
  }
  /** @type {import("./pictures.mjs").SitePortrait[]} */
  const found = [];
  if (portraits) {
    for (const p of m.site.portraits) {
      const data = isPresenceKey(p.key) ? await store.get(p.key) : null;
      if (data) found.push({ id: p.id, label: p.label, data, where: p.where, firstScreen: p.firstScreen, shownWidth: p.shownWidth, shownHeight: p.shownHeight, alt: p.alt, src: p.src, ...drawnFacts(p) });
    }
  }
  return { capture, also, portraits: found };
}

// ---------------------------------------------------------------- stores

/**
 * The Worker's R2 binding as a store.
 * @param {{ get: (key: string) => Promise<{ arrayBuffer: () => Promise<ArrayBuffer> } | null>, put: (key: string, value: Uint8Array, options?: { httpMetadata?: { contentType?: string } }) => Promise<unknown>, delete: (keys: string[]) => Promise<unknown> }} bucket
 * @returns {FileStore}
 */
export function bucketStore(bucket) {
  return {
    get: async (key) => {
      if (!isPresenceKey(key)) return null;
      const obj = await bucket.get(key);
      return obj ? new Uint8Array(await obj.arrayBuffer()) : null;
    },
    put: async (key, bytes, contentType) => {
      if (!isPresenceKey(key)) throw new Error("not a presence file key");
      await bucket.put(key, bytes, { httpMetadata: { contentType } });
    },
    delete: async (keys) => {
      const own = keys.filter(isPresenceKey);
      // R2 deletes at most 1000 keys a call.
      for (let i = 0; i < own.length; i += 1000) await bucket.delete(own.slice(i, i + 1000));
    },
  };
}

/** The file a key is kept in, in a local folder: the key with its slashes flattened, so nothing can leave the folder. */
export const localName = (/** @type {string} */ key) => key.replaceAll("/", "__");

/**
 * A local folder as a store (test runs, local development). Node only.
 * @param {string} dir
 * @returns {FileStore}
 */
export function folderStore(dir) {
  const fs = () => import(/* webpackIgnore: true */ /* turbopackIgnore: true */ "node:fs/promises");
  const path = () => import(/* webpackIgnore: true */ /* turbopackIgnore: true */ "node:path");
  const file = async (/** @type {string} */ key) => (await path()).join(/*turbopackIgnore: true*/ dir, localName(key));
  return {
    get: async (key) => {
      if (!isPresenceKey(key)) return null;
      try {
        return new Uint8Array(await (await fs()).readFile(/*turbopackIgnore: true*/ await file(key)));
      } catch {
        return null;
      }
    },
    put: async (key, bytes) => {
      if (!isPresenceKey(key)) throw new Error("not a presence file key");
      await (await fs()).mkdir(/*turbopackIgnore: true*/ dir, { recursive: true });
      await (await fs()).writeFile(/*turbopackIgnore: true*/ await file(key), bytes);
    },
    delete: async (keys) => {
      for (const key of keys.filter(isPresenceKey)) await (await fs()).rm(/*turbopackIgnore: true*/ await file(key), { force: true });
    },
  };
}

/**
 * The bucket over S3, for the capture job (scripts/presence-capture.mjs).
 * `send` is an S3 client's send and `commands` holds the SDK's command
 * classes, passed in so tests need no SDK.
 * @param {{ send: (command: any) => Promise<any>, commands: { GetObjectCommand: any, PutObjectCommand: any, DeleteObjectsCommand: any }, bucket: string }} s3
 * @returns {FileStore}
 */
export function s3Store({ send, commands, bucket }) {
  return {
    get: async (key) => {
      if (!isPresenceKey(key)) return null;
      try {
        const out = await send(new commands.GetObjectCommand({ Bucket: bucket, Key: key }));
        return new Uint8Array(await out.Body.transformToByteArray());
      } catch {
        return null;
      }
    },
    put: async (key, bytes, contentType) => {
      if (!isPresenceKey(key)) throw new Error("not a presence file key");
      await send(new commands.PutObjectCommand({ Bucket: bucket, Key: key, Body: bytes, ContentType: contentType }));
    },
    delete: async (keys) => {
      const own = keys.filter(isPresenceKey);
      for (let i = 0; i < own.length; i += 1000) await send(new commands.DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: own.slice(i, i + 1000).map((Key) => ({ Key })) } }));
    },
  };
}
