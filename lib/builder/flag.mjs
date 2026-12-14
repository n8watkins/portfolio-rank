// The portfolio builder's switch: BUILDER_ENABLED in wrangler.jsonc, "false"
// until the owner turns it on. Off, every builder route answers 404.
// The fixture preview (app/build) also needs a local run (`next dev` or the
// test build, SITE_ENV=test), so it never reaches visitors even when on.

/** True only when BUILDER_ENABLED is "true". */
export const builderEnabled = (env = process.env) => /^true$/i.test(String(env.BUILDER_ENABLED ?? ""));

/** The fixture preview: the switch on, and a local or test build. */
export const builderPreviewAllowed = (env = process.env) => builderEnabled(env) && (env.NODE_ENV === "development" || env.SITE_ENV === "test");
