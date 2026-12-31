// Reads a person's file. A project picture may be named by a path beside the
// file; it becomes the data: URI the builder stores, so the builder's own
// checks on pictures (../schema.mjs) apply to it.
import fs from "node:fs";
import path from "node:path";

const TYPES = { ".png": "png", ".jpg": "jpeg", ".jpeg": "jpeg", ".webp": "webp" };

export function readPerson(file) {
  const person = JSON.parse(fs.readFileSync(file, "utf8"));
  for (const p of person.content?.projects ?? []) {
    if (!p.screenshot || p.screenshot.startsWith("data:")) continue;
    const type = TYPES[path.extname(p.screenshot).toLowerCase()];
    if (!type) throw new Error(`${p.title}: the picture must be a PNG, JPEG or WebP file`);
    p.screenshot = `data:image/${type};base64,${fs.readFileSync(path.resolve(path.dirname(file), p.screenshot)).toString("base64")}`;
  }
  return person;
}
