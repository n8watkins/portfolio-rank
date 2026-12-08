// A post's cover for the newsletter email, as an absolute URL (the email is
// read away from the site). The same choice as lib/blog.ts coverOf and
// imageSrc (the hero slot, else the first image; our own media route unless
// the image is a remote https URL, as stock photos are), but only among
// pictures an inbox can show: Gmail and Outlook never draw an SVG, and charts
// are SVG drawn by code. A post whose only images are charts goes out with no
// picture rather than a broken one.

/** @param {{ slot: string, kind?: string, key?: string, url?: string }} im */
const isVector = (im) => im.kind === "chart" || /\.svg(?:$|[?#])/i.test(im.key ?? im.url ?? "");

/** @param {{ id: string, images: Array<{ slot: string, kind?: string, key?: string, url?: string, alt?: string }> }} post */
export function coverImage(post, base) {
  const shown = post.images.filter((i) => !isVector(i));
  const im = shown.find((i) => i.slot === "hero") ?? shown[0];
  if (!im) return null;
  const src = im.url && /^https:\/\//.test(im.url) ? im.url : `${base}/blog/media/${post.id}/${im.slot}`;
  return { src, alt: im.alt ?? "" };
}
