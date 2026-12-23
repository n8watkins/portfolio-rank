import "./presence.css";
import { SignInButton } from "@/components/SignInModal";
import { GH_PATH, SocialIcon } from "@/components/ui/social-icons";
import { btnPrimary } from "@/components/ui/styles";
import type { NoPresence } from "@/lib/presence/profile/server";
import { mono, sectionEyebrow } from "./parts";

// /me with the presence profile on, for a visitor who has no profile to show:
// signed out, signed in by email (a presence profile hangs off a GitHub
// account), or not on the invite list while it is by invitation. Says what
// the page is, who it is for, and the one way in; while it is by invitation
// (`open` false) it says that before anyone signs in for nothing.
// What it says about data must match the privacy page (app/privacy).

const SURFACES = ["Site", "GitHub", "Photo", "LinkedIn", "Resume"];
const note = "mb-4 max-w-[52ch] text-[15px] leading-relaxed text-pretty";
const strong = "font-semibold";

// `hasProfile`: this account made a profile before its invitation was taken
// back, so it is told where its files are. Nobody else sees that line.
export function PresenceGate({ reason, open, hasProfile }: { reason: NoPresence; open: boolean; hasProfile: boolean }) {
  return (
    <div className="presence-theme presence-page">
      <div className="mx-auto w-full max-w-[720px] px-4 pb-20 pt-8 sm:px-6 lg:pt-14">
        <p className={sectionEyebrow}>Presence profile for developers</p>
        <h1 className="mt-2 text-[40px] font-bold leading-[0.98] tracking-tight text-balance sm:text-6xl">One page for everywhere you show up.</h1>
        <p className="mt-4 max-w-[52ch] text-[17px] leading-snug text-pretty">
          Your photo, your one line, your links, and the two things only you can add: your LinkedIn and your resume. Then run an audit to see how it all comes across and what to
          fix first. <span className="text-mute">Private until you make it public.</span>
        </p>
        <ul aria-label="What your profile covers" className={`mt-6 flex flex-wrap gap-2 ${mono}`}>
          {SURFACES.map((s) => (
            <li key={s} className="rounded-full border border-edge-strong bg-card px-3 py-1.5">
              {s}
            </li>
          ))}
        </ul>
        <div className="mt-8 border-t border-ink pt-5">
          <p className={note} data-testid="presence-who-for">
            <b className={strong}>{open ? "It's for developers for now." : "For now it's for developers, and by invitation."}</b> Your profile starts from your GitHub account, and
            the audit reads your GitHub projects.
          </p>
          {reason === "not_github" && (
            <p className={note} data-testid="presence-github-only">
              <b className={strong}>You&apos;re signed in with email.</b>{" "}
              {open
                ? "Sign out and come back in with GitHub to make your profile."
                : "If you were invited, sign out and come back in with the GitHub account you gave us."}
            </p>
          )}
          {reason === "not_invited" && (
            <p className={note} data-testid="presence-not-invited">
              <b className={strong}>This account isn&apos;t on the list.</b> If you were invited, check that you&apos;re signed in with the GitHub account you gave us.
            </p>
          )}
          {reason === "not_invited" && hasProfile && (
            <p className={note} data-testid="presence-kept-files">
              Your files are still yours: download or remove them in{" "}
              <a href="/settings#data" className="pp-link">
                Settings
              </a>
              .
            </p>
          )}
          {reason === "signed_out" && !open && (
            <p className={note} data-testid="presence-by-invitation">
              If you were invited, sign in with the GitHub account you gave us.
            </p>
          )}
          {reason === "signed_out" && (
            <SignInButton
              className={btnPrimary}
              title="Sign in to make your profile"
              body={open ? "Use GitHub: your profile starts from your GitHub account." : "Profiles are by invitation for now. Use the GitHub account you gave us."}
              skipLabel="Not now"
              githubOnly
            >
              <SocialIcon path={GH_PATH} className="h-4 w-4 fill-current" />
              Sign in with GitHub
            </SignInButton>
          )}
          <p className="mt-5 max-w-[60ch] text-[13px] leading-relaxed text-mute" data-testid="presence-privacy">
            Your uploads and audit results are private to you. If you make your page public, people see your name, your one line, your photo and your links, and your score only if
            you turn that on. Audits are written by Claude, an AI made by Anthropic, from what you add, your site and your public GitHub. This site never opens LinkedIn itself.{" "}
            <a href="/privacy" className="pp-link">
              What&apos;s stored and who sees it
            </a>
          </p>
        </div>
      </div>
    </div>
  );
}
