// The presence profile's launch switch: PRESENCE_PROFILE_ENABLED in
// wrangler.jsonc, "false" in production until the owner turns it on.
// Off: /me is the page it has been (app/me/page.tsx), /u/<login> and every
// /api/presence route answer 404, and nothing reads or writes the presence
// tables. On: /me is the signed-in visitor's presence profile
// (components/presence).
//
// The server decides with presenceProfileEnabled(), read from the Worker's
// variables at run time (next.config.ts sets the same value for the build and
// for `next start`), so one build can be started with the switch on or off.
// next.config.ts also inlines it as NEXT_PUBLIC_PRESENCE_PROFILE_ENABLED for
// code that runs in the browser.

/** The switch as the browser and the build see it. */
export const PRESENCE_PROFILE_UI = process.env.NEXT_PUBLIC_PRESENCE_PROFILE_ENABLED === "true";

/** The switch from a Worker env (or process.env): true only when it is exactly "true". */
export const presenceProfileEnabled = (env: { PRESENCE_PROFILE_ENABLED?: string } = process.env) =>
  /^true$/i.test(String(env.PRESENCE_PROFILE_ENABLED ?? ""));
