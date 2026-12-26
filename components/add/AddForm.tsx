"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CircleCheck, Link2, Loader2, Plus } from "lucide-react";
import { btnPrimary } from "@/components/ui/styles";
import { useToolRequest } from "@/components/tools/useToolRequest";

const LOOKS_LIKE_URL = /^(https?:\/\/)?[^\s./]+\.[^\s]{2,}$/;

const STEPS = [
  "Loading your site",
  "Checking resume, GitHub, contact and project links",
  "Reading your link preview",
  "Running Lighthouse on a phone and a desktop",
  "Saving your profile",
];

/** The wait, told honestly: every check runs at once, Lighthouse takes about a minute. `since` is when they started, null until they have. */
function Running({ since }: { since: number | null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const secs = since === null ? 0 : Math.max(0, Math.floor((now - since) / 1000));
  // The fast checks finish in seconds; Lighthouse holds the last steps.
  const at = secs < 3 ? 0 : secs < 6 ? 1 : secs < 9 ? 2 : secs < 55 ? 3 : 4;
  return (
    <div role="status" aria-live="polite" className="card mt-6 p-5 text-left sm:p-6">
      <div className="flex items-center justify-between gap-3">
        <p className="flex items-center gap-2 font-semibold">
          <Loader2 className="h-4 w-4 animate-spin text-accent" aria-hidden /> Adding your portfolio
        </p>
        <span className="text-sm tabular-nums text-mute">{secs}s</span>
      </div>
      <ol className="mt-4 space-y-2.5">
        {STEPS.map((s, i) => (
          <li key={s} className={`flex items-center gap-2.5 text-sm transition ${i <= at ? "text-ink" : "text-mute"}`}>
            {i < at ? <CircleCheck className="h-4 w-4 text-up" aria-hidden /> : <span className={`mx-1 h-2 w-2 rounded-full ${i === at ? "attn-dot bg-accent" : "bg-edge-strong"}`} aria-hidden />}
            {s}
          </li>
        ))}
      </ol>
      <p className="mt-4 text-xs text-mute">Lighthouse loads your whole site twice, so this takes about a minute. Your profile opens when it&apos;s done.</p>
    </div>
  );
}

/**
 * "Add your portfolio": one address, every check at once (POST /api/add),
 * then the portfolio's profile, with its code checks and fix list.
 */
export function AddForm({ initialUrl = "" }: { initialUrl?: string }) {
  const id = useId();
  const router = useRouter();
  const [url, setUrl] = useState(initialUrl);
  const [error, setError] = useState("");
  const [already, setAlready] = useState<{ kind: "listed" | "added"; path: string } | null>(null);
  const [busy, setBusy] = useState(false);
  // When the checks started. Not the press: Cloudflare's box can come in between.
  const [since, setSince] = useState<number | null>(null);
  const { arm, post, needsTick, widget } = useToolRequest("add", "the checks start");
  const field = useRef<HTMLInputElement>(null);
  // The checks take about a minute: somebody who went to another page meanwhile stays there.
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  return (
    <form
      noValidate
      onFocus={arm}
      onPointerEnter={arm}
      onSubmit={async (e) => {
        e.preventDefault();
        const v = url.trim();
        if (!LOOKS_LIKE_URL.test(v)) {
          setError("Paste your portfolio's address, like yourname.dev.");
          return;
        }
        setError("");
        setAlready(null);
        setBusy(true);
        const r = await post<{ path: string; already?: "listed" | "added" }>("/api/add", () => {
          setSince(Date.now());
          // As the field says now: a typo can be corrected while Cloudflare's box waits.
          return { url: field.current?.value.trim() ?? v };
        });
        if (!here.current) return;
        // On PortfolioRank already: nothing ran, so say so with its profile.
        if (r.ok && r.data.already) setAlready({ kind: r.data.already, path: r.data.path });
        // Added: the form stays busy until the profile opens.
        else if (r.ok) return router.push(r.data.path);
        else setError(r.message);
        setBusy(false);
        setSince(null);
      }}
      aria-busy={busy}
      className="w-full text-left"
    >
      <label htmlFor={`${id}-url`} className="sr-only">
        Your portfolio address
      </label>
      <div className="flex flex-col gap-2 sm:flex-row">
        <div className="relative min-w-0 flex-1">
          <Link2 className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-mute" aria-hidden />
          <input
            ref={field}
            id={`${id}-url`}
            type="url"
            inputMode="url"
            autoComplete="url"
            spellCheck={false}
            placeholder="yourname.dev"
            value={url}
            readOnly={busy && !needsTick}
            onChange={(e) => {
              setUrl(e.target.value);
              setError("");
              setAlready(null);
            }}
            aria-invalid={!!error}
            aria-describedby={`${id}-note${error ? ` ${id}-error` : ""}`}
            className="h-12 w-full rounded-lg border border-edge bg-card pl-10 pr-3 text-[15px] outline-none transition placeholder:text-mute/80 focus:border-accent read-only:opacity-70"
          />
        </div>
        <button type="submit" disabled={busy} className={`${btnPrimary} h-12 px-6 text-[15px]`}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Plus className="h-4 w-4" aria-hidden />}
          {busy ? "Adding" : "Add my portfolio"}
        </button>
      </div>
      {error && (
        <p id={`${id}-error`} role="alert" className="mt-2 text-sm text-down">
          {error}
        </p>
      )}
      {already && (
        <p role="status" className="mt-2 flex items-center gap-2 text-sm">
          <CircleCheck className="h-4 w-4 shrink-0 text-up" aria-hidden />
          <span>
            {already.kind === "listed" ? "That portfolio is already listed." : "That portfolio was already added."}{" "}
            <a href={already.path} className="font-semibold text-accent underline-offset-4 hover:underline">
              See its profile
            </a>
          </span>
        </p>
      )}
      <p id={`${id}-note`} className="mt-2.5 text-xs text-mute">
        Free, no account. It gets a rank only after a person has looked at it; until then its page is unlisted and out of search engines.
      </p>
      {widget}
      {busy && !needsTick && <Running since={since} />}
    </form>
  );
}
