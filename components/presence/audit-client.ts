"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { AuditStatus } from "@/lib/presence/audit/service";

// The browser's side of an account's audit (app/api/presence/audit): start
// one, follow it while it runs, and keep the fixes its owner ticked.
// The audit runs on the server whether or not this page is open; the page
// only reads how far it is, every two seconds.

export type { AuditStatus };
export type AuditView = NonNullable<AuditStatus["result"]>;
export type RunningAudit = NonNullable<AuditStatus["running"]>;
export type AuditStep = RunningAudit["steps"][number];
export type AuditFix = AuditView["fixes"][number];
export type AuditSurface = AuditView["surfaces"][string];

const POLL_MS = 2000;

const SAY: Record<string, string> = {
  signin_required: "You've been signed out. Sign in again and retry.",
  not_invited: "The audit is by invitation for now.",
  account_too_new: "Your GitHub account is too new to run an audit. Your profile is saved: come back once the account is a month old.",
  daily_limit: "That is today's audits used. Fix a few things and audit again tomorrow.",
  site_limit: "Today's audits are all taken. Come back tomorrow: your profile is saved and ready.",
  nothing_to_audit: "There is nothing to audit yet. Add your site or upload your resume first.",
  no_runner: "The audit could not be started. Nothing was counted against today's limit: try again in a minute.",
};

async function readStatus(after: number): Promise<AuditStatus | null> {
  try {
    const res = await fetch(`/api/presence/audit${after >= 0 ? `?after=${after}` : ""}`, { cache: "no-store" });
    return res.ok ? ((await res.json()) as AuditStatus) : null;
  } catch {
    return null;
  }
}

const lastSeq = (steps: AuditStep[]) => steps.reduce((max, s) => Math.max(max, s.seq), -1);

/** The account's audits as the page shows them, kept current while one runs. */
export function useAudit(initial: AuditStatus) {
  const [status, setStatus] = useState(initial);
  const [steps, setSteps] = useState<AuditStep[]>(initial.running?.steps ?? []);
  const [starting, setStarting] = useState(false);
  const [problem, setProblem] = useState("");
  const seen = useRef(lastSeq(initial.running?.steps ?? []));
  const runningId = status.running?.id ?? null;

  const take = useCallback((next: AuditStatus, fresh: boolean) => {
    const more = next.running?.steps ?? [];
    if (fresh) {
      seen.current = lastSeq(more);
      setSteps(more);
    } else {
      const added = more.filter((s) => s.seq > seen.current);
      if (added.length) {
        seen.current = lastSeq(added);
        setSteps((had) => [...had, ...added]);
      }
    }
    setStatus(next);
  }, []);

  useEffect(() => {
    if (!runningId) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      const next = await readStatus(seen.current);
      if (!live) return;
      // Another audit than the one being followed (started in another tab): start its steps over.
      if (next) take(next, Boolean(next.running && next.running.id !== runningId));
      if (!next || next.running) timer = setTimeout(tick, POLL_MS);
    };
    timer = setTimeout(tick, POLL_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [runningId, take]);

  /** Starts an audit; `email` is told once when it ends. */
  const start = useCallback(async (email = "") => {
    setStarting(true);
    setProblem("");
    try {
      const res = await fetch("/api/presence/audit", { method: "POST", ...(email.trim() ? { headers: { "content-type": "application/json" }, body: JSON.stringify({ email: email.trim() }) } : {}) });
      const body = (await res.json().catch(() => null)) as { id?: string; error?: string; message?: string } | null;
      // 409: one is already running (another tab). Follow that one.
      if (!res.ok && res.status !== 409) setProblem(body?.message ?? SAY[body?.error ?? ""] ?? "The audit could not be started. Try again.");
      const next = await readStatus(-1);
      if (next) take(next, true);
    } catch {
      setProblem("Couldn't reach PortfolioRank. Check your connection and try again.");
    } finally {
      setStarting(false);
    }
  }, [take]);

  /** Sets the address to tell when the running audit ends, or takes it back (null). Returns what went wrong, or "". */
  const setEmail = useCallback(
    async (email: string | null): Promise<string> => {
      try {
        const res = await fetch("/api/presence/audit/email", { method: email ? "PUT" : "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ audit: runningId, ...(email ? { email } : {}) }) });
        const body = (await res.json().catch(() => null)) as { email?: string | null; error?: string; message?: string } | null;
        if (!res.ok) return body?.message ?? SAY[body?.error ?? ""] ?? "That didn't save. Try again.";
        setStatus((had) => (had.running?.id === runningId ? { ...had, running: { ...had.running, email: body?.email ?? null } } : had));
        return "";
      } catch {
        return "Couldn't reach PortfolioRank. Check your connection and try again.";
      }
    },
    [runningId]
  );

  return { status, steps, starting, problem, start, setEmail };
}

// ------------------------------------------------------- fixes ticked as done
// Ticking a fix is the owner's own note, kept in this browser for this audit
// only: it never reaches the server and moves no score. The next audit looks
// again, and starts with nothing ticked.

const TICK_EVENT = "portfoliorank:presence-ticks";
const tickKey = (auditId: string) => `presence:ticks:${auditId}`;

function readTicks(auditId: string): string {
  try {
    return localStorage.getItem(tickKey(auditId)) ?? "[]";
  } catch {
    return "[]";
  }
}

/** The fixes of one audit its owner ticked as done, and a way to tick one. */
export function useTicks(auditId: string): [Set<string>, (fixId: string, done: boolean) => void] {
  const subscribe = useCallback((onChange: () => void) => {
    window.addEventListener("storage", onChange);
    window.addEventListener(TICK_EVENT, onChange);
    return () => {
      window.removeEventListener("storage", onChange);
      window.removeEventListener(TICK_EVENT, onChange);
    };
  }, []);
  const raw = useSyncExternalStore(
    subscribe,
    () => readTicks(auditId),
    () => "[]"
  );
  const ticks = useMemo(() => {
    try {
      const list: unknown = JSON.parse(raw);
      return new Set(Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : []);
    } catch {
      return new Set<string>();
    }
  }, [raw]);
  const set = useCallback(
    (fixId: string, done: boolean) => {
      const next = new Set(ticks);
      if (done) next.add(fixId);
      else next.delete(fixId);
      try {
        localStorage.setItem(tickKey(auditId), JSON.stringify([...next]));
      } catch {
        /* private mode: the tick just doesn't persist */
      }
      window.dispatchEvent(new Event(TICK_EVENT));
    },
    [auditId, ticks]
  );
  return [ticks, set];
}

/** A picture one of the account's audits took, by its id in the audit. */
export const shotUrl = (auditId: string, imageId: string) => `/api/presence/audit/shots/${encodeURIComponent(auditId)}/${encodeURIComponent(imageId)}`;
