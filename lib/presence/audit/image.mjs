// @ts-check
// What code can know about a picture without decoding it: its real type and
// size from the file's first bytes (never the name or what the upload
// claimed), a hash to tell "the very same file" apart, and the base64 the
// model API takes. Web APIs only (Uint8Array, crypto.subtle, btoa), so it
// runs on Workers as it does in Node.

/** @typedef {import("./types").ImageRef} ImageRef */
/** @typedef {import("./types").ImageMediaType} ImageMediaType */

/** The model API's limits for one base64 image. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_IMAGE_SIDE = 8000;

const be16 = (/** @type {Uint8Array} */ b, /** @type {number} */ i) => (b[i] << 8) | b[i + 1];
const be32 = (/** @type {Uint8Array} */ b, /** @type {number} */ i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
const le16 = (/** @type {Uint8Array} */ b, /** @type {number} */ i) => b[i] | (b[i + 1] << 8);
const le24 = (/** @type {Uint8Array} */ b, /** @type {number} */ i) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
const ascii = (/** @type {Uint8Array} */ b, /** @type {number} */ i, /** @type {number} */ n) => String.fromCharCode(...b.subarray(i, i + n));

/**
 * The type and pixel size of an image file, or null when the bytes are not a
 * JPEG, PNG, WebP or GIF we can read.
 * @param {Uint8Array} b
 * @returns {{ mediaType: ImageMediaType, width: number, height: number } | null}
 */
export function imageInfo(b) {
  if (!(b instanceof Uint8Array) || b.length < 24) return null;
  if (be32(b, 0) === 0x89504e47 && ascii(b, 12, 4) === "IHDR") return { mediaType: "image/png", width: be32(b, 16), height: be32(b, 20) };
  if (ascii(b, 0, 3) === "GIF") return { mediaType: "image/gif", width: le16(b, 6), height: le16(b, 8) };
  if (ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") {
    const kind = ascii(b, 12, 4);
    if (kind === "VP8X" && b.length >= 30) return { mediaType: "image/webp", width: le24(b, 24) + 1, height: le24(b, 27) + 1 };
    if (kind === "VP8 " && b.length >= 30) return { mediaType: "image/webp", width: le16(b, 26) & 0x3fff, height: le16(b, 28) & 0x3fff };
    if (kind === "VP8L" && b.length >= 25) {
      const bits = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
      return { mediaType: "image/webp", width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
    return null;
  }
  if (b[0] === 0xff && b[1] === 0xd8) {
    // Walk the segments to the frame header (SOF0 to SOF15, without the three that are not frames).
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) return null;
      const marker = b[i + 1];
      if (marker === 0xff) {
        i++;
        continue;
      }
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { mediaType: "image/jpeg", width: be16(b, i + 7), height: be16(b, i + 5) };
      }
      if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) i += 2;
      else i += 2 + be16(b, i + 2);
    }
  }
  return null;
}

/** SHA-256 of the bytes, as hex. */
export async function sha256Hex(/** @type {Uint8Array} */ bytes) {
  const digest = await crypto.subtle.digest("SHA-256", /** @type {BufferSource} */ (bytes));
  return [...new Uint8Array(digest)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

/** Base64 of the bytes, in pieces so a large image never becomes one huge argument list. */
export function toBase64(/** @type {Uint8Array} */ bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/**
 * An image as the audit uses it: with its measured type and size, or a
 * reason it cannot be sent to the model. An image given by `url` is passed
 * on as it is (the model API fetches it).
 * @param {ImageRef} ref
 * @returns {{ ok: true, image: ImageRef } | { ok: false, reason: string }}
 */
export function checkImage(ref) {
  if (!ref?.id) return { ok: false, reason: "an image has no id" };
  if (!ref.data) return ref.url ? { ok: true, image: ref } : { ok: false, reason: `${ref.id}: no image data and no address` };
  const info = imageInfo(ref.data);
  if (!info) return { ok: false, reason: `${ref.id}: not a JPEG, PNG, WebP or GIF file` };
  if (ref.data.length > MAX_IMAGE_BYTES) return { ok: false, reason: `${ref.id}: larger than 5 MB` };
  if (info.width > MAX_IMAGE_SIDE || info.height > MAX_IMAGE_SIDE) return { ok: false, reason: `${ref.id}: more than ${MAX_IMAGE_SIDE}px on a side` };
  return { ok: true, image: { ...ref, ...info } };
}

/**
 * The usable images of a list, and why the others were left out.
 * @param {(ImageRef | undefined | null)[]} refs
 */
export function usableImages(refs) {
  /** @type {ImageRef[]} */
  const images = [];
  /** @type {string[]} */
  const skipped = [];
  for (const r of refs) {
    if (!r) continue;
    const c = checkImage(r);
    if (c.ok) images.push(c.image);
    else skipped.push(c.reason);
  }
  return { images, skipped };
}
