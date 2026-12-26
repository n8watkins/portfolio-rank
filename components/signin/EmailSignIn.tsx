"use client";

import { useId, useRef, useState } from "react";
import { CircleAlert, MailCheck } from "lucide-react";
import { NOT_CHECKED, useHumanCheck } from "@/components/ui/useHumanCheck";

const ERRORS: Record<string, string> = {
  bad_email: "Enter an email address like you@example.com.",
  rate_limited: "That's a lot of links for now. Check your inbox for the last one, or try again in an hour.",
  turnstile_failed: NOT_CHECKED,
  email_unavailable: "We can't send email right now. Try again later, or continue with GitHub.",
};

/**
 * Email sign-in in the sign-in dialog (components/SignInModal): an address,
 * then POST /api/signin/email sends a one-time link that works for 15
 * minutes. After sending, the form becomes "Check your email" with the
 * address and a way to use another one.
 *
 * The dialog keeps this in the page while it is closed (`open` false), so the
 * address and "Check your email" are still there when it opens again. The form
 * itself goes: a link still waiting for Cloudflare's check when somebody
 * closes the dialog is not sent.
 */
export function EmailSignIn({ open, callbackUrl }: { open: boolean; callbackUrl: string }) {
  const [email, setEmail] = useState("");
  // Where the last link went, which is not always what the field says now.
  const [sentTo, setSentTo] = useState("");

  if (sentTo)
    return (
      <div role="status" className="pop-in rounded-xl border border-up/40 bg-up/10 p-4 text-left">
        <p className="flex items-center gap-2 font-semibold">
          <MailCheck className="h-5 w-5 shrink-0 text-up" aria-hidden /> Check your email
        </p>
        <p className="mt-1 text-sm text-mute">
          We sent a sign-in link to <span className="font-medium text-ink">{sentTo}</span>. It works once, for 15 minutes. You can close this window.
        </p>
        <button type="button" onClick={() => setSentTo("")} className="mt-2 min-h-11 text-sm font-semibold text-accent underline-offset-4 hover:underline">
          Use a different email
        </button>
      </div>
    );
  return open ? <EmailForm email={email} onEmail={setEmail} callbackUrl={callbackUrl} onSent={setSentTo} /> : null;
}

/** Turnstile loads on first focus and stays invisible for most people; the address is kept on any error. */
function EmailForm({ email, onEmail, callbackUrl, onSent }: { email: string; onEmail: (email: string) => void; callbackUrl: string; onSent: (email: string) => void }) {
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { arm, token, renew, needsTick, widget } = useHumanCheck("signin-email", "we'll send your link");

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    arm();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setError(ERRORS.bad_email);
      return;
    }
    setError(null);
    setBusy(true);
    const turnstileToken = await token();
    if (turnstileToken === undefined || !field.current) return;
    // As the field says now: a typo can be corrected while Cloudflare's box waits.
    const value = field.current.value.trim();
    try {
      const res = await fetch("/api/signin/email", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: value, callbackUrl, ...(turnstileToken ? { turnstileToken } : {}) }),
      });
      if (res.ok) return onSent(value);
      renew(res.status);
      const b = (await res.json().catch(() => ({}))) as { error?: string };
      setError(ERRORS[b.error ?? ""] ?? "That didn't work. Try again in a moment.");
    } catch {
      renew();
      setError("We couldn't reach PortfolioRank. Check your connection; your address is still here.");
    }
    setBusy(false);
  };

  return (
    <form noValidate onSubmit={submit} onFocus={arm} onPointerEnter={arm} className="text-left" aria-busy={busy}>
      <label htmlFor={`${id}-email`} className="sr-only">
        Email address
      </label>
      <input
        ref={field}
        id={`${id}-email`}
        type="email"
        inputMode="email"
        autoComplete="email"
        placeholder="you@example.com"
        value={email}
        readOnly={busy && !needsTick}
        onChange={(e) => {
          onEmail(e.target.value);
          if (error) setError(null);
        }}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        className="h-11 w-full rounded-lg border border-edge-strong bg-card px-3 text-sm outline-none transition focus:border-accent focus:ring-2 focus:ring-accent/25"
      />
      {error && (
        <p id={`${id}-error`} role="alert" className="mt-1.5 flex items-start gap-1.5 text-sm text-down">
          <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> {error}
        </p>
      )}
      <button
        type="submit"
        disabled={busy}
        className="mt-2 flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-edge-strong bg-card px-4 py-2.5 text-sm font-semibold transition hover:border-accent/60 disabled:opacity-60"
      >
        {busy ? "Sending..." : "Email me a sign-in link"}
      </button>
      {widget}
    </form>
  );
}
