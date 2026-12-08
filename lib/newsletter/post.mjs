// A post's cover for the newsletter email, as an absolute URL (the email is
// read away from the site): the post's hero image (our own media route unless
// it is a remote https URL, as stock photos are), and only when an inbox can
// show it. Gmail and Outlook never draw an SVG, and charts are SVG drawn by
// code, so a chart hero means no picture rather than a broken one.
// Never another image of the post: inline images are often screenshots of
// portfolio sites, and a test draft on 2026-12-08 put one as the cover that
// showed the site's bot wall ("Failed to verify your browser").

/** @param {{ slot: string, kind?: string, key?: string, url?: string }} im */
const isVector = (im) => im.kind === "chart" || /\.svg(?:$|[?#])/i.test(im.key ?? im.url ?? "");

/** @param {{ id: string, images: Array<{ slot: string, kind?: string, key?: string, url?: string, alt?: string }> }} post */
export function coverImage(post, base) {
  const im = post.images.find((i) => i.slot === "hero");
  if (!im || isVector(im)) return null;
  const src = im.url && /^https:\/\//.test(im.url) ? im.url : `${base}/blog/media/${post.id}/${im.slot}`;
  return { src, alt: im.alt ?? "" };
}
