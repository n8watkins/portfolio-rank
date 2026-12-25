// What someone signed in by email is told where a site is claimed (/claim and
// the profile's claim panel). Claiming needs GitHub. Signing in with GitHub
// joins the two accounts only when GitHub reports this same address as
// verified (auth.ts linkEmailAccounts, lib/signin/link.mjs); the email
// account's votes, likes and lists then move to the GitHub account.
export const EMAIL_CLAIM_NOTE =
  "You're signed in with email, and claiming a site needs a GitHub account. If your GitHub account has this email address verified, your votes, likes and lists move over to it; if not, they stay with your email sign-in.";
