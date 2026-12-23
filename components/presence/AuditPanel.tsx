"use client";

import { useId, useState } from "react";
import { ArrowRight, Check, ChevronRight, Maximize2 } from "lucide-react";
import { Modal } from "@/components/Modal";
import { btnPrimary, btnSecondary } from "@/components/ui/styles";
import { auditMinutes, auditProgress } from "@/lib/presence/audit/estimate.mjs";
import type { PresenceView } from "@/lib/presence/profile/server";
import { shotUrl, useTicks, type AuditFix, type AuditStatus, type AuditStep, type AuditSurface, type AuditView, type RunningAudit } from "./audit-client";
import { mono, sectionEyebrow, sectionTitle, type Surface } from "./parts";

// An account's presence audit on its own profile (docs/PRESENCE-AUDIT.md
// "Running an audit for an account"), in the approved preview's three states:
//
//   StartAudit   nothing audited yet: the button that starts one, how long
//                it takes, what is sent to the AI, and an email when it ends
//   AuditLive    one is running: what it is doing now and for how long, the
//                picture it is looking at, the question it is asking, its
//                log, and each surface's state as it goes
//   AuditScore   the latest result: the score, its shape, the verdict and
//                each surface's score and reasons
//   AuditFixes   the fix list with its evidence, the rest, every check, what
//                to know before trusting it, and Re-audit
//
// Everything shown is the audit's own words and numbers (lib/presence/audit
// view.mjs ownerResult); nothing here scores or judges.

type SurfaceKey = Surface["key"];
type Picture = (id: string) => string | null;

const ORDER: SurfaceKey[] = ["site", "github", "photo", "together", "linkedin", "resume"];
const NAME: Record<string, string> = { site: "Site", github: "GitHub", photo: "Photo", together: "Everything together", linkedin: "LinkedIn", resume: "Resume" };
const EFFORT: Record<string, string> = { "5min": "5 min", "1hour": "1 hour", weekend: "a weekend" };
const STATUS_WORD: Record<string, string> = { pass: "pass", partial: "partial", fail: "fail", unsure: "unsure", not_checked: "not checked" };

const DAY = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const day = (iso: string | null | undefined) => {
  const at = iso ? new Date(iso) : null;
  return at && !Number.isNaN(at.getTime()) ? DAY.format(at) : "";
};

/** Where a picture the audit names can be shown from: one the capture stored, or one of the profile's two photos. */
function pictures(p: PresenceView, auditId: string, known: string[] | null): Picture {
  return (id) => {
    if (id === "avatar-github") return p.photo.github;
    if (id === "photo-upload") return p.photo.upload?.url ?? null;
    if (known && !known.includes(id)) return null;
    return shotUrl(auditId, id);
  };
}

function Delta({ by, className = "" }: { by: number; className?: string }) {
  if (!by) return null;
  return (
    <span className={`rounded-md px-1.5 py-1 font-mono text-[11px] font-bold leading-none tabular-nums ${by > 0 ? "bg-up/15 text-up" : "bg-down/15 text-down"} ${className}`}>
      {by > 0 ? "+" : "-"}
      {Math.abs(by)}
      <span className="sr-only"> since your last audit</span>
    </span>
  );
}

function Pips({ checks }: { checks: AuditSurface["checks"] }) {
  return (
    <span className="pp-pips" aria-hidden>
      {checks.map((c) => (
        <i key={c.id} className="pp-pip" data-s={c.status} title={`${STATUS_WORD[c.status]}: ${c.criterion}`} />
      ))}
    </span>
  );
}

const countLine = (counts: AuditSurface["counts"]) =>
  (["pass", "partial", "fail", "unsure", "not_checked"] as const)
    .filter((k) => counts?.[k])
    .map((k) => `${counts[k]} ${STATUS_WORD[k]}`)
    .join(" · ");

// ------------------------------------------------------------------- starting

/** A file no text came out of (a scan) has nothing to send. */
const hasText = (file: PresenceView["resume"]) => Boolean(file?.textChars);

/** The stages an audit of this profile would have (lib/presence/audit/run.mjs planAudit: GitHub and its avatar are always there). */
function planOf(p: PresenceView) {
  return [...(p.links.some((l) => l.kind === "site") ? (["site"] as const) : []), "github", "photo", ...(hasText(p.resume) ? (["resume"] as const) : []), ...(hasText(p.linkedin) ? (["linkedin"] as const) : []), "together", "critic"] as const;
}

/** What of this profile goes to the AI, in the reader's words, only what is there. */
function sentToAi(p: PresenceView): string {
  const sites = p.links.filter((l) => l.kind === "site").length;
  const parts = [
    ...(hasText(p.resume) ? ["the text of your resume"] : []),
    ...(hasText(p.linkedin) ? ["the text of your LinkedIn"] : []),
    ...(sites ? [`screenshots and text of your ${sites > 1 ? "sites" : "site"}`] : []),
    p.photo.source === "upload" ? "your photos" : sites ? "your GitHub avatar and any photo of you on your site" : "your GitHub avatar",
    "your public GitHub profile and projects",
    `the name${p.headline ? (p.linkedinGoal || p.targetRoles.length ? ", line and job goals" : " and line") : p.linkedinGoal || p.targetRoles.length ? " and job goals" : ""} you gave here`,
  ];
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/** Before an account's first result: who writes the audit and what it is sent. Starting it is the agreement. */
function SentNote({ p }: { p: PresenceView }) {
  const site = p.links.some((l) => l.kind === "site");
  return (
    <p className="mt-4 max-w-[68ch] text-[13.5px] leading-relaxed text-mute" data-testid="audit-consent">
      <b className="font-semibold text-ink">Claude, an AI made by Anthropic, writes the audit.</b> When you start it, Claude is sent {sentToAi(p)}. Email addresses and phone numbers in the text are hidden first
      {site ? "; one that shows in a screenshot can still be seen" : ""}.{" "}
      <a href="/privacy#profile" className="pp-link">
        Privacy
      </a>
    </p>
  );
}

const field =
  "h-11 w-full min-w-0 rounded-lg border border-edge-strong bg-card px-3 text-[15px] outline-none transition placeholder:text-mute focus-visible:border-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent aria-invalid:border-down";

export function StartAudit({ p, surfaces, limit, starting, problem, failed, onStart }: { p: PresenceView; surfaces: Surface[]; limit: AuditStatus["limit"]; starting: boolean; problem: string; failed: AuditStatus["failed"]; onStart: (email: string) => void }) {
  const [email, setEmail] = useState("");
  const emailId = useId();
  const usual = auditMinutes(planOf(p));
  const real = surfaces.filter((s) => s.key !== "together");
  const ready = real.filter((s) => s.state === "ready").length;
  const left = Math.max(0, limit.cap - limit.used);
  return (
    <form
      noValidate
      className="mt-5"
      onSubmit={(e) => {
        e.preventDefault();
        onStart(email);
      }}
    >
      {failed && <FailedNote failed={failed} />}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <button type="submit" disabled={starting || left === 0} className={btnPrimary} data-testid="audit-start">
          {starting ? <span className="pp-spin h-4 w-4 rounded-full border-2 border-current border-r-transparent" aria-hidden /> : null}
          {starting ? "Starting" : "Audit my presence"}
          {!starting && <ArrowRight className="h-4 w-4" aria-hidden />}
        </button>
        <p className={`${mono} leading-relaxed text-mute`}>
          {left === 0 ? "That is today's audits used. Come back tomorrow." : `Usually ${usual.from} to ${usual.to} minutes, longer if a part needs a second try. ${ready < real.length ? "What isn't ready is left out, not marked down." : ""}`}
        </p>
      </div>
      {problem && (
        <p role="alert" className="mt-2 text-[13px] font-medium text-down">
          {problem}
        </p>
      )}
      <SentNote p={p} />
      {left > 0 && (
        <div className="mt-4 max-w-md">
          <label htmlFor={emailId} className="text-sm font-medium">
            Email me when it&apos;s ready <span className="font-normal text-mute">(optional)</span>
          </label>
          <input id={emailId} type="email" inputMode="email" autoComplete="email" placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} aria-describedby={`${emailId}-help`} className={`mt-1.5 ${field}`} data-testid="audit-email" />
          <p id={`${emailId}-help`} className="mt-1.5 text-xs leading-relaxed text-mute">
            One email when it ends, then the address is erased.
          </p>
        </div>
      )}
    </form>
  );
}

function FailedNote({ failed }: { failed: NonNullable<AuditStatus["failed"]> }) {
  return (
    <p role="status" className="mb-4 rounded-lg border border-edge-strong bg-card px-3 py-2.5 text-[13.5px] leading-relaxed" data-testid="audit-failed">
      <b className="font-semibold">Your last audit did not finish.</b> {failed.error}
    </p>
  );
}

// -------------------------------------------------------------------- running

const RUN_STATE: Record<string, string> = { waiting: "waiting", looking: "looking now", failed: "could not be read" };

/** The address to email when the running audit ends: typed here, shown once it is kept, and taken back with one press. */
function EmailWhenReady({ email, onEmail }: { email: string | null; onEmail: (email: string | null) => Promise<string> }) {
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const id = useId();
  const save = async (value: string | null) => {
    setBusy(true);
    setProblem("");
    const wrong = await onEmail(value);
    setBusy(false);
    setProblem(wrong);
    if (!wrong) setTyped("");
  };
  const alert = problem && (
    <p id={`${id}-error`} role="alert" className="mt-1.5 text-[13px] font-medium text-down">
      {problem}
    </p>
  );
  if (email)
    return (
      <div data-testid="audit-email-kept">
        <p role="status" className="text-sm leading-relaxed">
          We&apos;ll email <b className="break-all font-semibold">{email}</b> once when it ends, then erase the address.{" "}
          <button type="button" onClick={() => void save(null)} disabled={busy} className="pp-link">
            Don&apos;t email me
          </button>
        </p>
        {alert}
      </div>
    );
  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (typed.trim()) void save(typed.trim());
        else setProblem("Enter an email address like you@example.com.");
      }}
      data-testid="audit-email-form"
    >
      <label htmlFor={id} className="text-sm font-medium">
        Email me when it&apos;s ready
      </label>
      <div className="mt-1.5 flex gap-2">
        <input id={id} type="email" inputMode="email" autoComplete="email" placeholder="you@example.com" value={typed} onChange={(e) => setTyped(e.target.value)} aria-invalid={problem ? true : undefined} aria-describedby={`${problem ? `${id}-error ` : ""}${id}-help`} className={field} data-testid="audit-email" />
        <button type="submit" disabled={busy} className={`${btnSecondary} shrink-0`}>
          Email me
        </button>
      </div>
      {alert}
      <p id={`${id}-help`} className="mt-1.5 text-xs leading-relaxed text-mute">
        One email when it ends, then the address is erased.
      </p>
    </form>
  );
}

export function AuditLive({ running, steps, surfaces, p, onEmail }: { running: RunningAudit; steps: AuditStep[]; surfaces: Surface[]; p: PresenceView; onEmail: (email: string | null) => Promise<string> }) {
  const time = auditProgress(running);
  const last = <K extends "narration" | "question" | "shot">(key: K) => {
    for (let i = steps.length - 1; i >= 0; i--) if (steps[i][key]) return steps[i];
    return null;
  };
  const narration = last("narration")?.narration ?? "Getting ready to read everything you've put online.";
  const question = last("question")?.question ?? null;
  const shotStep = last("shot");
  const picture = pictures(p, running.id, null);
  const log = steps.filter((s) => s.log).slice(-8);
  const read = Object.values(running.surfaces).filter((s) => s?.state === "read").length;
  return (
    <div className="mt-2" data-presence-state="running" data-testid="audit-live">
      <p className={`${mono} leading-relaxed text-mute`} data-testid="audit-time">
        <span className="text-ink">
          {time.soFar}, {time.usual}
        </span>{" "}
        · now {time.now} · {read} of {Object.keys(running.surfaces).length} read. You can leave this page; it carries on.
      </p>
      {time.quietMinutes > 0 ? (
        <p role="status" className="mt-3 rounded-lg border border-edge-strong bg-card px-3 py-2.5 text-[13.5px] leading-relaxed" data-testid="audit-quiet">
          <b className="font-semibold">Nothing has moved for {time.quietMinutes} minutes.</b> It may have been cut off. If it stays quiet for 25 minutes we stop it, say so here, and you can start again.
        </p>
      ) : (
        time.long && (
          <p role="status" className="mt-3 rounded-lg border border-edge-strong bg-card px-3 py-2.5 text-[13.5px] leading-relaxed" data-testid="audit-long">
            <b className="font-semibold">This one is taking longer than usual.</b> It is still working. When an answer comes back unfinished we ask again, and that adds several minutes.{running.email ? "" : " Leave an email below and close the page if you like."}
          </p>
        )
      )}
      <div className="mt-3 grid grid-cols-1 gap-x-9 gap-y-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] lg:items-start">
        <div className="min-w-0">
          <p key={narration} aria-live="polite" className="pp-in min-h-[2.2em] text-[28px] font-bold leading-[1.1] tracking-tight text-balance lg:text-[40px]" data-testid="audit-narration">
            {narration}
          </p>
          <Viewfinder key={shotStep?.shot ?? "none"} src={shotStep?.shot ? picture(shotStep.shot) : null} id={shotStep?.shot ?? null} capture={running.capture} />
          <p className="mt-2.5 flex min-h-[2.8em] items-baseline gap-2.5 text-[15px] leading-snug">
            <span className="flex-none font-mono text-[10.5px] font-medium uppercase tracking-[0.12em] text-accent">Asking</span>
            <span>{question ?? "Nothing yet: the checks that need no judgment run first."}</span>
          </p>
          <ul aria-label="What the audit has checked so far" className="pp-log mt-2.5 border-t border-edge pt-2" data-testid="audit-log">
            {log.map((s) => (
              <li key={s.seq} className={`pp-in grid grid-cols-[38px_minmax(0,1fr)] gap-2 ${mono} leading-snug text-ink/85`}>
                <span className={`pt-0.5 text-[10px] font-bold uppercase tracking-[0.08em] ${s.by === "ai" ? "text-accent" : "text-mute"}`}>{s.by === "ai" ? "AI" : "Code"}</span>
                <span className="min-w-0 break-words">{s.log}</span>
              </li>
            ))}
          </ul>
        </div>
        <div className="min-w-0">
        <EmailWhenReady email={running.email} onEmail={onEmail} />
        <ul aria-label="Each surface, as the audit reaches it" className="mt-6 border-t border-ink">
          {surfaces.map((s) => {
            const live = running.surfaces[s.key];
            const state = live ? live.state : "needs";
            return (
              <li key={s.key} className="border-b border-edge py-3.5" data-surface={s.key} data-state={state}>
                <div className="flex items-baseline gap-2.5">
                  <span className="text-base font-semibold tracking-tight">{s.name}</span>
                  <span className={`min-w-0 flex-1 truncate ${mono} text-[11.5px] text-mute`}>{s.src}</span>
                  {live?.state === "read" && live.score != null ? (
                    <span className="ml-auto text-[28px] font-bold leading-none tabular-nums tracking-tight">{live.score}</span>
                  ) : (
                    <span className={`ml-auto whitespace-nowrap font-mono text-[11px] font-medium uppercase tracking-[0.1em] ${state === "looking" ? "text-accent" : "text-mute"}`}>
                      {live ? (live.state === "read" ? "read" : RUN_STATE[live.state]) : "not in this audit"}
                    </span>
                  )}
                </div>
                {live ? (
                  <div className="pp-scale mt-2.5" data-active={live.state === "looking"} aria-hidden>
                    <i style={live.state === "read" && live.score != null ? { width: `${live.score}%` } : undefined} />
                  </div>
                ) : (
                  <div className="pp-meter-needs mt-2.5" aria-hidden />
                )}
              </li>
            );
          })}
        </ul>
        </div>
      </div>
    </div>
  );
}

/** What a picture of the audit is, in words (its id is the capture's file name). */
function pictureName(id: string): string {
  if (id === "avatar-github") return "your GitHub avatar";
  if (id === "photo-upload") return "your uploaded photo";
  if (id.startsWith("site-portrait")) return "a picture on your site";
  if (id.startsWith("also-")) return "your other site";
  if (id.startsWith("site-phone")) return id.endsWith("-top") ? "your site on a phone" : "your site on a phone, further down";
  if (id.startsWith("site-desktop")) return id.endsWith("-top") ? "your site on desktop" : "your site on desktop, further down";
  return id.replace(/-/g, " ");
}

function Viewfinder({ src, id, capture }: { src: string | null; id: string | null; capture: string }) {
  const [broken, setBroken] = useState(false);
  // A picture that failed before the page came alive fired its error with nobody listening.
  const failedEarly = (img: HTMLImageElement | null) => {
    if (img?.complete && img.naturalWidth === 0) setBroken(true);
  };
  const waiting = capture === "waiting" || capture === "wanted";
  const person = id === "avatar-github" || id === "photo-upload" || Boolean(id?.startsWith("site-portrait"));
  return (
    <div className="pp-view mt-4" data-live="true">
      {src && !broken ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="The picture the audit is looking at right now" data-fit={person ? "contain" : "cover"} ref={failedEarly} onError={() => setBroken(true)} />
      ) : (
        <p className={`absolute inset-0 grid place-items-center px-6 text-center ${mono} leading-relaxed text-mute`}>
          {waiting ? "A browser is opening your site and taking its screenshots. Reading what needs no browser meanwhile." : "Reading text: nothing to look at for this part."}
        </p>
      )}
      <i className="pp-scan" aria-hidden />
      {src && !broken && id && <span className="pp-view-tag">{pictureName(id)}</span>}
    </div>
  );
}

// ------------------------------------------------------------------ the score

function Hex({ scores }: { scores: Partial<Record<SurfaceKey, number | null>> }) {
  const keys: SurfaceKey[] = ["site", "github", "photo", "together", "resume", "linkedin"];
  const cx = 100;
  const cy = 100;
  const R = 72;
  const at = (i: number, r: number): [number, number] => {
    const a = -Math.PI / 2 + (i * Math.PI) / 3;
    return [cx + Math.cos(a) * r, cy + Math.sin(a) * r];
  };
  const pt = (xy: [number, number]) => `${xy[0].toFixed(1)},${xy[1].toFixed(1)}`;
  const ring = (f: number) => keys.map((_, i) => pt(at(i, R * f))).join(" ");
  const known = keys.map((k) => scores[k]).filter((v): v is number => typeof v === "number");
  const mean = known.length ? known.reduce((a, b) => a + b, 0) / known.length : 0;
  const points = keys.map((k, i) => {
    const v = scores[k];
    const miss = typeof v !== "number";
    return { k, i, miss, v, xy: at(i, (R * (miss ? mean : v)) / 100) };
  });
  // The dashed line runs through the surfaces not read, between the read ones on either side.
  const guesses: string[] = [];
  points.forEach((q, i) => {
    if (!q.miss) return;
    const before = points[(i + 5) % 6];
    const after = points[(i + 1) % 6];
    guesses.push(`${pt(before.xy)} ${pt(q.xy)} ${pt(after.xy)}`);
  });
  const solid: string[] = [];
  points.forEach((q, i) => {
    const next = points[(i + 1) % 6];
    if (!q.miss && !next.miss) solid.push(`${pt(q.xy)} ${pt(next.xy)}`);
  });
  const label = `Shape of your presence: ${keys.map((k) => `${NAME[k]} ${typeof scores[k] === "number" ? scores[k] : "not read"}`).join(", ")}.`;
  return (
    <div className="pp-hex" role="img" aria-label={label}>
      <svg viewBox="-52 -8 298 216" aria-hidden>
        <polygon className="pp-hex-ring" points={ring(1)} />
        <polygon className="pp-hex-ring" points={ring(0.5)} />
        {keys.map((k, i) => {
          const e = at(i, R);
          return <line key={k} className="pp-hex-axis" x1={cx} y1={cy} x2={e[0].toFixed(1)} y2={e[1].toFixed(1)} />;
        })}
        <polygon className="pp-hex-fill" points={points.map((q) => pt(q.xy)).join(" ")} />
        {solid.map((d) => (
          <polyline key={d} className="pp-hex-shape" points={d} />
        ))}
        {guesses.map((d) => (
          <polyline key={d} className="pp-hex-guess" points={d} />
        ))}
        {points.map((q) => (q.miss ? <circle key={q.k} className="pp-hex-open" cx={q.xy[0].toFixed(1)} cy={q.xy[1].toFixed(1)} r={4} /> : <circle key={q.k} className="pp-hex-dot" cx={q.xy[0].toFixed(1)} cy={q.xy[1].toFixed(1)} r={3} />))}
        {points.map((q) => {
          const l = at(q.i, R + 15);
          const anchor = Math.abs(l[0] - cx) < 4 ? "middle" : l[0] > cx ? "start" : "end";
          const dy = q.i === 0 ? -2 : q.i === 3 ? 9 : 3;
          return (
            <text key={q.k} className="pp-hex-lab" x={l[0].toFixed(1)} y={(l[1] + dy).toFixed(1)} textAnchor={anchor}>
              {q.k === "together" ? "TOGETHER" : NAME[q.k].toUpperCase()} <tspan className="pp-hex-num">{q.miss ? "?" : q.v}</tspan>
            </text>
          );
        })}
      </svg>
    </div>
  );
}

export function AuditScore({ result, changes, history, surfaces, failed }: { result: AuditView; changes: AuditStatus["changes"]; history: AuditStatus["history"]; surfaces: Surface[]; failed: AuditStatus["failed"] }) {
  const scores: Partial<Record<SurfaceKey, number | null>> = {};
  for (const k of ORDER) scores[k] = result.surfaces[k]?.status === "read" ? result.surfaces[k].score : null;
  const was = changes?.score.before ?? null;
  const overall = result.overall.score;
  const earlier = history.filter((h) => h.id !== result.id && h.score != null).slice(0, 4);
  return (
    <div className="mt-2" data-presence-state="audited" data-testid="audit-score">
      {failed && <FailedNote failed={failed} />}
      {result.notice && (
        <p role="status" className="mb-6 rounded-lg border border-edge-strong bg-card px-3 py-2.5 text-[13.5px] leading-relaxed" data-testid="audit-notice">
          <b className="font-semibold">This audit is missing a part.</b> {result.notice}
        </p>
      )}
      {/* The verdict is a few sentences, so it gets the full width under the number and the chart at every size. */}
      <div className="grid grid-cols-1 gap-x-10 gap-y-5 min-[720px]:grid-cols-[auto_minmax(0,300px)] min-[720px]:items-center min-[720px]:justify-start">
        <div>
          <p className="flex items-start gap-2 text-[112px] font-bold leading-[0.8] tracking-[-0.04em] tabular-nums lg:text-[168px]">
            <span data-testid="presence-score">{overall ?? "-"}</span>
            {was != null && overall != null && <Delta by={overall - was} className="mt-2 text-[13px]" />}
          </p>
          <p className={`mt-3.5 ${mono} leading-relaxed text-mute`}>
            out of 100 · audited {day(result.auditedAt)}
            <br />
            {result.overall.surfacesRead} of {result.overall.surfacesTotal} surfaces read
          </p>
        </div>
        <div className="order-3 mx-auto w-full max-w-[340px] min-[720px]:order-none">
          <Hex scores={scores} />
        </div>
        <div className="min-[720px]:col-span-2">
          <blockquote className="max-w-[34em] text-[22px] font-semibold leading-[1.25] tracking-tight text-pretty lg:text-[26px]" data-testid="audit-verdict">
            {result.headline}
          </blockquote>
          <p className={`mt-2.5 ${mono} text-[11.5px] leading-relaxed text-mute`}>
            {result.critic.ran
              ? `The AI's read of what it collected, checked by a second pass that threw out ${result.critic.removed} ${result.critic.removed === 1 ? "finding" : "findings"} for being generic, wrong, unkind or unproven.`
              : "The second pass that checks every finding could not run this time, so these findings are the first pass's, unreviewed."}
          </p>
        </div>
      </div>

      {changes && was != null && overall != null && (
        <p className="mt-6 flex flex-wrap items-center gap-x-3.5 gap-y-2 rounded-[10px] border border-edge-strong bg-card px-3.5 py-3" data-testid="audit-changes">
          <span className="inline-flex items-center gap-2 text-[30px] font-bold leading-none tabular-nums tracking-tight">
            {/* A score that did not move is shown once: the same number crossed out beside itself reads as a mistake. */}
            {overall !== was && (
              <>
                <s className="font-semibold text-mute decoration-1">{was}</s>
                <ArrowRight className="h-4 w-4 text-mute" aria-hidden />
                <span className="sr-only">to</span>
              </>
            )}
            {overall}
            <Delta by={overall - was} />
          </span>
          <span className={`${mono} text-[11.5px] leading-relaxed text-mute`}>
            {overall === was ? "no change " : ""}since {day(changes.auditedAt)}
            {ORDER.map((k) => {
              const c = changes.surfaces[k];
              const by = c && c.before != null && c.now != null ? c.now - c.before : 0;
              return by ? (
                <span key={k}>
                  {" · "}
                  {NAME[k]} <b className={by > 0 ? "text-up" : "text-down"}>{by > 0 ? `+${by}` : by}</b>
                </span>
              ) : null;
            })}
          </span>
        </p>
      )}

      <ul aria-label="Each surface's score" className="mt-6 border-t border-ink" data-testid="audit-ledger">
        {surfaces.map((s) => {
          const r = result.surfaces[s.key];
          const score = r?.status === "read" ? r.score : null;
          const c = changes?.surfaces[s.key];
          const before = c?.before ?? null;
          const base = score != null && before != null ? Math.min(score, before) : score;
          const potential = r?.potentialScore ?? null;
          return (
            <li key={s.key} className="border-b border-edge py-3.5 lg:grid lg:grid-cols-[220px_minmax(0,1fr)] lg:gap-x-7" data-surface={s.key} data-status={r?.status ?? "missing"}>
              <div className="flex items-baseline gap-2.5 lg:flex-col lg:gap-0.5">
                <span className="text-base font-semibold tracking-tight">{s.name}</span>
                <span className={`min-w-0 flex-1 truncate ${mono} text-[11.5px] text-mute lg:max-w-full lg:flex-none`}>{r?.status === "read" ? r.source : s.src}</span>
                {score != null ? (
                  <span className="ml-auto inline-flex items-center gap-2 whitespace-nowrap text-[32px] font-bold leading-[0.8] tabular-nums tracking-tight lg:ml-0 lg:mt-2 lg:text-[44px]">
                    {before != null && <Delta by={score - before} />}
                    {score}
                    <span className="sr-only"> out of 100</span>
                  </span>
                ) : (
                  <span className={`ml-auto whitespace-nowrap font-mono text-[11px] font-medium uppercase tracking-[0.1em] lg:ml-0 lg:mt-2 ${r?.status === "failed" ? "text-down" : "text-accent"}`}>
                    {r?.status === "failed" ? "could not be read" : r?.status === "read" ? "nothing to score" : "needs you"}
                  </span>
                )}
              </div>
              <div className="min-w-0">
                {score != null ? (
                  <div className="pp-scale mt-2.5 lg:mt-2" aria-hidden>
                    <i style={{ width: `${base ?? 0}%` }} />
                    {before != null && score > before && <b style={{ left: `${before}%`, width: `${score - before}%` }} />}
                    {potential != null && potential > score && <em style={{ left: `${score}%`, width: `${potential - score}%` }} />}
                  </div>
                ) : (
                  <div className="pp-meter-needs mt-3" aria-hidden />
                )}
                {r?.status === "read" && (
                  <>
                    <p className="mt-2.5 max-w-[62ch] text-sm leading-relaxed text-ink/85 text-pretty">
                      {r.summary}
                      {potential != null && score != null && potential > score && <span className="font-semibold text-accent"> About {potential} if your best real photo goes everywhere.</span>}
                    </p>
                    <p className={`mt-2.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 ${mono} text-[11px] text-mute`}>
                      <Pips checks={r.checks} />
                      <span>{countLine(r.counts)}</span>
                    </p>
                  </>
                )}
                {r?.status === "failed" && <p className="mt-2.5 max-w-[62ch] text-sm leading-relaxed text-ink/85">{r.error ?? "We tried and could not read this one. It is left out of your score, not marked down."}</p>}
                {(!r || r.status === "missing") && (
                  <p className="mt-2 text-sm">
                    {s.cta ? (
                      <a href={s.cta.href} className="pp-link">
                        {s.cta.label}
                      </a>
                    ) : (
                      <span className="text-mute">{r?.needs ?? "Left out of your score until we can read it."}</span>
                    )}
                  </p>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <p className={`mt-3 flex flex-wrap gap-x-4 gap-y-1.5 ${mono} text-[11px] text-mute`} aria-hidden>
        {(["pass", "partial", "fail", "unsure"] as const).map((s) => (
          <span key={s} className="inline-flex items-center gap-1.5">
            <i className="pp-pip" data-s={s} />
            {s}
          </span>
        ))}
        <span>one square per check</span>
      </p>
      {earlier.length > 0 && (
        <p className={`mt-3 ${mono} text-[11px] leading-relaxed text-mute`} data-testid="audit-history">
          Earlier audits: {earlier.map((h) => `${h.score} on ${day(h.auditedAt)}`).join(" · ")}
        </p>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ the fixes

type Shown = { src: string; caption: string; region: { x: number; y: number; w: number; h: number } | null };

function FixItem({ fix, n, done, onTick, picture, onOpen }: { fix: AuditFix; n: number | null; done: boolean; onTick: ((done: boolean) => void) | null; picture: Picture; onOpen: (shown: Shown) => void }) {
  const [copied, setCopied] = useState(false);
  const shots = fix.evidence.filter((e) => e.kind === "screenshot" && picture(e.source));
  const thumb = shots[0] ?? null;
  const thumbSrc = thumb ? picture(thumb.source) : null;
  const words = fix.evidence.filter((e) => e !== thumb);
  const gains = ORDER.filter((k) => fix.expectedGain?.[k]).map((k) => `${NAME[k]} +${fix.expectedGain[k]}`);
  return (
    <li className={`grid gap-x-2.5 border-b border-edge py-[18px] ${onTick ? "grid-cols-[34px_minmax(0,1fr)] lg:grid-cols-[44px_minmax(0,1fr)]" : "grid-cols-1"}`} data-fix={fix.id} data-done={done}>
      {onTick && (
        <button type="button" role="checkbox" aria-checked={done} aria-label={`Mark "${fix.title}" as done`} onClick={() => onTick(!done)} className="pp-tick mt-4">
          <Check className="h-[15px] w-[15px]" strokeWidth={2.6} aria-hidden />
        </button>
      )}
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1.5 font-mono text-[11px] font-medium uppercase leading-none tracking-[0.08em] text-mute">
          {n != null && <span className="font-bold text-accent">{String(n).padStart(2, "0")}</span>}
          <span>{NAME[fix.surface] ?? fix.surface}</span>
          <span className="pp-effort" data-e={fix.effort}>
            {EFFORT[fix.effort] ?? fix.effort}
          </span>
          {fix.thenEffort && (
            <span className="pp-effort" data-e={fix.thenEffort}>
              then {EFFORT[fix.thenEffort] ?? fix.thenEffort}
            </span>
          )}
          {fix.overallGain > 0 && (
            <span className="normal-case tracking-normal text-up" title={gains.join(", ")}>
              +{fix.overallGain} overall
            </span>
          )}
          {done && <span className="font-bold normal-case tracking-normal text-up">done, not verified yet</span>}
        </p>
        <h3 className={`mt-2 text-lg font-semibold leading-tight tracking-tight text-balance lg:text-[21px] ${done ? "text-mute line-through decoration-1" : ""}`}>{fix.title}</h3>
        <div className={`mt-3 grid items-start gap-3 ${thumbSrc ? "grid-cols-[112px_minmax(0,1fr)] min-[720px]:grid-cols-[168px_minmax(0,1fr)] min-[720px]:gap-4" : "grid-cols-1"}`}>
          {thumb && thumbSrc && (
            <button
              type="button"
              onClick={() => onOpen({ src: thumbSrc, caption: thumb.text, region: thumb.region ?? null })}
              aria-label={`Open the evidence: ${thumb.text.slice(0, 80)}`}
              className={`relative block aspect-[4/3] w-full overflow-hidden rounded border border-edge-strong bg-raised ${done ? "opacity-60 grayscale" : ""}`}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={thumbSrc} alt="" loading="lazy" className="absolute inset-0 h-full w-full object-cover object-top" />
              <span className="absolute bottom-1 right-1 grid h-5 w-5 place-items-center rounded bg-[var(--pp-shade)] text-white">
                <Maximize2 className="h-[11px] w-[11px]" aria-hidden />
              </span>
            </button>
          )}
          <div className="min-w-0 text-[13.5px] leading-snug text-ink/85">
            {thumb && <p>{thumb.text}</p>}
            {words.map((e, i) => (
              <p key={i} className={thumb || i ? "mt-1.5" : ""}>
                {e.kind === "quote" ? <q className="pp-quote">{e.text}</q> : e.text}
                <span className={`block ${mono} text-[11px] text-mute`}>
                  {e.kind === "quote" ? `quoted from ${e.source}` : e.kind === "measurement" ? `measured: ${e.source}` : `seen in ${pictureName(e.source)}`}
                </span>
              </p>
            ))}
          </div>
        </div>
        <details className="pp-fold mt-2.5">
          <summary className="inline-flex min-h-8 items-center gap-1.5 text-[13px] font-semibold text-accent">
            <ChevronRight className="h-3.5 w-3.5" aria-hidden />
            Why it matters and how to fix it
          </summary>
          <div className="grid gap-3 pb-0.5 pt-1.5 text-sm leading-relaxed text-ink/85">
            <div>
              <h4 className="mb-0.5 font-mono text-[10.5px] font-medium uppercase tracking-[0.12em] text-mute">Why it matters</h4>
              {fix.whyItMatters}
            </div>
            <div>
              <h4 className="mb-0.5 font-mono text-[10.5px] font-medium uppercase tracking-[0.12em] text-mute">{fix.peerComparison.measured ? "What top-ranked peers do" : "What others do (not measured)"}</h4>
              {fix.peerComparison.text}
            </div>
            <div>
              <h4 className="mb-0.5 font-mono text-[10.5px] font-medium uppercase tracking-[0.12em] text-mute">The fix</h4>
              {fix.fix}
              {fix.copyText && (
                <div className="pp-paste mt-2">
                  <span>{fix.copyText}</span>
                  <button
                    type="button"
                    className="pp-link justify-self-start font-sans text-[13px]"
                    onClick={() => {
                      void navigator.clipboard?.writeText(fix.copyText ?? "").then(
                        () => setCopied(true),
                        () => setCopied(false)
                      );
                    }}
                  >
                    {copied ? "Copied" : "Copy"}
                  </button>
                </div>
              )}
            </div>
          </div>
        </details>
      </div>
    </li>
  );
}

const FIVE = ["No", "One", "Two", "Three", "Four", "Five"];

export function AuditFixes({
  result,
  changes,
  limit,
  starting,
  problem,
  onStart,
  p,
}: {
  result: AuditView;
  changes: AuditStatus["changes"];
  limit: AuditStatus["limit"];
  starting: boolean;
  problem: string;
  onStart: () => void;
  p: PresenceView;
}) {
  const [ticks, tick] = useTicks(result.id);
  const [shown, setShown] = useState<Shown | null>(null);
  const picture = pictures(p, result.id, result.shots);
  const fixes = result.fixes;
  const quick = fixes.filter((f) => f.effort === "5min").length;
  const done = fixes.filter((f) => ticks.has(f.id)).length;
  const left = Math.max(0, limit.cap - limit.used);
  const read = ORDER.map((k) => result.surfaces[k]).filter((s) => s?.status === "read");
  const caveats = [...result.caveats, ...read.flatMap((s) => (s.caveats ?? []).map((c) => `${NAME[s.id]}: ${c}`))];
  const advice = result.surfaces.photo?.advice ?? [];
  return (
    <>
      <section id="fixes" aria-labelledby="fixes-title" className="scroll-mt-24" data-testid="audit-fixes">
        <p className={sectionEyebrow}>To do · ordered by impact for the effort</p>
        <h2 id="fixes-title" className={sectionTitle}>
          {fixes.length ? `${FIVE[fixes.length] ?? fixes.length} ${fixes.length === 1 ? "fix" : "fixes"}.` : "Nothing to fix first."}{" "}
          {fixes.length > 0 && quick > 0 && <span className="text-mute">{quick === fixes.length ? (quick === 1 ? "It takes five minutes." : "Each takes five minutes.") : `${FIVE[quick] ?? quick} ${quick === 1 ? "takes" : "take"} five minutes.`}</span>}
        </h2>

        {changes && changes.verified.length > 0 && (
          <ul aria-label="Fixes from your last audit that this one confirms" className="mt-4 grid gap-1.5 rounded-[10px] border border-edge-strong bg-card px-3.5 py-3" data-testid="audit-verified">
            {changes.verified.map((v) => (
              <li key={v.id} className="flex items-start gap-2 text-sm leading-snug">
                <Check className="mt-0.5 h-4 w-4 flex-none text-up" strokeWidth={2.6} aria-hidden />
                <span>
                  <b className="font-semibold text-up">Verified.</b> {v.title} <span className={`${mono} text-[11px] text-mute`}>{NAME[v.surface]}</span>
                </span>
              </li>
            ))}
          </ul>
        )}

        {fixes.length > 0 ? (
          <ol className="mt-4 border-t border-ink">
            {fixes.map((f, i) => (
              <FixItem key={f.id} fix={f} n={i + 1} done={ticks.has(f.id)} onTick={(d) => tick(f.id, d)} picture={picture} onOpen={setShown} />
            ))}
          </ol>
        ) : (
          <p className="mt-4 border-t border-ink pt-4 text-sm leading-relaxed text-ink/85">The audit found nothing it could prove and stand behind. That is a result too: re-audit after your next change.</p>
        )}

        <p className="mt-4 text-[12.5px] leading-snug text-mute">
          {done ? "Ticking a fix doesn't move your score. Re-audit and we look again." : "Tick what you've fixed, then re-audit. We look again and your score moves."}
        </p>
        <div className="pp-reaudit mt-2.5 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 rounded-xl border border-edge-strong bg-card py-2.5 pl-4 pr-2.5 shadow-[var(--card-drop)] lg:py-3.5 lg:pl-5 lg:pr-3.5" data-testid="audit-reaudit">
          <div className="min-w-0">
            <p className="text-sm font-semibold">
              <span data-testid="audit-done-count">{done}</span> of {fixes.length} marked done
            </p>
            <p className={`${mono} text-[11px] text-mute`}>{left === 0 ? "Today's audits are used. Re-audit tomorrow." : `${left} of ${limit.cap} audits left today`}</p>
          </div>
          <button type="button" onClick={onStart} disabled={starting || left === 0} className={btnPrimary} data-testid="audit-restart">
            {starting && <span className="pp-spin h-4 w-4 rounded-full border-2 border-current border-r-transparent" aria-hidden />}
            Re-audit
          </button>
          {problem && (
            <p role="alert" className="col-span-2 text-[13px] font-medium text-down">
              {problem}
            </p>
          )}
        </div>
        <p className="mt-2.5 text-[12.5px] leading-snug text-mute" data-testid="audit-consent-short">
          Claude, an AI made by Anthropic, reads what is on your profile again.{" "}
          <a href="/privacy#profile" className="pp-link">
            What it&apos;s sent
          </a>
        </p>
      </section>

      <section aria-labelledby="rest-title" data-testid="audit-rest">
        <p className={sectionEyebrow}>The rest of the audit</p>
        <h2 id="rest-title" className={sectionTitle}>
          Everything we checked, <span className="text-mute">and how sure we are.</span>
        </h2>
        <div className="mt-4 border-t border-ink">
          {result.alsoWorthDoing.length > 0 && (
            <details className="pp-fold border-b border-edge">
              <summary className="flex min-h-12 items-center gap-2 text-[15px] font-semibold">
                <ChevronRight className="h-4 w-4 text-accent" aria-hidden />
                Also worth doing
                <span className={`ml-auto ${mono} text-mute`}>{result.alsoWorthDoing.length}</span>
              </summary>
              <ul className="border-t border-edge">
                {result.alsoWorthDoing.map((f) => (
                  <FixItem key={f.id} fix={f} n={null} done={false} onTick={null} picture={picture} onOpen={setShown} />
                ))}
              </ul>
            </details>
          )}
          {advice.length > 0 && (
            <details className="pp-fold border-b border-edge">
              <summary className="flex min-h-12 items-center gap-2 text-[15px] font-semibold">
                <ChevronRight className="h-4 w-4 text-accent" aria-hidden />
                For a better photo
                <span className={`ml-auto ${mono} text-mute`}>{advice.length}</span>
              </summary>
              <ul className="grid gap-1.5 pb-4 text-sm leading-relaxed text-ink/85">
                {advice.map((a) => (
                  <li key={a} className="border-l-2 border-edge-strong pl-3">
                    {a}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {read.map((s) => (
            <details key={s.id} className="pp-fold border-b border-edge" data-checks={s.id}>
              <summary className="flex min-h-12 items-center gap-2 text-[15px] font-semibold">
                <ChevronRight className="h-4 w-4 flex-none text-accent" aria-hidden />
                <span className="min-w-0 truncate">Every check: {NAME[s.id]}</span>
                <span className={`ml-auto flex-none ${mono} text-[11px] text-mute`}>{countLine(s.counts)}</span>
              </summary>
              <ul className="grid gap-3 pb-4">
                {s.checks.map((c) => (
                  <li key={c.id} className="grid grid-cols-[14px_minmax(0,1fr)] gap-x-2.5">
                    <i className="pp-pip mt-1.5" data-s={c.status} aria-hidden />
                    <div className="min-w-0">
                      <p className="text-sm font-semibold leading-snug">
                        {c.criterion} <span className={`${mono} text-[11px] font-normal text-mute`}>{STATUS_WORD[c.status]} · judged by {c.by === "ai" ? "the AI" : "code"}</span>
                      </p>
                      {c.note && <p className="mt-0.5 break-words text-[13.5px] leading-relaxed text-ink/85">{c.note}</p>}
                    </div>
                  </li>
                ))}
              </ul>
            </details>
          ))}
        </div>

        <div className="mt-6" data-testid="audit-caveats">
          <h3 className="font-mono text-[10.5px] font-medium uppercase tracking-[0.12em] text-mute">Before you trust this</h3>
          <ul className="mt-2 grid gap-1.5 text-[13.5px] leading-relaxed text-ink/85">
            {caveats.map((c) => (
              <li key={c} className="border-l-2 border-edge-strong pl-3">
                {c}
              </li>
            ))}
            <li className="border-l-2 border-edge-strong pl-3">The score is the audit&apos;s reading of what it could collect on {day(result.auditedAt)}. A surface it could not read is left out, not marked down, and an AI wrote the judgments: check a finding against its evidence before acting on it.</li>
          </ul>
        </div>
      </section>

      <Modal open={Boolean(shown)} onClose={() => setShown(null)} title="Evidence" size="xl" className="presence-theme">
        {shown && (
          <>
            <div className="relative mt-3 overflow-hidden rounded-md border border-edge">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={shown.src} alt="The screenshot this finding is about" className="block h-auto w-full" />
              {shown.region && (
                <i
                  aria-hidden
                  className="absolute rounded-[3px] border-2 border-[var(--pp-line)] shadow-[0_0_0_200vmax_var(--pp-shade)]"
                  style={{ left: `${shown.region.x}%`, top: `${shown.region.y}%`, width: `${shown.region.w}%`, height: `${shown.region.h}%` }}
                />
              )}
            </div>
            <p className="mt-2.5 text-[13.5px] leading-relaxed text-ink/85">{shown.caption}</p>
          </>
        )}
      </Modal>
    </>
  );
}
