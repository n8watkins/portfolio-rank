"use client";

import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { signOut } from "next-auth/react";
import { useSignIn } from "@/components/SignInModal";
import { SHELL_SIGN_IN } from "@/components/shell/AccountMenu";
import { DELETE_WORDS, deleteOutcome } from "@/lib/account-delete.mjs";
import type { DeleteOutcome } from "@/lib/account-delete.mjs";
import { useStoredFlag } from "@/lib/client-state";
import { ROUTES } from "@/lib/nav";
import { useClientSession } from "@/lib/session-client";
import { EMAIL_SIGNIN_ENABLED } from "@/lib/signin/flag";
import { useNewsletterOn } from "@/components/newsletter/useNewsletterOn";
import { ProfileFiles, ProfileVisibility, useProfileFiles } from "./ProfileFiles";

// Settings: the account and voting, then what this site keeps in
// your browser, in plain words. Nothing here tracks you, so there is no
// cookie banner: every cookie is needed for something you asked for, and
// the preferences below can be forgotten in one click.

/** Cookies: needed for what you do on the site, never for tracking. */
const COOKIES = [
  { what: "Sign-in session", why: `Keeps you signed in. Only after you sign in with GitHub${EMAIL_SIGNIN_ENABLED ? " or an email link" : ""}, with two short-lived helpers for the sign-in itself.` },
  { what: "Browser id", why: "A random, signed id so a vote, poll answer or quiz counts once. Set the first time you vote or play." },
  { what: "Print pass", why: "A one-hour pass to print a portfolio's report." },
  { what: "Face-off intro seen", why: "So the how-to-play card doesn't show again." },
];

/** Kept in this browser only (local storage), and never sent to us. */
const LOCAL = [
  { key: "pr_autoopen", what: "Auto-open both sites", why: "The switch above." },
  { key: "pr-show-scores", what: "Show scores in the face-off", why: "Your choice on the Play page." },
];
/** Listed for an account with a presence profile. */
const TICKS = { key: "presence:ticks", what: "Fixes ticked as done", why: "Your own notes on an audit." };

/**
 * Delete my account: type the GitHub username (or, for an email account,
 * the address), then everything stored about the account is deleted at once
 * (DELETE /api/account) and you are signed out. When a step fails it says
 * which one, and what is left to do (lib/account-delete.mjs).
 */
function DeleteAccount({ login, profile }: { login: string; profile: boolean }) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<DeleteOutcome | null>(null);
  const ok = typed.trim().replace(/^@/, "").toLowerCase() === login.toLowerCase();
  // The account is gone and only the sign-out is left: asking again ends its sessions.
  const stillIn = outcome === "still-in";
  const del = async () => {
    setBusy(true);
    const answer = await fetch("/api/account", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ confirm: typed }) })
      .then(async (res) => ({ status: res.status, body: await res.json().catch(() => null) }))
      .catch(() => null);
    let next = deleteOutcome(answer, outcome);
    if (next === "done") {
      try {
        // Leaves this page, so the button stays busy.
        return await signOut({ callbackUrl: "/?account=deleted" });
      } catch {
        next = "still-in";
      }
    }
    setOutcome(next);
    setBusy(false);
  };
  return (
    <div className="p-4 sm:p-5">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <p id="delete-label" className="font-semibold">
            Delete my account
          </p>
          <p className="mt-0.5 text-sm text-mute">Deletes your votes, likes, lists, badges, quiz plays{profile ? ", claims, profile, uploads and audits" : " and claims"}, then signs you out. It can&apos;t be undone.</p>
        </div>
        {!open && (
          <button type="button" onClick={() => setOpen(true)} className={`${smallBtn} shrink-0 text-down`}>
            Delete
          </button>
        )}
      </div>
      {open && (
        <form
          className="mt-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            if (ok && !busy) void del();
          }}
        >
          {!stillIn && (
            <label className="min-w-0 flex-1 text-sm">
              <span className="block text-mute">
                Type <strong className="text-ink">{login}</strong> to confirm
              </span>
              <input
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                autoFocus
                autoComplete="off"
                spellCheck={false}
                className="mt-1 h-10 w-full rounded-lg border border-edge bg-bg px-3 text-sm outline-none focus:border-accent"
              />
            </label>
          )}
          <div className="flex gap-2">
            {stillIn ? (
              <button type="submit" disabled={busy} className={`${smallBtn} disabled:opacity-50`}>
                {busy ? "Signing out..." : "Sign out now"}
              </button>
            ) : (
              <>
                <button type="submit" disabled={!ok || busy} className="inline-flex h-10 items-center rounded-lg bg-down px-3.5 text-sm font-semibold text-white disabled:opacity-50">
                  {busy ? "Deleting..." : "Delete my account"}
                </button>
                <button type="button" onClick={() => setOpen(false)} className={smallBtn}>
                  Cancel
                </button>
              </>
            )}
          </div>
          {outcome && outcome !== "done" && !busy && (
            <p role="alert" className="text-sm text-down sm:basis-full">
              {DELETE_WORDS[outcome]}
            </p>
          )}
        </form>
      )}
    </div>
  );
}

/**
 * Sign out everywhere: every session of this account, on every device, ends
 * (POST /api/account/sessions), then this browser signs out too.
 */
function SignOutEverywhere() {
  const [state, setState] = useState<"idle" | "busy" | "error">("idle");
  const run = async () => {
    setState("busy");
    try {
      const res = await fetch("/api/account/sessions", { method: "POST" });
      if (!res.ok) throw new Error(String(res.status));
      await signOut({ callbackUrl: "/" });
    } catch {
      setState("error");
    }
  };
  return (
    <Row id="everywhere" title="Sign out everywhere" desc="Ends your session on every device, this one too. Other devices sign out within a minute.">
      <div className="flex flex-col items-start gap-1 sm:items-end">
        <button type="button" onClick={() => void run()} disabled={state === "busy"} className={`${smallBtn} disabled:opacity-50`}>
          {state === "busy" ? "Signing out..." : "Sign out everywhere"}
        </button>
        {state === "error" && (
          <p role="alert" className="text-sm text-down">
            That didn&apos;t work. Try again.
          </p>
        )}
      </div>
    </Row>
  );
}

// pr_celebrated: left by the retired grade report's celebration; still forgotten here.
const LOCAL_KEYS =[...LOCAL.map((l) => l.key), "pr-faceoff-intro", "pr_celebrated"];

/** A setting: its name and note, the control at the right (under it on phones, unless `inline`, for a small control like a switch). */
function Row({ id, title, desc, inline, children }: { id: string; title: string; desc?: string; inline?: boolean; children: React.ReactNode }) {
  return (
    <div
      className={`flex gap-3 p-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6 sm:p-5 ${inline ? "flex-row items-center justify-between" : "flex-col"}`}
    >
      <div className="min-w-0">
        <p id={`${id}-label`} className="font-semibold">
          {title}
        </p>
        {desc && (
          <p id={`${id}-desc`} className="mt-0.5 text-sm text-mute">
            {desc}
          </p>
        )}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

const section = "mb-8";
const heading = "mb-3 text-sm font-semibold uppercase tracking-[0.12em] text-mute";
const box = "divide-y divide-edge rounded-xl border border-edge bg-card";
const smallBtn = "inline-flex h-10 items-center gap-2 rounded-lg border border-edge px-3.5 text-sm font-semibold transition hover:border-edge-strong";

export default function SettingsPage() {
  const [autoOpen, setAutoOpen] = useStoredFlag("pr_autoopen");
  const session = useClientSession();
  const newsletterOn = useNewsletterOn();
  const stored = useProfileFiles(Boolean(session && session !== "loading"));
  const openSignIn = useSignIn();
  const [forgot, setForgot] = useState(false);

  const forget = () => {
    try {
      // The audit fixes ticked as done are kept under one key per audit (components/presence/audit-client.ts).
      const ticks = Object.keys(localStorage).filter((k) => k.startsWith("presence:ticks:"));
      for (const k of [...LOCAL_KEYS, ...ticks]) localStorage.removeItem(k);
      document.cookie = "pr-faceoff-intro=; path=/; max-age=0; samesite=lax";
    } catch {}
    setAutoOpen(false);
    setForgot(true);
  };

  return (
    <div className="mx-auto max-w-2xl px-4 pb-16 sm:px-6">
      <div className="py-6">
        <h1 className="text-3xl font-bold tracking-tight">Settings</h1>
      </div>

      <section aria-labelledby="account" className={section}>
        <h2 id="account" className={heading}>
          Account
        </h2>
        <div className={box}>
          {session === "loading" ? (
            <div className="h-[4.5rem] sm:h-20" aria-hidden />
          ) : session ? (
            <>
              <Row
                id="gh"
                title={session.provider === "email" ? "Email" : "GitHub"}
                desc={`Signed in as ${session.provider === "email" ? session.login : `@${session.login}`}. Your votes, likes and lists follow you.`}
              >
                <div className="flex gap-2">
                  {ROUTES.profile && (
                    <a href={ROUTES.profile} className={smallBtn}>
                      Profile
                    </a>
                  )}
                  <button type="button" onClick={() => signOut({ callbackUrl: "/" })} className={`${smallBtn} text-down`}>
                    Sign out
                  </button>
                </div>
              </Row>
              <SignOutEverywhere />
            </>
          ) : (
            <Row id="gh" title="Not signed in" desc={`Sign in with GitHub${EMAIL_SIGNIN_ENABLED ? " or your email" : ""} to make your votes count and keep likes, lists and badges on every device.`}>
              <button type="button" onClick={() => openSignIn(SHELL_SIGN_IN)} className={smallBtn}>
                Sign in
              </button>
            </Row>
          )}
        </div>
      </section>

      <section aria-labelledby="prefs" className={section}>
        <h2 id="prefs" className={heading}>
          Preferences
        </h2>
        <div className={box}>
          <Row id="autoopen" inline title="Auto-open both sites when voting" desc="Opens each pair's two sites in new tabs. You may need to allow pop-ups.">
            <button
              role="switch"
              aria-checked={autoOpen}
              aria-labelledby="autoopen-label"
              aria-describedby="autoopen-desc"
              onClick={() => setAutoOpen(!autoOpen)}
              className={`relative h-6 w-11 shrink-0 rounded-full transition after:absolute after:-inset-y-2.5 after:inset-x-0 ${autoOpen ? "bg-fill" : "bg-mute"}`}
            >
              <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-card shadow-sm transition-all ${autoOpen ? "left-[1.375rem]" : "left-0.5"}`} />
            </button>
          </Row>
        </div>
      </section>

      <section aria-labelledby="privacy" className={section}>
        <h2 id="privacy" className={heading}>
          Cookies and privacy
        </h2>
        <div className={`${box} text-sm`}>
          <div className="p-4 sm:p-5">
            <p className="font-semibold">No tracking, so no cookie banner</p>
            <p className="mt-0.5 text-mute">
              No ads or analytics cookies. Page views are counted without cookies. Every cookie here is needed for something you do. The{" "}
              <a href="/privacy" className="font-medium text-ink underline decoration-edge-strong underline-offset-2 hover:decoration-accent">
                privacy policy
              </a>{" "}
              has the details.
            </p>
          </div>
          <details className="group p-4 sm:p-5">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-3 font-semibold [&::-webkit-details-marker]:hidden">
              What this site stores
              <ChevronDown className="h-4 w-4 text-mute transition group-open:rotate-180" aria-hidden />
            </summary>
            <p className="mt-3 font-medium">Cookies</p>
            <dl className="mt-2 grid gap-2">
              {COOKIES.map((c) => (
                <div key={c.what}>
                  <dt className="inline font-medium">{c.what}: </dt>
                  <dd className="inline text-mute">{c.why}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-4 font-medium">Saved in this browser only</p>
            <dl className="mt-2 grid gap-2">
              {[...LOCAL, ...(stored.profile ? [TICKS] : [])].map((c) => (
                <div key={c.key}>
                  <dt className="inline font-medium">{c.what}: </dt>
                  <dd className="inline text-mute">{c.why}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-2 text-mute">A few notes last only while the tab is open, such as whether the sign-in reminder was shown, and a random id for the tab with how it arrived, for the usage counts (see the privacy page); it is gone when you close the tab.</p>
            <p className="mt-2 text-mute">The bot check on some forms (Cloudflare Turnstile) sets no cookies on this site.</p>
          </details>
          {/* Only while the newsletter is live (useNewsletterOn). */}
          {newsletterOn && (
            <div className="p-4 sm:p-5" id="newsletter">
              <p className="font-semibold">The blog newsletter</p>
              <p className="mt-0.5 text-mute">
                If you sign up for new posts by email, your address goes to Kit (kit.com), the service that keeps the list and sends the emails; this site keeps no copy. Kit
                sends one confirm email, and nothing else comes until you confirm. The address is used for the newsletter alone, never shared or sold. Every email has an
                Unsubscribe link that works in one click. Kit counts opens and clicks of the emails.
              </p>
            </div>
          )}
          <Row id="forget" inline title="Forget my preferences" desc="Clears the choices saved in this browser. Your votes and sign-in stay.">
            <button type="button" onClick={forget} className={smallBtn} aria-describedby="forget-desc">
              {forgot ? "Forgotten" : "Forget"}
            </button>
          </Row>
        </div>
      </section>

      <section aria-labelledby="data" className={section}>
        <h2 id="data" className={heading}>
          Your data
        </h2>
        <div className={box}>
          <Row
            id="remove"
            title="Remove my portfolio"
            desc="First prove the site is yours: a link to your GitHub profile on it, or a short code you add to the page. With the code, you can hide its grade or remove it."
          >
            <a href="/claim" className={smallBtn}>
              Start
            </a>
          </Row>
          {session && session !== "loading" ? (
            <>
              <Row
                id="download"
                title="Download my data"
                desc={`A JSON file of everything stored about your account: votes, likes, lists, badges, quiz plays${stored.profile ? ", claims, your profile and your audits" : " and claims"}.`}
              >
                <a href="/api/account" download className={smallBtn}>
                  Download
                </a>
              </Row>
              <ProfileVisibility publicPage={stored.publicPage} />
              <ProfileFiles {...stored} />
              <DeleteAccount login={session.login} profile={stored.profile} />
            </>
          ) : (
            <Row id="data-signin" title="Your account's data" desc="Sign in to download everything stored about your account, or to delete it.">
              <button type="button" onClick={() => openSignIn(SHELL_SIGN_IN)} className={smallBtn}>
                Sign in
              </button>
            </Row>
          )}
        </div>
      </section>
    </div>
  );
}
