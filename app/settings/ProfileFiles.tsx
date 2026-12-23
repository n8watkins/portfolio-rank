"use client";

import { useEffect, useState } from "react";
import { ChevronDown, Download } from "lucide-react";

// The uploads of a presence profile and the screenshots of its audits, each
// downloadable on its own beside "Download my data" (which is JSON, so it
// cannot hold them). Asked for once the visitor is known to be signed in;
// nothing shows for an account with no profile, or while profiles are off.

type StoredFile = { label: string; name: string; url: string };
export type ProfileFilesState = { profile: boolean; files: StoredFile[]; audits: { startedAt: string; pictures: StoredFile[] }[] };

const NONE: ProfileFilesState = { profile: false, files: [], audits: [] };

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
    <li>
      <a
        href={file.url}
        download={file.name}
        className="group/file flex min-h-11 items-center justify-between gap-4 rounded-lg border border-edge px-3.5 py-2 text-sm transition hover:border-edge-strong"
      >
        <span className="min-w-0">
          <span className="font-semibold">{title}</span>
          {note && <span className="block truncate text-mute">{note}</span>}
        </span>
        <Download className="h-4 w-4 shrink-0 text-mute transition group-hover/file:text-ink" aria-hidden />
        <span className="sr-only">Download</span>
      </a>
    </li>
  );
}

export function ProfileFiles({ files, audits }: ProfileFilesState) {
  if (!files.length && !audits.length) return null;
  const pictures = audits.reduce((n, a) => n + a.pictures.length, 0);
  return (
    <div className="p-4 sm:p-5" data-testid="profile-files">
      <p className="font-semibold">Download my files</p>
      <p className="mt-0.5 text-sm text-mute">The files behind your profile and audits, as they are stored.</p>
      {files.length > 0 && (
        <ul className="mt-3 grid gap-2">
          {files.map((f) => (
            <FileLink key={f.url} file={f} title={f.label} note={f.name} />
          ))}
        </ul>
      )}
      {pictures > 0 && (
        <details className="group mt-3">
          <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 text-sm font-semibold [&::-webkit-details-marker]:hidden">
            Audit screenshots ({pictures})
            <ChevronDown className="h-4 w-4 text-mute transition group-open:rotate-180" aria-hidden />
          </summary>
          {audits.map((a) => (
            <div key={a.startedAt} className="mt-2">
              <p className="text-sm text-mute">Audit of {day(a.startedAt)}</p>
              <ul className="mt-2 grid gap-2">
                {a.pictures.map((p) => (
                  <FileLink key={p.url} file={p} title={p.label} />
                ))}
              </ul>
            </div>
          ))}
        </details>
      )}
    </div>
  );
}
