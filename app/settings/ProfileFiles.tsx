"use client";

import { useEffect, useState } from "react";
import { ChevronDown, Download } from "lucide-react";

// The uploads of a presence profile, and the screenshots and page copies of
// its audits, each downloadable on its own beside "Download my data" (which
// is JSON, so it cannot hold them). An upload can be removed here too: this
// is the one place that still can once an invitation is taken back. Asked for
// once the visitor is known to be signed in; nothing shows for an account
// with no profile, or while profiles are off.

type StoredFile = { label: string; name: string; url: string };
export type ProfileFilesState = { profile: boolean; publicPage: string | null; files: StoredFile[]; audits: { startedAt: string; pictures: StoredFile[]; pages: StoredFile[] }[] };

const NONE: ProfileFilesState = { profile: false, publicPage: null, files: [], audits: [] };

export function useProfileFiles(signedIn: boolean): ProfileFilesState {
  const [state, setState] = useState(NONE);
  useEffect(() => {
    if (!signedIn) return;
    let live = true;
    fetch("/api/account/files")
      .then((r) => (r.ok ? r.json() : NONE))
      .then((v: ProfileFilesState) => live && setState(v))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [signedIn]);
  return state;
}

const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });

function FileLink({ file, title, note }: { file: StoredFile; title: string; note?: string }) {
  return (
    <a
      href={file.url}
      download={file.name}
      className="group/file flex min-h-11 min-w-0 flex-1 items-center justify-between gap-4 rounded-lg border border-edge px-3.5 py-2 text-sm transition hover:border-edge-strong"
    >
      <span className="min-w-0">
        <span className="font-semibold">{title}</span>
        {note && <span className="block truncate text-mute">{note}</span>}
      </span>
      <Download className="h-4 w-4 shrink-0 text-mute transition group-hover/file:text-ink" aria-hidden />
      <span className="sr-only">Download</span>
    </a>
  );
}

const button = "inline-flex min-h-11 shrink-0 items-center rounded-lg border border-edge px-3.5 text-sm font-semibold transition hover:border-edge-strong disabled:opacity-50";

/** An upload: download it, or remove it, which asks once more first. */
function Upload({ file, onRemoved }: { file: StoredFile; onRemoved: () => void }) {
  const [state, setState] = useState<"idle" | "asking" | "busy" | "error">("idle");
  const remove = async () => {
    setState("busy");
    const ok = await fetch(file.url, { method: "DELETE" }).then((r) => r.ok || r.status === 404, () => false);
    if (ok) onRemoved();
    else setState("error");
  };
  return (
    <li>
      <div className="flex items-stretch gap-2">
        <FileLink file={file} title={file.label} note={file.name} />
        {(state === "idle" || state === "error") && (
          <button type="button" aria-label={`Remove ${file.label}`} onClick={() => setState("asking")} className={button}>
            Remove
          </button>
        )}
      </div>
      {(state === "asking" || state === "busy") && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
          <p className="w-full text-mute sm:mr-auto sm:w-auto">Delete this file for good?</p>
          <button type="button" autoFocus onClick={() => setState("idle")} disabled={state === "busy"} className={button}>
            Keep it
          </button>
          <button type="button" onClick={() => void remove()} disabled={state === "busy"} className={`${button} text-down`}>
            {state === "busy" ? "Deleting..." : "Delete it"}
          </button>
        </div>
      )}
      {state === "error" && (
        <p role="alert" className="mt-2 text-sm text-down">
          That didn&apos;t work. The file is still there; try again.
        </p>
      )}
    </li>
  );
}

/**
 * A public profile's way back to private, beside its files: for its owner once
 * an invitation is taken back, when /me no longer lets them in. Making it
 * public is only ever done on /me.
 */
export function ProfileVisibility({ publicPage }: { publicPage: string | null }) {
  const [state, setState] = useState<"public" | "busy" | "private" | "error">("public");
  if (!publicPage) return null;
  const makePrivate = async () => {
    setState("busy");
    const init = { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ visibility: "private" }) };
    setState(await fetch("/api/presence/profile", init).then((r) => (r.ok ? "private" : "error"), () => "error" as const));
  };
  const done = state === "private";
  return (
    <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6 sm:p-5" data-testid="profile-visibility">
      <div className="min-w-0">
        <p role="status" className="font-semibold">
          {done ? "Your profile is private." : "Your profile is public"}
        </p>
        <p className="mt-0.5 text-sm text-mute">
          {done ? (
            "Nobody else can open its page any more."
          ) : (
            <>
              Anyone can open{" "}
              <a href={publicPage} className="break-all underline underline-offset-2 hover:text-ink">
                {publicPage}
              </a>

              . Once it&apos;s private, only your profile page can make it public again.
            </>
          )}
        </p>
        {state === "error" && (
          <p role="alert" className="mt-2 text-sm text-down">
            That didn&apos;t work. Your profile is still public; try again.
          </p>
        )}
      </div>
      {!done && (
        <button type="button" onClick={() => void makePrivate()} disabled={state === "busy"} className={`${button} self-start sm:self-auto`}>
          {state === "busy" ? "Saving..." : "Make it private"}
        </button>
      )}
    </div>
  );
}

export function ProfileFiles({ files, audits }: ProfileFilesState) {
  const [removed, setRemoved] = useState<StoredFile[]>([]);
  if (!files.length && !audits.length) return null;
  const left = files.filter((f) => !removed.includes(f));
  const kept = audits.reduce((n, a) => n + a.pictures.length + a.pages.length, 0);
  return (
    <div className="p-4 sm:p-5" data-testid="profile-files">
      <p className="font-semibold">Download my files</p>
      <p className="mt-0.5 text-sm text-mute">The files behind your profile and audits, as they are stored.</p>
      {left.length > 0 && (
        <ul className="mt-3 grid gap-2">
          {left.map((f) => (
            <Upload key={f.url} file={f} onRemoved={() => setRemoved((r) => [...r, f])} />
          ))}
        </ul>
      )}
      <p role="status" className={removed.length ? "mt-3 text-sm text-mute" : "sr-only"}>
        {removed.length > 0 && `${removed[removed.length - 1].label} removed.`}
      </p>
      {kept > 0 && (
        <details className="group mt-3">
          <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 text-sm font-semibold [&::-webkit-details-marker]:hidden">
            Audit screenshots and page copies ({kept})
            <ChevronDown className="h-4 w-4 text-mute transition group-open:rotate-180" aria-hidden />
          </summary>
          {audits.map((a) => (
            <div key={a.startedAt} className="mt-2">
              <p className="text-sm text-mute">Audit of {day(a.startedAt)}</p>
              <ul className="mt-2 grid gap-2">
                {[...a.pictures, ...a.pages].map((p) => (
                  <li key={p.url} className="flex">
                    <FileLink file={p} title={p.label} />
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </details>
      )}
    </div>
  );
}
