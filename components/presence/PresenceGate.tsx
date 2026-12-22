import "./presence.css";
import { SignInButton } from "@/components/SignInModal";
import { GH_PATH, SocialIcon } from "@/components/ui/social-icons";
import { btnPrimary } from "@/components/ui/styles";
import { mono, sectionEyebrow } from "./parts";

// /me with the presence profile on, for a visitor who has no profile to show:
// signed out, signed in by email (a presence profile hangs off a GitHub
// account), or not on the invite list while it is by invitation. Says what the page is and offers the one way in.

const SURFACES = ["Site", "GitHub", "Photo", "LinkedIn", "Resume"];

export function PresenceGate({ reason }: { reason: "signed_out" | "not_github" | "not_invited" }) {
  return (
    <div className="presence-theme presence-page">
      <div className="mx-auto w-full max-w-[720px] px-4 pb-20 pt-8 sm:px-6 lg:pt-14">
        <p className={sectionEyebrow}>Presence profile</p>
        <h1 className="mt-2 text-[40px] font-bold leading-[0.98] tracking-tight text-balance sm:text-6xl">One page for everywhere you show up.</h1>
        <p className="mt-4 max-w-[52ch] text-[17px] leading-snug text-pretty">
          Your photo, your one line, your links, and the two things nobody can read without you: your LinkedIn and your resume.{" "}
          <span className="text-mute">Private until you say otherwise.</span>
        </p>
        <ul aria-label="What your profile covers" className={`mt-6 flex flex-wrap gap-2 ${mono}`}>
          {SURFACES.map((s) => (
            <li key={s} className="rounded-full border border-edge-strong bg-card px-3 py-1.5">
              {s}
            </li>
          ))}
        </ul>
        <div className="mt-8 border-t border-ink pt-5">
          {reason === "not_github" && (
            <p className="mb-4 max-w-[52ch] text-[15px] leading-relaxed" data-testid="presence-github-only">
              <b className="font-semibold">You&apos;re signed in with email.</b> A presence profile starts from a GitHub account, so sign out and come back in with GitHub to make
              yours.
            </p>
          )}
          {reason === "not_invited" && (
            <p className="mb-4 max-w-[52ch] text-[15px] leading-relaxed" data-testid="presence-not-invited">
              <b className="font-semibold">Profiles are by invitation for now.</b> We&apos;re starting with a small group. If you were invited, check that you&apos;re signed in with the
              GitHub account you gave us.
            </p>
          )}
          {reason === "signed_out" && (
            <SignInButton className={btnPrimary} title="Sign in to make your profile" body="Use GitHub: your profile starts from your GitHub account." skipLabel="Not now">
              <SocialIcon path={GH_PATH} className="h-4 w-4 fill-current" />
              Sign in with GitHub
            </SignInButton>
          )}
          <p className="mt-4 max-w-[52ch] text-[13px] leading-relaxed text-mute">
            We read your public GitHub name and avatar. We never scrape LinkedIn, and nothing you upload is shown to anyone unless you choose a public page, and even then your
            files stay private.
          </p>
        </div>
      </div>
    </div>
  );
}
