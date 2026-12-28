"use client";

import { useNewsletterStatus } from "./useNewsletterOn";
import { useBlogLive } from "@/components/shell/useBlogLive";
import { readersLine } from "@/lib/newsletter/count.mjs";
import { useState } from "react";
import { usePathname } from "next/navigation";
import { Mail } from "lucide-react";
import { EmailSignupForm } from "@/components/ui/EmailSignupForm";
import { eyebrow } from "@/components/ui/styles";
import { NOT_CHECKED, useHumanCheck } from "@/components/ui/useHumanCheck";

/** Where the form sits; sent to Kit as the sign-up's referrer (lib/newsletter/store.mjs cleanSource). */
export type SignupForm = "sidebar" | "after-post" | "blog" | "footer";


const ERRORS: Record<string, string> = {
  bad_email: "Enter an email address like you@example.com.",
  rate_limited: "That's a lot of sign-ups for now. Check your inbox for the last confirm email, or try again tomorrow.",
  turnstile_failed: NOT_CHECKED,
  email_unavailable: "We can't send email right now. Try again later.",
};

/**
 * The blog newsletter's sign-up (AUTOMATION.md "Newsletter"): an address,
 * then POST /api/newsletter/subscribe adds it to Kit, which emails a confirm link; nothing is sent
 * until it is used. Turnstile (action "newsletter") loads on first hover or
 * focus and stays invisible for most people. Two layouts: "stack" (a card
 * for the post's sidebar or the end of a post) and "wide" (text beside the
 * form, for /blog and the footer). Renders nothing until the newsletter is
 * known to be live (useNewsletterStatus: the build flag and the owner's
 * switch). From PUBLIC_COUNT_MIN confirmed subscribers it says how many
 * ("Join 37 readers."); below that, nothing about the count. Until the blog
 * has a published post it says so, and promises only the first one.
 */
export function NewsletterSignup({ form, layout = "stack", className = "" }: { form: SignupForm; layout?: "stack" | "wide"; className?: string }) {
  const path = usePathname() ?? "";
  const { on, readers } = useNewsletterStatus();
  if (!on) return null;
  // The blog's pages have their own sign-up, which the footer's would repeat
  // just below; so does a profile, whose rail has one (components/profile-next/Rail.tsx);
  // the admin and the newsletter's own pages need none.
  if (form === "footer" && (/^\/(blog|admin|newsletter)(\/|$)/.test(path) || /^\/p\/[^/]+\/?$/.test(path))) return null;
  return <Signup form={form} layout={layout} className={className} path={path} readers={readers} />;
}

/**
 * On its own, so that it goes when its page does: the footer stays in place
 * from page to page, and a sign-up still waiting for Cloudflare's check is
 * dropped only by the form going away.
 */
function Signup({ form, layout, className, path, readers }: { form: SignupForm; layout: "stack" | "wide"; className: string; path: string; readers: number | null }) {
  const { arm, disarm, token, renew, needsTick, widget } = useHumanCheck("newsletter", "we'll email you the link to confirm");
  const [done, setDone] = useState(false);
  // A page under /blog/ is a post or a tag of posts, whatever the check says.
  const hasPosts = useBlogLive() || /^\/blog\/./.test(path);
  // Once signed up, the form is gone and needs no check.
  const start = () => {
    if (!done) arm();
  };
  const id = `newsletter-${form}`;

  const signup = (
    <>
      <EmailSignupForm
        label="Email for new posts"
        button="Subscribe"
        busyLabel="Subscribing..."
        helper="We email you a link to confirm. Unsubscribe in one click from any email."
        success="Almost there: check your inbox and press Confirm. Nothing comes until you do."
        held={needsTick}
        onSubmit={async (email) => {
          arm();
          const turnstileToken = await token();
          // They went to another page meanwhile: nothing is sent, and this answer is shown nowhere.
          if (turnstileToken === undefined) return { ok: false, error: "" };
          try {
            const res = await fetch("/api/newsletter/subscribe", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ email: email(), source: window.location.pathname, form, ...(turnstileToken ? { turnstileToken } : {}) }),
            });
            if (res.ok) {
              setDone(true);
              disarm();
              return { ok: true };
            }
            renew(res.status);
            const b = await res.json().catch(() => ({}));
            return { ok: false, error: ERRORS[String(b.error)] ?? "That didn't work. Try again in a moment." };
          } catch {
            renew();
            return { ok: false, error: "We couldn't reach PortfolioRank. Check your connection; your address is still here." };
          }
        }}
      />
      {widget}
    </>
  );

  const intro = (
    <>
      <p className={`${eyebrow} flex items-center gap-1.5`}>
        <Mail className="h-3.5 w-3.5" aria-hidden /> Newsletter
      </p>
      <h2 id={id} className={`mt-2 font-bold tracking-tight text-balance ${layout === "wide" ? "text-xl sm:text-2xl" : "text-lg"}`}>
        {hasPosts ? "New posts by email" : "Get the first post by email"}
      </h2>
      <p className="mt-1.5 text-sm leading-relaxed text-mute text-pretty">
        {hasPosts
          ? "What the best developer portfolios do, from PortfolioRank's own data. One email a post, at most two a week."
          : "What the best developer portfolios do, from PortfolioRank's own data. No posts are out yet: sign up and we'll email you the first one, then one email a post, at most two a week."}
        {hasPosts && readers != null && (
          <>
            {" "}
            <span className="font-semibold text-ink" data-newsletter-readers={readers}>
              {readersLine(readers)}
            </span>
          </>
        )}
      </p>
    </>
  );

  if (layout === "wide") {
    const wide = (
      <section aria-labelledby={id} onFocus={start} onPointerEnter={start} className={`grid items-start gap-5 md:grid-cols-[minmax(0,1fr)_minmax(0,26rem)] md:gap-10 ${className}`} data-newsletter={form}>
        <div className="max-w-xl">{intro}</div>
        <div className="min-w-0">{signup}</div>
      </section>
    );
    // The footer's band runs edge to edge, with its line under it.
    return form === "footer" ? <div className="border-b border-edge">{wide}</div> : wide;
  }
  return (
    <section aria-labelledby={id} onFocus={start} onPointerEnter={start} className={`card p-5 ${className}`} data-newsletter={form}>
      {intro}
      <div className="mt-4">{signup}</div>
    </section>
  );
}
