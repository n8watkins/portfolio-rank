// What claiming a portfolio offers, in one place: /claim's own introduction
// (app/claim/page.tsx) and the redesigned profile's claim row
// (components/profile-next) both read it, by the same switches the claim page
// decides its flow by, so the profile only promises what the claim offers:
//
//   code on    claims by code you deploy (CLAIMS_ENABLED or TOOLS_ENABLED,
//              lib/claims/flag.mjs; components/claim/VerifyFlow.tsx and the
//              profile's ClaimPanel.tsx): sign in with GitHub; a GitHub Pages
//              site of your own account is verified at once, else a file or a
//              meta tag and Verify. Then re-check (app/api/recheck), hide the
//              grade or remove it.
//   code off   the older flow (components/claim/ClaimFlow.tsx): a link
//              to your GitHub profile on the site, or a meta tag; hiding
//              the grade and removing the site need the tag even when
//              the link verified the claim (lib/games/claims.mjs
//              hide_needs_meta, remove_needs_meta).
// With CLAIMS_ENABLED on, the profile runs the claim in place (`inline`), so
// its steps say so instead of sending the owner to the claim page.
// Pure.

/** /claim's introduction: how to prove a portfolio is yours and what that lets you do. */
export function claimIntro(code) {
  return code
    ? "First prove it's yours: put a short code we give you on your site. Then you can re-check it, hide its grade or remove it."
    : "First prove it's yours: a link to your GitHub profile on the site, or a short code you add to the page. Then, with the code, you can hide its grade or remove it.";
}

/**
 * The profile's two lines: what claiming offers (the claim page's own introduction) and how it starts.
 * @param {{ code: boolean, inline?: boolean }} switches
 * @returns {{ can: string, steps: string }}
 */
export function claimCopy({ code, inline = false }) {
  return {
    can: claimIntro(code),
    steps: inline
      ? "Sign in with GitHub to claim it right here. A GitHub Pages site of your own account is verified at once; otherwise add a small file or one meta tag to your site and press Verify."
      : code
        ? "To claim: sign in with GitHub. A GitHub Pages site of your own account is verified at once; otherwise add a small file or one meta tag to your site and press Verify."
        : "To claim: sign in with GitHub, then prove it on the claim page.",
  };
}
