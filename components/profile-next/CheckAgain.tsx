"use client";

import { useEffect, useState } from "react";
import r from "./report.module.css";
import { eventHeaders } from "@/lib/events/client";

// "Check again", beside "How we check". Checking a site again is the verified
// owner's re-check (app/api/recheck: every check again, at most once an
// hour). For the owner this is that button; for anyone else, and while it
// loads, it is a link to the claim page, where an owner proves the site is
// theirs. With the tools off (`enabled` false) there is no re-check to ask
// about: the link.
//
// A good re-check reloads the page with the new results. The speed numbers
// (Lighthouse) and the screenshots come from the daily job, so they update
// within a day: the answer says so, and that notice is kept across the reload
// (sessionStorage, shown once) so the owner reads it on the new page.

const noticeKey = (url: string) => `recheck-notice:${url}`;
const SPEED_NOTICE = "Re-checked. Speed numbers and screenshots update within a day.";

/** Keeps a good re-check's notice for the reloaded page (the claim panel's own Check again uses it too). */
export function rememberRecheckNotice(url: string, message?: string) {
  try {
    sessionStorage.setItem(noticeKey(url), message ?? SPEED_NOTICE);
  } catch {
    // Without storage the page reloads without the notice.
  }
}

/** `claimHref`: where a visitor who isn't the owner goes to claim it (the profile's own claim panel with CLAIMS_ENABLED, else /claim). */
export function CheckAgain({ url, enabled, claimHref }: { url: string; enabled: boolean; claimHref?: string }) {
  const [state, setState] = useState<{ owner: boolean; nextAt: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    fetch(`/api/recheck?url=${encodeURIComponent(url)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((v) => {
        if (!alive || !v) return;
        setState(v);
        // The notice a re-check left before it reloaded the page: shown once.
        try {
          const saved = sessionStorage.getItem(noticeKey(url));
          if (saved) {
            sessionStorage.removeItem(noticeKey(url));
            setNotice(saved);
          }
        } catch {
          // Storage may be blocked: the notice is a courtesy.
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [url, enabled]);

  if (!state?.owner) {
    return (
      <a className={r.methodA} href={claimHref ?? `/claim?url=${encodeURIComponent(url)}`} title="The site's owner can check it again after claiming it">
        Check again
      </a>
    );
  }
  // nextAt is only set while the hour has not passed (GET /api/recheck).
  const wait = state.nextAt ? new Date(state.nextAt) : null;
  return (
    <>
      <button
        type="button"
        className={r.methodA}
        disabled={busy || Boolean(wait)}
        onClick={async () => {
          setBusy(true);
          setSaid("");
          const res = await fetch("/api/recheck", { method: "POST", headers: { "content-type": "application/json", ...eventHeaders() }, body: JSON.stringify({ url }) }).catch(() => null);
          const body = (await res?.json().catch(() => ({}))) as { message?: string; nextAt?: string };
          if (res?.ok) {
            rememberRecheckNotice(url, body?.message);
            return window.location.reload();
          }
          setBusy(false);
          setSaid(body?.message ?? "Couldn't check again. Try again later.");
          if (body?.nextAt) setState({ owner: true, nextAt: body.nextAt });
        }}
      >
        {busy ? "Checking, about a minute" : "Check again"}
      </button>
      {wait && !busy && <span> (again at {wait.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })})</span>}
      {notice && !busy && !said && (
        <span role="status" className={r.methodSaid}>
          {" "}
          {notice}
        </span>
      )}
      {said && (
        <span role="alert" className={r.methodSaid}>
          {" "}
          {said}
        </span>
      )}
    </>
  );
}
