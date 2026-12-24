// Pictures deleted because their site stayed hidden for 30 days
// (pipeline/hidden-pictures.mjs, table picture_deletes). The site's own row
// stops naming them when they go; what is here is for the two places that
// keep a picture's key of their own: a blog post's images and a row on the
// owner's review page. A site that came back and was captured again has its
// key on its row again, so its pictures count as there.
// Plain JavaScript: the pages, the blog's reads and the tests import it.

const SHOT_KEY = /^([0-9a-f]{16})\//;
const PER_QUERY = 200;

/**
 * Of these shot keys, the ones whose pictures were deleted, or are about to be.
 * @param {{ execute: Function }} db
 * @param {(string | null | undefined)[]} shotKeys
 * @returns {Promise<Set<string>>}
 */
export async function deletedPictureKeys(db, shotKeys) {
  const keys = [...new Set(shotKeys.filter(Boolean).map(String))];
  const gone = new Set();
  for (let i = 0; i < keys.length; i += PER_QUERY) {
    const some = keys.slice(i, i + PER_QUERY);
    try {
      const r = await db.execute({
        sql: `SELECT d.shot_key FROM picture_deletes d WHERE d.shot_key IN (${some.map(() => "?").join(",")})
                AND NOT EXISTS (SELECT 1 FROM portfolios p WHERE p.shot_key = d.shot_key)`,
        args: some,
      });
      for (const row of r.rows) gone.add(String(row.shot_key));
    } catch (e) {
      // A database from before the table: nothing was ever deleted.
      if (/no such table/i.test(String(e?.message ?? e))) return new Set();
      throw e;
    }
  }
  return gone;
}

const keyOf = (image) => (image?.kind === "screenshot" ? SHOT_KEY.exec(String(image.key ?? ""))?.[1] : undefined);

/**
 * Posts without the screenshots whose pictures were deleted. The page, its
 * share image, the list and the feed all read a post's `images`, and each
 * copes with one fewer; the stored post is not changed.
 * @template {{ images: any[] }} P
 * @param {{ execute: Function }} db
 * @param {P[]} posts
 * @returns {Promise<P[]>}
 */
export async function withoutDeletedPictures(db, posts) {
  const gone = await deletedPictureKeys(db, posts.flatMap((p) => p.images.map(keyOf)));
  if (!gone.size) return posts;
  return posts.map((p) => ({ ...p, images: p.images.filter((im) => !gone.has(keyOf(im) ?? "")) }));
}
