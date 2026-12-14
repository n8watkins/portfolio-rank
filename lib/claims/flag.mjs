// Claims on the profile (CLAIMS_ENABLED in wrangler.jsonc vars, "false" until
// the owner turns it on). On, a listed site's profile carries the whole claim
// in place (components/profile-next/ClaimPanel.tsx): sign in with GitHub, prove
// the site is yours with code you deploy (a file or a meta tag, or at once for
// your own GitHub Pages site; POST /api/owner/verify), then re-check it, hide
// its report or remove it. Off, the profile links to /claim as before.
//
// It gates claims alone: the games, badges, live stats and report downloads
// stay behind GAMES_V2 (lib/games/server.ts), and /claim with removal stays
// open whatever either says, so an owner can always take a site down.
// Pure: reads the environment it is given (process.env by default).

const on = (v) => /^true$/i.test(String(v ?? ""));

/**
 * Claims on the profile: CLAIMS_ENABLED is "true".
 * @param {Record<string, string | undefined>} [env]
 */
export function claimsEnabled(env = process.env) {
  return on(env.CLAIMS_ENABLED);
}

/**
 * Claims by code you deploy (lib/ownership/verify.mjs) and the owner's
 * re-check (app/api/recheck): on with the claims, or with "Add your
 * portfolio" (TOOLS_ENABLED, read as lib/tools/server.ts reads it), whose
 * added sites are claimed the same way.
 * @param {Record<string, string | undefined>} [env]
 */
export function codeClaimsEnabled(env = process.env) {
  return claimsEnabled(env) || on(env.TOOLS_ENABLED);
}
