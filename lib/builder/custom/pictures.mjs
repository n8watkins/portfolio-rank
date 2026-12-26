// Comparing screenshots, and putting several on one sheet, so that a model can
// see a few seconds of a page in one picture.
import sharp from "sharp";

const SMALL = { width: 160, height: 100, fit: "fill" };
/** A step in one colour, of 255, that an eye notices. */
const VISIBLE = 12;

/** The share of two screenshots that is visibly different, 0 to 1. */
export async function changed(a, b) {
  const [x, y] = await Promise.all([a, b].map((p) => sharp(p).removeAlpha().resize(SMALL).raw().toBuffer()));
  let n = 0;
  for (let i = 0; i < x.length; i += 3) if (Math.max(Math.abs(x[i] - y[i]), Math.abs(x[i + 1] - y[i + 1]), Math.abs(x[i + 2] - y[i + 2])) > VISIBLE) n++;
  return n / (x.length / 3);
}

// The provider turns a conversation with more than twenty pictures away when a
// side of any of them is longer than this. A photographed page easily is.
const MAX_SIDE = 3000;
/** A project picture (a data: URI) as a model may see it: the same one, or a smaller copy. */
export async function seeable(uri) {
  const file = Buffer.from(uri.slice(uri.indexOf(",") + 1), "base64");
  const { width, height } = await sharp(file).metadata();
  if (Math.max(width, height) <= MAX_SIDE) return uri;
  const copy = await sharp(file).resize({ width: MAX_SIDE, height: MAX_SIDE, fit: "inside" }).jpeg({ quality: 85 }).toBuffer();
  return `data:image/jpeg;base64,${copy.toString("base64")}`;
}

const GAP = 8;
/** Screenshots of one size on one JPEG, left to right and then down. `size` is the width of each. */
export async function sheet(shots, { columns, size }) {
  const small = await Promise.all(shots.map((s) => sharp(s).resize({ width: size }).toBuffer({ resolveWithObject: true })));
  const height = Math.max(...small.map((s) => s.info.height));
  const across = Math.min(columns, shots.length);
  const down = Math.ceil(shots.length / columns);
  return sharp({ create: { width: across * (size + GAP) - GAP, height: down * (height + GAP) - GAP, channels: 3, background: "#777" } })
    .composite(small.map((s, i) => ({ input: s.data, left: (i % columns) * (size + GAP), top: Math.floor(i / columns) * (height + GAP) })))
    .jpeg({ quality: 82 })
    .toBuffer();
}
