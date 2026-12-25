"use client";

import { useState } from "react";
import { CircleAlert, ExternalLink } from "lucide-react";
import { btnGhost, btnPrimary, btnSecondary } from "@/components/ui/styles";

type Page = { raterId: string; handle: string; login: string; name: string; down: { reason: string; actor: string; at: string } | null };

const when = (iso: string) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/Los_Angeles" });

/** The public profile pages on /admin/presence: take one down with a reason, or allow it again (POST /api/admin/presence-takedowns). */
export function AdminTakedowns({ initial }: { initial: Page[] }) {
  const [pages, setPages] = useState(initial);
  const [asking, setAsking] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ raterId: string; text: string } | null>(null);

  const send = async (raterId: string, body: { action: "take_down"; reason: string } | { action: "allow" }) => {
    setBusy(true);
    setError(null);
    const res = await fetch("/api/admin/presence-takedowns", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ raterId, ...body }) }).catch(() => null);
    const b = res ? await res.json().catch(() => ({})) : {};
    if (res?.ok && Array.isArray(b.pages)) {
      setPages(b.pages);
      setAsking(null);
      setReason("");
    } else setError({ raterId, text: b.error === "unknown_profile" ? "That profile is gone. Reload the page." : "That didn't work. Try again in a moment." });
    setBusy(false);
  };

  if (!pages.length) return <p className="text-sm text-mute">No public pages yet.</p>;
  return (
    <ul className="divide-y divide-edge" aria-label="Public pages">
      {pages.map((p) => (
        <li key={p.raterId} className="py-3 first:pt-0 last:pb-0" data-public-page={p.handle}>
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <div className="min-w-0 flex-1 basis-56">
              <p className="break-words text-sm font-semibold">{p.name}</p>
              {p.down ? (
                <p className="break-all text-xs text-mute">/u/{p.handle}</p>
              ) : (
                <a href={`/u/${p.handle}`} target="_blank" rel="noopener" className="inline-flex min-h-9 items-center gap-1 break-all text-sm font-semibold text-accent underline-offset-4 hover:underline">
                  /u/{p.handle} <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden />
                </a>
              )}
            </div>
            {p.down ? (
              <button type="button" disabled={busy} onClick={() => send(p.raterId, { action: "allow" })} aria-label={`Allow ${p.login}'s page again`} className={btnSecondary}>
                Allow again
              </button>
            ) : (
              asking !== p.raterId && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setAsking(p.raterId);
                    setReason("");
                    setError(null);
                  }}
                  aria-label={`Take down ${p.login}'s page`}
                  className={btnSecondary}
                >
                  Take down
                </button>
              )
            )}
          </div>
          {p.down && (
            <p className="mt-1.5 break-words text-sm" data-down>
              Taken down: {p.down.reason}
              <span className="block text-xs text-mute">
                {when(p.down.at)} by {p.down.actor.replace(/^admin:/, "")}
              </span>
            </p>
          )}
          {!p.down && asking === p.raterId && (
            <form
              className="mt-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (reason.trim()) void send(p.raterId, { action: "take_down", reason });
              }}
            >
              <label className="block text-sm font-semibold">
                Reason (they will see it)
                <input
                  autoFocus
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  maxLength={200}
                  className="mt-1 block min-h-11 w-full rounded-lg border border-edge-strong bg-card px-3 text-base font-normal"
                />
              </label>
              <div className="mt-2 flex flex-wrap gap-2">
                <button type="submit" disabled={busy || !reason.trim()} className={btnPrimary}>
                  Take down
                </button>
                <button type="button" disabled={busy} onClick={() => setAsking(null)} className={btnGhost}>
                  Cancel
                </button>
              </div>
            </form>
          )}
          {error?.raterId === p.raterId && (
            <p role="alert" className="mt-2 flex items-start gap-1.5 text-sm text-down">
              <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> {error.text}
            </p>
          )}
        </li>
      ))}
    </ul>
  );
}
