"use client";

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { TURNSTILE_SITE_KEY } from "@/lib/site";

// Cloudflare Turnstile, managed mode with appearance "interaction-only": most
// visitors never see it, and it shows a checkbox only when Cloudflare wants
// one. Its script loads on intent (prefetchTurnstile on hover or focus of
// the form, or when the widget mounts), never on page load. The server
// checks the token with verifyTurnstile (lib/turnstile.ts) under the same
// action name.
//
// This is only the widget. A form uses it through useHumanCheck
// (components/ui/useHumanCheck.tsx), which knows when to wait for it.
//
// The box keeps Cloudflare's normal size: it is 300 px wide and shrinks to fit
// a narrower place, which their "flexible" size does not.
//
// When the widget can't load (blocked, offline, an unlisted host in local
// runs), onError fires; send the request anyway, and the server decides
// (it skips the check when no secret is set, and refuses otherwise).

type Widget = {
  render: (el: HTMLElement, opts: Record<string, unknown>) => string;
  reset: (id: string) => void;
  remove: (id: string) => void;
};

declare global {
  interface Window {
    turnstile?: Widget;
  }
}

const SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
let loading: Promise<Widget> | null = null;

function load(): Promise<Widget> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (loading) return loading;
  loading = new Promise<Widget>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = SRC;
    s.async = true;
    // Cleared, so that the next try loads it afresh.
    const fail = (why: string) => {
      loading = null;
      s.remove();
      reject(new Error(why));
    };
    s.onload = () => (window.turnstile ? resolve(window.turnstile) : fail("Turnstile did not start"));
    s.onerror = () => fail("Turnstile could not load");
    document.head.appendChild(s);
  });
  return loading;
}

/** Starts loading the script early (call on hover or focus of a form that needs it). */
export function prefetchTurnstile() {
  load().catch(() => {});
}

export type TurnstileHandle = { reset: () => void };

export const Turnstile = forwardRef<
  TurnstileHandle,
  {
    /** The action the server expects ("poll-vote", "signin-email", ...). */
    action: string;
    onToken: (token: string) => void;
    /** The token expired or the widget failed: clear any stored token. */
    onExpire?: () => void;
    /** The widget couldn't run. It tries again by itself after a while. */
    onError?: () => void;
    /** Cloudflare wants the visitor to tick the box: the token comes only after they do. */
    onInteractive?: () => void;
    className?: string;
  }
>(function Turnstile({ action, onToken, onExpire, onError, onInteractive, className = "" }, ref) {
  const box = useRef<HTMLDivElement>(null);
  const id = useRef<string | null>(null);
  // The latest callbacks, without re-rendering the widget when they change.
  const cb = useRef({ onToken, onExpire, onError, onInteractive });
  useEffect(() => {
    cb.current = { onToken, onExpire, onError, onInteractive };
  });

  // Moves on to load the script again when it didn't come the first time (offline for a moment, say).
  const [tries, setTries] = useState(0);
  useImperativeHandle(ref, () => ({
    reset: () => {
      if (id.current && window.turnstile) window.turnstile.reset(id.current);
      else setTries((n) => n + 1);
    },
  }));

  useEffect(() => {
    let alive = true;
    load()
      .then((t) => {
        if (!alive || !box.current) return;
        id.current = t.render(box.current, {
          sitekey: TURNSTILE_SITE_KEY,
          action,
          appearance: "interaction-only",
          theme: "dark",
          callback: (token: string) => cb.current.onToken(token),
          "expired-callback": () => cb.current.onExpire?.(),
          "before-interactive-callback": () => cb.current.onInteractive?.(),
          "unsupported-callback": () => cb.current.onError?.(),
          "error-callback": () => {
            cb.current.onExpire?.();
            cb.current.onError?.();
          },
        });
      })
      .catch(() => alive && cb.current.onError?.());
    return () => {
      alive = false;
      if (id.current && window.turnstile) window.turnstile.remove(id.current);
      id.current = null;
    };
  }, [action, tries]);

  return <div ref={box} className={className} />;
});
