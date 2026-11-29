// The main colours of a screenshot, for the design reading (pipeline/design.mjs
// paletteFromPixels): decoded here, with sharp, so pipeline/design.mjs stays
// free of Node modules for the site's Worker.
import sharp from "sharp";
import { paletteFromPixels } from "./design.mjs";

/**
 * The main colours of a screenshot (PNG or JPEG), each { hex, share }, largest
 * first: the image sampled down to 360 x 225 (nearest pixel, so no colour is
 * blended into a new one), then grouped.
 */
export async function paletteOf(image, opts = {}) {
  const { data } = await sharp(image).removeAlpha().resize(360, 225, { fit: "fill", kernel: "nearest" }).raw().toBuffer({ resolveWithObject: true });
  return paletteFromPixels(data, opts);
}
