"use client";

import { useState } from "react";
import { CircleAlert, Plus } from "lucide-react";
import { btnPrimary, btnSecondary } from "@/components/ui/styles";

type Invite = { login: string; addedAt: string; usedAt: string | null };

const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/Los_Angeles" });

/** The invite list: add a GitHub username, see who has come in, take one back (POST /api/admin/presence-invites). */
export function PresenceInvites({ initial }: { initial: Invite[] }) {
  const [invites, setInvites] = useState(initial);
  const [login, setLogin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async (action: "add" | "remove", name: string) => {
    setBusy(true);
    setError(null);
    const res = await fetch("/api/admin/presence-invites", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action, login: name }) }).catch(() => null);
    const b = res ? await res.json().catch(() => ({})) : {};
    if (res?.ok && Array.isArray(b.invites)) {
      setInvites(b.invites);
      if (action === "add") setLogin("");
    } else setError(b.error === "bad_login" ? "That is not a GitHub username." : "That didn't work. Try again in a moment.");
    setBusy(false);
  };

  return (
    <div>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (login.trim()) void send("add", login);
        }}
      >
        <label className="min-w-0 flex-1 basis-56 text-sm font-semibold">
          GitHub username
          <input
            value={login}
            onChange={(e) => setLogin(e.target.value)}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            maxLength={40}
            className="mt-1 block min-h-11 w-full rounded-lg border border-edge-strong bg-card px-3 text-base font-normal"
          />
        </label>
        <button type="submit" disabled={busy || !login.trim()} className={btnPrimary}>
          <Plus className="h-4 w-4" aria-hidden /> Invite
        </button>
      </form>
      {error && (
        <p role="alert" className="mt-2 flex items-start gap-1.5 text-sm text-down">
          <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> {error}
        </p>
      )}
      {invites.length ? (
        <ul className="mt-4 divide-y divide-edge" aria-label="Invited">
          {invites.map((i) => (
            <li key={i.login} className="flex items-center justify-between gap-3 py-2.5" data-invite={i.login}>
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold">{i.login}</p>
                <p className="text-xs text-mute">{i.usedAt ? `Came in ${day(i.usedAt)}` : `Invited ${day(i.addedAt)}, not in yet`}</p>
              </div>
              <button type="button" disabled={busy} onClick={() => send("remove", i.login)} aria-label={`Remove ${i.login}`} className={btnSecondary}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-4 text-sm text-mute">Nobody is invited yet. You always have access yourself.</p>
      )}
    </div>
  );
}
