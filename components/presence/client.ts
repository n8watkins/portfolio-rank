import type { PresenceView } from "@/lib/presence/profile/server";

// The browser's side of the presence API (app/api/presence): each call
// answers the whole profile after the change, or a sentence to show.

export type Result = { profile: PresenceView } | { message: string };

const SAY: Record<string, string> = {
  signin_required: "You've been signed out. Sign in again and retry.",
  bad_link: "One of those isn't a link we can keep. Use a full https address.",
  bad_linkedin: "Use your LinkedIn profile's own address, like linkedin.com/in/your-name.",
  too_many_links: "That's more links than a profile holds. Keep it to eight.",
  bad_roles: "Keep it to two roles.",
  no_photo: "Upload a photo first.",
  taken_down: "Your public page was taken down. It can't be made public until it is allowed again.",
  daily_limit: "That is enough uploads for today. Try again tomorrow.",
  too_large: "The file is too large.",
};

async function answer(res: Response): Promise<Result> {
  const body = (await res.json().catch(() => null)) as { profile?: PresenceView; error?: string; message?: string } | null;
  if (res.ok && body?.profile) return { profile: body.profile };
  return { message: body?.message ?? SAY[body?.error ?? ""] ?? "That didn't save. Try again." };
}

const offline = (): Result => ({ message: "Couldn't reach PortfolioRank. Check your connection and try again." });

export function patchProfile(change: Record<string, unknown>): Promise<Result> {
  return fetch("/api/presence/profile", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(change) }).then(answer, offline);
}

export function uploadFile(slot: "photo" | "linkedin" | "resume", file: Blob, name: string): Promise<Result> {
  const form = new FormData();
  form.set("slot", slot);
  form.set("file", file, name);
  return fetch("/api/presence/files", { method: "POST", body: form }).then(answer, offline);
}

export function deleteFile(id: string): Promise<Result> {
  return fetch(`/api/presence/files/${encodeURIComponent(id)}`, { method: "DELETE" }).then(answer, offline);
}

/** The longest side a photo is uploaded at. */
const PHOTO_SIDE = 2000;
/** As the server checks it (lib/presence/profile/files.mjs PHOTO_MIN_SIDE). */
const PHOTO_MIN_SIDE = 200;

/**
 * A chosen picture as the JPEG to upload: turned the right way up, no larger
 * than PHOTO_SIDE on its long side, and drawn fresh, so nothing the camera
 * wrote into the file (where and when it was taken) leaves the device. Any
 * picture the browser can open works, whatever its format. Throws a sentence
 * to show when it can't be opened or is too small.
 */
export async function preparePhoto(file: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" }).catch(() => null);
  if (!bitmap) throw new Error("This picture couldn't be opened. Try a JPEG or PNG.");
  try {
    if (Math.min(bitmap.width, bitmap.height) < PHOTO_MIN_SIDE) throw new Error(`That photo is smaller than ${PHOTO_MIN_SIDE} pixels on one side. Use a larger one.`);
    const scale = Math.min(1, PHOTO_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("This browser couldn't prepare the photo. Try another browser.");
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", 0.92));
    if (!blob) throw new Error("This browser couldn't prepare the photo. Try another browser.");
    return blob;
  } finally {
    bitmap.close();
  }
}

/** "120 KB", "3.4 MB". */
export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
