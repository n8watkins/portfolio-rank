"use client";

import "./presence.css";
import { useId, useState } from "react";
import { Camera, Check, FileText, Link2, Lock, Pencil, Unlock, X } from "lucide-react";
import { Modal } from "@/components/Modal";
import { CopyButton } from "@/components/ui/CopyButton";
import { GH_PATH, LI_PATH, SocialIcon } from "@/components/ui/social-icons";
import { btnPrimary, btnSecondary } from "@/components/ui/styles";
import { LIMITS } from "@/lib/presence/profile/rules.mjs";
import type { PresenceDocument, PresenceView, SiteRank } from "@/lib/presence/profile/server";
import { type AuditStatus, useAudit } from "./audit-client";
import { AuditFixes, AuditLive, AuditScore, StartAudit } from "./AuditPanel";
import { type Result, deleteFile, fileSize, patchProfile, preparePhoto, uploadFile } from "./client";
import { LinksRow, Portrait, RankBlock, mono, sectionEyebrow, sectionTitle, surfacesOf } from "./parts";
import { ScoreSection } from "./ScoreSection";

// The signed-in visitor's own presence profile (/me with
// PRESENCE_PROFILE_ENABLED on), after the approved preview: who you are on
// the left (photo, name, one line, links, your site's rank), and on the right
// the presence score's place (./ScoreSection.tsx: "not audited yet" with the
// button that starts an audit, then the audit as it runs and its result,
// ./AuditPanel.tsx), the two things only the owner knows, the two surfaces
// nobody can read without them (LinkedIn and the resume) and who can see the
// page. Every control saves at once through app/api/presence and shows the
// profile the server answers with.
//
// On a phone the photo and name come first, then the score, then the rest of
// "who you are": the two column wrappers dissolve (max-lg:contents) and the
// parts are ordered by `order-*`, so the score starts inside the first screen.

type Area = "photo" | "line" | "links" | "linkedin" | "resume" | "goal" | "roles" | "visibility";

const input = "h-11 w-full min-w-0 rounded-lg border border-edge-strong bg-bg px-3 text-[15px] text-ink placeholder:text-mute";
const fieldLabel = "block text-sm font-semibold";
const small = "text-[13px] leading-relaxed text-mute";
const slotCard = "scroll-mt-24 rounded-2xl border-[1.5px] border-dashed border-edge-strong bg-card p-4 sm:p-5";
const GOALS: { value: string; label: string }[] = [
  { value: "full_time", label: "A full-time role" },
  { value: "contract", label: "Contract work" },
  { value: "customers", label: "Customers" },
];

function Problem({ children }: { children?: string }) {
  if (!children) return null;
  return (
    <p role="alert" className="mt-2 text-sm font-medium text-down">
      {children}
    </p>
  );
}

/** A file chooser that looks like the page's buttons: the input is there for keyboards and screen readers, the label is what shows. */
function FilePick({
  label,
  accept,
  capture,
  disabled,
  onFile,
  primary = false,
  testId,
}: {
  label: string;
  accept: string;
  capture?: "user";
  disabled: boolean;
  onFile: (file: File) => void;
  primary?: boolean;
  testId?: string;
}) {
  return (
    <label className="relative inline-flex">
      <input
        type="file"
        accept={accept}
        capture={capture}
        disabled={disabled}
        data-testid={testId}
        className="sr-only"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) onFile(file);
        }}
      />
      <span className={`${primary ? btnPrimary : btnSecondary} cursor-pointer ${disabled ? "pointer-events-none opacity-50" : ""}`}>{label}</span>
    </label>
  );
}

/** What we hold of an uploaded document, said plainly, with a way to see it and to remove it. */
function Held({ doc, what, busy, onRemove }: { doc: PresenceDocument; what: string; busy: boolean; onRemove: () => void }) {
  const exported = doc.format === "linkedin-text";
  return (
    <div className="mt-3 rounded-lg bg-raised p-3 text-sm" data-testid={`held-${what}`}>
      <p className="flex items-start gap-2 font-semibold text-up">
        <Check className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
        <span className="min-w-0 break-words">
          {exported ? `Kept from ${doc.name}` : doc.name}
          <span className={`ml-2 whitespace-nowrap ${mono} font-normal text-mute`}>{fileSize(doc.bytes)}</span>
        </span>
      </p>
      {exported ? (
        <p className="mt-1.5 text-[13px] leading-relaxed text-ink/85">
          We kept {doc.kept?.length ? doc.kept.join(", ") : "your profile's text"}, without your address, birth date, zip code or messenger names. Everything else in the upload was
          discarded unread, and the file itself is not stored.
        </p>
      ) : (
        <p className="mt-1.5 text-[13px] leading-relaxed text-ink/85">
          {doc.textChars
            ? `Stored privately. We read ${doc.textChars.toLocaleString("en-US")} characters of text from it.`
            : "Stored privately. No text could be read from it: a scanned PDF has none, so export it from the app you wrote it in if you can."}
        </p>
      )}
      <p className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-[13px]">
        <a href={doc.url} className="pp-link">
          {exported ? "See what we kept" : "Download"}
        </a>
        <button type="button" className="pp-link" disabled={busy} onClick={onRemove}>
          Remove {what}
        </button>
      </p>
    </div>
  );
}

export function PresenceProfile({ initial, initialAudit, rank, publicBase, addHref }: { initial: PresenceView; initialAudit: AuditStatus; rank: SiteRank | null; publicBase: string; addHref: string | null }) {
  const [p, setP] = useState(initial);
  const audit = useAudit(initialAudit);
  const { running, result } = audit.status;
  const [busy, setBusy] = useState<Area | null>(null);
  const [problems, setProblems] = useState<Partial<Record<Area, string>>>({});
  const [said, setSaid] = useState("");
  const [open, setOpen] = useState<"photo" | "edit" | "links" | null>(null);
  const [line, setLine] = useState("");
  const [role, setRole] = useState("");
  const lineId = useId();
  const roleId = useId();

  /** Runs one change: the area is busy until the server answers, then shows the new profile or the reason it didn't save. */
  async function run(area: Area, call: Promise<Result>, done: string): Promise<boolean> {
    setBusy(area);
    setProblems((now) => ({ ...now, [area]: undefined }));
    const out = await call;
    setBusy(null);
    if ("profile" in out) {
      setP(out.profile);
      setSaid(done);
      return true;
    }
    setProblems((now) => ({ ...now, [area]: out.message }));
    return false;
  }

  async function choosePhoto(file: File) {
    setBusy("photo");
    setProblems((now) => ({ ...now, photo: undefined }));
    let jpeg: Blob;
    try {
      jpeg = await preparePhoto(file);
    } catch (e) {
      setBusy(null);
      setProblems((now) => ({ ...now, photo: (e as Error).message }));
      return;
    }
    if (await run("photo", uploadFile("photo", jpeg, "photo.jpg"), "Photo uploaded. It's the one in use now.")) setOpen(null);
  }

  /** Closes a dialog, and with it whatever it last said went wrong. */
  function close() {
    setOpen(null);
    setProblems((now) => ({ ...now, photo: undefined, line: undefined, links: undefined }));
  }

  const surfaces = surfacesOf(p);
  const down = p.takenDown;
  const isPublic = p.visibility === "public" && !down;
  const realPhoto = p.photo.source === "upload";
  const missing = [p.linkedin, p.resume].filter((d) => !d).length;
  const publicUrl = `${publicBase}/u/${p.handle}`;
  const site = p.links.find((l) => l.kind === "site");

  return (
    <div className="presence-theme presence-page">
      <div className="mx-auto w-full max-w-[1180px] px-4 pb-20 pt-5 sm:px-6 lg:pt-8">
        <p className="sr-only" role="status" aria-live="polite">
          {said}
        </p>

        <div className="mb-5 flex flex-wrap items-center gap-x-4 gap-y-2 lg:mb-8">
          <p className={`${mono} text-mute`}>PortfolioRank / your profile</p>
          <a href="/profile" className={`${mono} text-mute underline underline-offset-4 hover:text-ink`}>
            Votes, likes and lists
          </a>
          <a
            href="#privacy"
            aria-label={`Your profile is ${down ? "taken down" : isPublic ? "public" : "private"}. Go to who can see this.`}
            data-testid="visibility-pill"
            className={`ml-auto inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-semibold ${isPublic ? "border-accent bg-accent-soft text-accent" : "border-edge-strong bg-card"}`}
          >
            {isPublic ? <Unlock className="h-3.5 w-3.5" aria-hidden /> : <Lock className="h-3.5 w-3.5" aria-hidden />}
            {down ? "Taken down" : isPublic ? "Public" : "Private"}
          </a>
        </div>

        {down && (
          <p className="mb-5 break-words rounded-lg border border-edge-strong bg-card px-3 py-2.5 text-sm leading-relaxed lg:mb-8" data-testid="taken-down">
            Your public page was taken down: {down}
          </p>
        )}

        <div className="grid grid-cols-1 gap-7 lg:grid-cols-[320px_minmax(0,1fr)] lg:items-start lg:gap-16">
          <div className="max-lg:contents lg:sticky lg:top-24 lg:grid lg:grid-cols-1 lg:gap-5">
            {/* ---------------- who you are: photo and name ---------------- */}
            <section aria-label="Who you are" className="order-1 grid grid-cols-[104px_minmax(0,1fr)] items-end gap-4 lg:grid-cols-1 lg:items-start lg:gap-5">
              <div className="relative w-[104px] lg:w-[232px]">
                <Portrait src={p.photo.url} alt={realPhoto ? `${p.displayName}, the photo you uploaded` : `${p.displayName}, your GitHub avatar`} />
                <button
                  type="button"
                  onClick={() => setOpen("photo")}
                  aria-label="Change your photo"
                  className="absolute -bottom-2.5 -right-2.5 grid h-11 w-11 place-items-center rounded-full border border-edge-strong bg-card shadow-[var(--card-drop)]"
                >
                  <Camera className="h-4 w-4" aria-hidden />
                </button>
              </div>
              <div className="min-w-0 pb-0.5">
                <p className={sectionEyebrow}>Presence profile</p>
                <h1 className="mt-2 break-words text-[34px] font-bold leading-[0.98] tracking-tight lg:text-5xl">{p.displayName}</h1>
                <p className={`mt-2.5 flex items-start gap-1.5 ${mono} text-mute`}>
                  <SocialIcon path={GH_PATH} className="mt-px h-3.5 w-3.5 shrink-0 fill-current" />
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    {p.login}&nbsp;· <span className="whitespace-nowrap">via GitHub</span>
                  </span>
                </p>
              </div>
            </section>

            {/* ---------------- who you are: one line, links, rank ---------------- */}
            <div className="order-3 grid grid-cols-1 gap-4">
              {p.headline ? (
                <p className="text-[17px] leading-snug [overflow-wrap:anywhere]">
                  <span data-testid="headline">{p.headline}</span>
                  <button type="button" onClick={() => setOpen("edit")} aria-label="Edit your name and one line" className="ml-1 inline-grid h-8 w-8 place-items-center align-middle text-mute hover:text-ink">
                    <Pencil className="h-4 w-4" aria-hidden />
                  </button>
                </p>
              ) : (
                <p className="text-sm text-mute">
                  No one line yet.{" "}
                  <button type="button" onClick={() => setOpen("edit")} className="pp-link">
                    Edit your name and one line
                  </button>
                </p>
              )}

              <div id="links" className="scroll-mt-24">
                <LinksRow login={p.login} links={p.links}>
                  {!p.linkedin && (
                    <li>
                      <a href="#linkedin" className="inline-flex min-h-8 items-center font-medium text-accent underline underline-offset-4">
                        + LinkedIn
                      </a>
                    </li>
                  )}
                  {!p.resume && (
                    <li>
                      <a href="#resume" className="inline-flex min-h-8 items-center font-medium text-accent underline underline-offset-4">
                        + Resume
                      </a>
                    </li>
                  )}
                </LinksRow>
                <button type="button" onClick={() => setOpen("links")} className="pp-link mt-1 inline-flex min-h-8 items-center gap-1.5 text-[13px]">
                  <Link2 className="h-3.5 w-3.5" aria-hidden />
                  {p.links.length ? "Edit your links" : "Add your site and links"}
                </button>
              </div>

              {rank ? (
                <RankBlock rank={rank} />
              ) : (
                <p className={`border-t border-edge pt-3.5 ${small}`}>
                  No ranked site of yours yet.{" "}
                  {site ? "Prove the site is yours on its PortfolioRank page and its rank shows here." : "Rank and score show here once you have a site on PortfolioRank and have proved it's yours."}{" "}
                  {addHref && (
                    <a href={addHref} className="pp-link">
                      Add your portfolio
                    </a>
                  )}
                </p>
              )}
            </div>
          </div>

          <div className="max-lg:contents lg:grid lg:grid-cols-1 lg:gap-16">
            {/* ---------------- the presence score: not audited yet, running, or the result ---------------- */}
            <ScoreSection
              surfaces={surfaces}
              className="order-2"
              start={<StartAudit p={p} surfaces={surfaces} limit={audit.status.limit} starting={audit.starting} problem={audit.problem} failed={audit.status.failed} onStart={(email) => void audit.start(email)} />}
              audited={
                running ? (
                  <AuditLive running={running} steps={audit.steps} surfaces={surfaces} p={p} onEmail={audit.setEmail} />
                ) : result ? (
                  <AuditScore result={result} changes={audit.status.changes} history={audit.status.history} surfaces={surfaces} failed={audit.status.failed} />
                ) : null
              }
            />

            <div className="order-4 grid grid-cols-1 gap-14 lg:gap-16">
              {/* ---------------- the fix list, the rest of the audit, Re-audit ---------------- */}
              {result && !running && <AuditFixes result={result} changes={audit.status.changes} limit={audit.status.limit} starting={audit.starting} problem={audit.problem} onStart={() => void audit.start()} p={p} />}

              {/* ---------------- two things only you know ---------------- */}
              <section id="asks" aria-labelledby="asks-title" className="scroll-mt-24">
                <p className={sectionEyebrow}>{running ? "While it works" : result ? "Before the next audit" : "Before the audit"}</p>
                <h2 id="asks-title" className={sectionTitle}>
                  Two things <span className="text-mute">only you know.</span>
                </h2>
                <div className="mt-4 grid grid-cols-1 border-t border-ink md:grid-cols-2 md:gap-x-9">
                  <div className="border-b border-edge py-4">
                    {realPhoto ? (
                      <p className="text-[14.5px] font-semibold text-up">Using the photo you uploaded. That&apos;s the one we&apos;ll audit.</p>
                    ) : (
                      <p className="text-[14.5px] leading-relaxed">
                        <b className="font-semibold">This picture came from GitHub.</b> Your profile here uses a real photo of you. It&apos;s the first thing we audit.
                      </p>
                    )}
                    <p className="mt-2">
                      <button type="button" onClick={() => setOpen("photo")} className="pp-link text-[14.5px]">
                        {realPhoto ? "Change your photo" : "Use a better photo"}
                      </button>
                    </p>
                    <Problem>{open ? undefined : problems.photo}</Problem>
                  </div>
                  <div className="border-b border-edge py-4">
                    {p.headline ? (
                      <p className="text-[14.5px] font-semibold text-up">Got your one line. It&apos;s at the top of your profile now.</p>
                    ) : (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          if (line.trim()) void run("line", patchProfile({ headline: line }), "Saved your one line.");
                        }}
                      >
                        <label htmlFor={lineId} className={fieldLabel}>
                          What do you do, in one line?
                        </label>
                        <div className="mt-2 grid grid-cols-[minmax(0,1fr)_auto] gap-2">
                          <input id={lineId} value={line} onChange={(e) => setLine(e.target.value)} maxLength={LIMITS.headline} autoComplete="off" placeholder="e.g. I build AI products." className={input} />
                          <button type="submit" disabled={busy === "line" || !line.trim()} className={btnSecondary}>
                            Save
                          </button>
                        </div>
                        <Problem>{problems.line}</Problem>
                      </form>
                    )}
                  </div>
                </div>
              </section>

              {/* ---------------- LinkedIn and the resume ---------------- */}
              <section aria-labelledby="missing-title">
                <p className={sectionEyebrow}>{missing ? `${missing} of 6 surfaces missing` : "LinkedIn and resume added"}</p>
                <h2 id="missing-title" className={sectionTitle}>
                  We can&apos;t see these <span className="text-mute">until you show us.</span>
                </h2>
                <div className="mt-4 grid grid-cols-1 gap-5 md:grid-cols-2 md:items-start">
                  <div id="linkedin" className={slotCard}>
                    <div className="flex items-center gap-2.5">
                      <SocialIcon path={LI_PATH} className="h-5 w-5 fill-current" />
                      <h3 className="text-2xl font-bold tracking-tight">LinkedIn</h3>
                      <span className={`ml-auto font-mono text-[10.5px] font-medium uppercase tracking-[0.1em] ${p.linkedin ? "text-up" : "text-mute"}`}>{p.linkedin ? "shown to us" : "not connected"}</span>
                    </div>
                    <p className="mt-2.5 text-[17px] italic leading-snug text-pretty">This site never opens LinkedIn itself. You show us your profile, we judge it and rewrite it with you.</p>
                    <ol className="pp-steps mt-4">
                      {/* SIGN IN WITH LINKEDIN GOES HERE. It needs a LinkedIn developer app the owner sets up;
                          until then this step says so and has no button. It would give name, headline and photo only. */}
                      <li className="pp-step" data-testid="linkedin-signin-placeholder">
                        <h4 className="text-[15px] font-semibold leading-snug">
                          Sign in with LinkedIn <span className={`ml-1 ${mono} font-medium uppercase tracking-[0.08em] text-mute`}>not available yet</span>
                        </h4>
                        <p className="mt-0.5 text-[13.5px] leading-relaxed text-ink/85">
                          It will give us your name, headline and photo. That is everything LinkedIn hands over, so it can&apos;t be the whole audit. For now, go to the next step.
                        </p>
                      </li>
                      <li className="pp-step" data-ok={p.linkedin ? "true" : "false"}>
                        <h4 className="text-[15px] font-semibold leading-snug">Show us the rest, whichever way is easiest</h4>
                        <ul className="mt-2 border-t border-edge">
                          <li className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2.5 gap-y-0.5 border-b border-edge py-2.5">
                            <b className="text-sm font-semibold">Your LinkedIn data export</b>
                            <span className="self-center font-mono text-[10.5px] font-medium uppercase tracking-[0.08em] text-accent">most complete</span>
                            <span className={`col-span-2 ${mono} text-[11.5px] leading-relaxed text-mute`}>
                              Settings › Data privacy › Get a copy of your data. LinkedIn emails you a .zip. Upload it, or just the Profile.csv inside it.
                            </span>
                          </li>
                          <li className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2.5 gap-y-0.5 border-b border-edge py-2.5">
                            <b className="text-sm font-semibold">Save to PDF</b>
                            <span className="self-center font-mono text-[10.5px] font-medium uppercase tracking-[0.08em] text-accent">fastest</span>
                            <span className={`col-span-2 ${mono} text-[11.5px] leading-relaxed text-mute`}>On your own profile: Resources › Save to PDF.</span>
                          </li>
                        </ul>
                        {p.linkedin ? (
                          <Held doc={p.linkedin} what="LinkedIn file" busy={busy === "linkedin"} onRemove={() => void run("linkedin", deleteFile(p.linkedin!.id), "Removed your LinkedIn file.")} />
                        ) : (
                          <p className={`mt-3 ${small}`}>
                            From the .zip we keep only your profile&apos;s own tables (profile, positions, education, skills and the like). Your messages, connections, contacts and everything
                            else in it are discarded unread.
                          </p>
                        )}
                        <div className="mt-3 flex flex-wrap items-center justify-between gap-2.5 rounded-lg bg-raised p-3 text-[13px] text-ink/85">
                          <span>.zip, .csv or .pdf</span>
                          <FilePick
                            label={busy === "linkedin" ? "Uploading" : p.linkedin ? "Replace LinkedIn file" : "Choose LinkedIn file"}
                            accept=".zip,.csv,.pdf,application/zip,application/pdf,text/csv"
                            disabled={busy === "linkedin"}
                            testId="linkedin-file"
                            onFile={(f) => void run("linkedin", uploadFile("linkedin", f, f.name), "LinkedIn file uploaded.")}
                          />
                        </div>
                        <Problem>{problems.linkedin}</Problem>
                      </li>
                      <li className="pp-step" data-ok={p.linkedinGoal ? "true" : "false"}>
                        <fieldset>
                          <legend className="text-[15px] font-semibold leading-snug">What do you want from LinkedIn?</legend>
                          <p className="mt-0.5 text-[13.5px] text-ink/85">Your headline and About are judged against this.</p>
                          <div className="mt-2.5 flex flex-wrap gap-2">
                            {GOALS.map((g) => (
                              <label key={g.value} className="relative">
                                <input
                                  type="radio"
                                  name="linkedin-goal"
                                  value={g.value}
                                  checked={p.linkedinGoal === g.value}
                                  disabled={busy === "goal"}
                                  onChange={() => void run("goal", patchProfile({ linkedinGoal: g.value }), `Saved: ${g.label}.`)}
                                  className="peer sr-only"
                                />
                                <span className="inline-flex h-10 cursor-pointer items-center rounded-full border border-edge-strong bg-card px-3.5 text-[13.5px] font-medium peer-checked:border-accent peer-checked:bg-accent-soft peer-checked:font-semibold peer-checked:text-accent">
                                  {g.label}
                                </span>
                              </label>
                            ))}
                          </div>
                          <Problem>{problems.goal}</Problem>
                        </fieldset>
                      </li>
                    </ol>
                    <details className="mt-4 text-[13px] text-ink/85">
                      <summary className="inline-flex min-h-8 cursor-pointer items-center font-semibold text-accent">Why can&apos;t you just read my profile?</summary>
                      <p className="mt-1 leading-relaxed">
                        No API lets anyone read a full LinkedIn profile, and LinkedIn&apos;s terms forbid collecting profile data. Scraping would put your account and ours at risk, so we won&apos;t do
                        it.
                      </p>
                    </details>
                  </div>

                  <div id="resume" className={slotCard}>
                    <div className="flex items-center gap-2.5">
                      <FileText className="h-5 w-5" aria-hidden />
                      <h3 className="text-2xl font-bold tracking-tight">Resume</h3>
                      <span className={`ml-auto font-mono text-[10.5px] font-medium uppercase tracking-[0.1em] ${p.resume ? "text-up" : "text-mute"}`}>{p.resume ? "added" : "not added"}</span>
                    </div>
                    <p className="mt-2.5 text-[17px] italic leading-snug text-pretty">
                      Hand us the PDF and tell us what you&apos;re aiming for. We read it the way a hiring system and a ten-second skim would.
                    </p>
                    <ol className="pp-steps mt-4">
                      <li className="pp-step" data-ok={p.resume ? "true" : "false"}>
                        <h4 className="text-[15px] font-semibold leading-snug">Upload the PDF</h4>
                        <p className="mt-0.5 text-[13.5px] leading-relaxed text-ink/85">One or two pages. We don&apos;t fetch it from your site, even if it&apos;s linked there.</p>
                        {p.resume && <Held doc={p.resume} what="resume" busy={busy === "resume"} onRemove={() => void run("resume", deleteFile(p.resume!.id), "Removed your resume.")} />}
                        <div className="mt-3 flex flex-wrap items-center justify-between gap-2.5 rounded-lg bg-raised p-3 text-[13px] text-ink/85">
                          <span>.pdf, up to 5 MB</span>
                          <FilePick
                            label={busy === "resume" ? "Uploading" : p.resume ? "Replace resume" : "Choose resume PDF"}
                            accept=".pdf,application/pdf"
                            disabled={busy === "resume"}
                            testId="resume-file"
                            onFile={(f) => void run("resume", uploadFile("resume", f, f.name), "Resume uploaded.")}
                          />
                        </div>
                        <Problem>{problems.resume}</Problem>
                      </li>
                      <li className="pp-step" data-ok={p.targetRoles.length ? "true" : "false"}>
                        <h4 className="text-[15px] font-semibold leading-snug">
                          <label htmlFor={roleId}>The role or two you&apos;re targeting</label>
                        </h4>
                        <p className="mt-0.5 text-[13.5px] text-ink/85">The fit check needs a target.</p>
                        {p.targetRoles.length > 0 && (
                          <ul aria-label="Roles you're targeting" className="mt-2.5 flex flex-wrap gap-2">
                            {p.targetRoles.map((r) => (
                              <li key={r} className="inline-flex h-9 items-center gap-1 rounded-full border border-accent bg-accent-soft pl-3.5 pr-1 text-[13.5px] font-semibold text-accent">
                                {r}
                                <button
                                  type="button"
                                  aria-label={`Remove ${r}`}
                                  disabled={busy === "roles"}
                                  onClick={() => void run("roles", patchProfile({ targetRoles: p.targetRoles.filter((x) => x !== r) }), `Removed ${r}.`)}
                                  className="grid h-8 w-8 place-items-center rounded-full"
                                >
                                  <X className="h-3.5 w-3.5" aria-hidden />
                                </button>
                              </li>
                            ))}
                          </ul>
                        )}
                        {p.targetRoles.length < LIMITS.roles && (
                          <form
                            className="mt-2.5 grid grid-cols-[minmax(0,1fr)_auto] gap-2"
                            onSubmit={async (e) => {
                              e.preventDefault();
                              if (role.trim() && (await run("roles", patchProfile({ targetRoles: [...p.targetRoles, role] }), `Added ${role.trim()}.`))) setRole("");
                            }}
                          >
                            <input id={roleId} value={role} onChange={(e) => setRole(e.target.value)} maxLength={LIMITS.role} autoComplete="off" placeholder="e.g. full-stack engineer" className={input} />
                            <button type="submit" disabled={busy === "roles" || !role.trim()} className={btnSecondary}>
                              Add
                            </button>
                          </form>
                        )}
                        <Problem>{problems.roles}</Problem>
                      </li>
                    </ol>
                    <p className={`mt-4 ${small}`}>
                      The audit will check that lines show results and numbers, that it reads cleanly as text, that links work, and that dates and titles match your LinkedIn and your site.
                    </p>
                  </div>
                </div>
              </section>

              {/* ---------------- who can see this ---------------- */}
              <section id="privacy" aria-labelledby="privacy-title" className="scroll-mt-24">
                <p className={sectionEyebrow}>Who can see this</p>
                <h2 id="privacy-title" className={sectionTitle}>
                  {down ? "Taken down. " : isPublic ? "Public. " : "Private. "}
                  <span className="text-mute">{isPublic ? "Anyone with the link." : "Only you."}</span>
                </h2>
                <fieldset className="mt-4 border-t border-ink" disabled={busy === "visibility"}>
                  <legend className="sr-only">Profile visibility</legend>
                  <label className="grid cursor-pointer grid-cols-[26px_minmax(0,1fr)] gap-x-2.5 gap-y-1 border-b border-edge py-4">
                    <input
                      type="radio"
                      name="visibility"
                      value="private"
                      checked={p.visibility !== "public"}
                      onChange={() => void run("visibility", patchProfile({ visibility: "private" }), "Your profile is private.")}
                      className="mt-0.5 h-5 w-5 accent-[var(--pp-line)]"
                    />
                    <b className="flex flex-wrap items-center gap-2 text-base font-semibold">
                      Keep it private <small className="font-mono text-[10.5px] font-medium uppercase tracking-[0.1em] text-mute">default</small>
                    </b>
                    <span className="col-start-2 text-sm text-ink/85">Nobody else can open this page. It isn&apos;t listed, linked or searchable. Your leaderboard entry stays as it is.</span>
                  </label>
                  <label className={`grid grid-cols-[26px_minmax(0,1fr)] gap-x-2.5 gap-y-1 border-b border-edge py-4 ${down ? "" : "cursor-pointer"}`}>
                    <input
                      type="radio"
                      name="visibility"
                      value="public"
                      checked={p.visibility === "public"}
                      disabled={Boolean(down)}
                      onChange={() => void run("visibility", patchProfile({ visibility: "public" }), "Your profile has a public page now.")}
                      className="mt-0.5 h-5 w-5 accent-[var(--pp-line)]"
                    />
                    <b className="text-base font-semibold">Make a public version</b>
                    <span className="col-start-2 text-sm text-ink/85">
                      {down
                        ? "Not possible while your page is taken down."
                        : "A separate, shorter page you can share. It shows your photo, even one you uploaded. Your LinkedIn and resume files never appear on it."}
                    </span>
                  </label>
                </fieldset>
                <Problem>{problems.visibility}</Problem>

                {isPublic && (
                  <div className="pt-4" data-testid="public-details">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <a href={`/u/${p.handle}`} className={`flex min-h-11 min-w-0 flex-1 basis-56 items-center gap-2 rounded-lg bg-raised px-3 py-2 ${mono} text-[12.5px] font-medium`}>
                        <Link2 className="h-3.5 w-3.5 shrink-0" aria-hidden />
                        <span className="min-w-0 [overflow-wrap:anywhere]" data-testid="public-url">
                          {publicUrl.replace(/^https?:\/\//, "")}
                        </span>
                      </a>
                      <CopyButton text={publicUrl} label="Copy link" ariaLabel="Copy your public profile's link" />
                    </div>
                    <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-3">
                      <div>
                        <h3 className="mb-1.5 font-mono text-[10.5px] font-medium uppercase tracking-[0.12em] text-mute">Always on the public page</h3>
                        <ul className="grid gap-1 text-sm">
                          {["Your photo and name", "Your one line and links", "Your leaderboard rank"].map((t) => (
                            <li key={t} className="flex items-center gap-2">
                              <Check className="h-3.5 w-3.5 shrink-0 text-up" aria-hidden />
                              {t}
                            </li>
                          ))}
                        </ul>
                      </div>
                      <div>
                        <h3 className="mb-1.5 font-mono text-[10.5px] font-medium uppercase tracking-[0.12em] text-mute">Your choice, once you&apos;re audited</h3>
                        {(
                          [
                            ["publicScore", "Show my presence score"],
                            ["publicSurfaces", "Show a score per surface"],
                          ] as const
                        ).map(([key, label]) => (
                          <label key={key} className="flex min-h-9 cursor-pointer items-center justify-between gap-3 text-sm">
                            <span>{label}</span>
                            <input
                              type="checkbox"
                              checked={p[key]}
                              disabled={busy === "visibility"}
                              onChange={(e) => void run("visibility", patchProfile({ [key]: e.target.checked }), `${label}: ${e.target.checked ? "on" : "off"}.`)}
                              className="h-5 w-5 accent-[var(--pp-line)]"
                            />
                          </label>
                        ))}
                      </div>
                      <div>
                        <h3 className="mb-1.5 font-mono text-[10.5px] font-medium uppercase tracking-[0.12em] text-mute">Never public</h3>
                        <ul className="grid gap-1 text-sm">
                          {["Your fix list and evidence", "Your LinkedIn files", "Your resume file"].map((t) => (
                            <li key={t} className="flex items-center gap-2">
                              <X className="h-3.5 w-3.5 shrink-0 text-down" aria-hidden />
                              {t}
                            </li>
                          ))}
                        </ul>
                      </div>
                    </div>
                  </div>
                )}
              </section>
            </div>
          </div>
        </div>
      </div>

      <PhotoDialog open={open === "photo"} onClose={close} p={p} busy={busy === "photo"} problem={problems.photo} onFile={(f) => void choosePhoto(f)} run={run} />
      {open === "edit" && <EditDialog p={p} busy={busy === "line"} problem={problems.line} onClose={close} run={run} />}
      {open === "links" && <LinksDialog p={p} busy={busy === "links"} problem={problems.links} onClose={close} run={run} />}
    </div>
  );
}

type Run = (area: Area, call: Promise<Result>, done: string) => Promise<boolean>;

const option = "grid w-full grid-cols-[64px_minmax(0,1fr)_auto] items-center gap-3 border-b border-edge py-3 text-left";
const optionHead = "block text-[15px] font-semibold";
const optionNote = "mt-0.5 block text-[12.5px] leading-snug text-mute";
const optionIcon = "grid h-20 w-16 place-items-center rounded bg-raised text-mute";

function PhotoDialog({ open, onClose, p, busy, problem, onFile, run }: { open: boolean; onClose: () => void; p: PresenceView; busy: boolean; problem?: string; onFile: (f: File) => void; run: Run }) {
  const use = async (source: "github" | "upload") => {
    if (await run("photo", patchProfile({ photoSource: source }), source === "upload" ? "Using the photo you uploaded." : "Using your GitHub avatar.")) onClose();
  };
  const thumb = "h-20 w-16 rounded object-cover";
  return (
    <Modal open={open} onClose={onClose} title="Your photo" className="presence-theme">
      <div className="mt-3 border-t border-edge">
        {p.photo.upload && (
          <div className={option}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={p.photo.upload.url} alt="" className={thumb} />
            <span>
              <b className={optionHead}>The photo you uploaded</b>
              <span className={optionNote}>Stored without the details a camera writes into a file.</span>
              <button
                type="button"
                className="pp-link mt-1.5 text-[12.5px]"
                disabled={busy}
                onClick={async () => {
                  await run("photo", deleteFile(p.photo.upload!.id), "Removed the photo you uploaded.");
                }}
              >
                Remove it
              </button>
            </span>
            {p.photo.source === "upload" ? (
              <span className="text-xs font-semibold text-up">In use</span>
            ) : (
              <button type="button" disabled={busy} onClick={() => void use("upload")} className={`${btnSecondary} h-10 px-3 text-xs`} aria-label="Use the photo you uploaded">
                Use this
              </button>
            )}
          </div>
        )}
        <div className={option}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={p.photo.github} alt="" className={thumb} />
          <span>
            <b className={optionHead}>From GitHub</b>
            <span className={optionNote}>Your avatar. Keep it only if it&apos;s a real photo of you.</span>
          </span>
          {p.photo.source === "github" ? (
            <span className="text-xs font-semibold text-up">In use</span>
          ) : (
            <button type="button" disabled={busy} onClick={() => void use("github")} className={`${btnSecondary} h-10 px-3 text-xs`} aria-label="Use your GitHub avatar">
              Use this
            </button>
          )}
        </div>
        <div className={option}>
          <span className={optionIcon} aria-hidden>
            <Camera className="h-5 w-5" />
          </span>
          <span className="col-span-2">
            <b className={optionHead}>Upload a photo</b>
            <span className={optionNote}>The original file if you have it, not a compressed copy. We store it without its location or camera details.</span>
            <span className="mt-2.5 flex flex-wrap gap-2">
              <FilePick label={busy ? "Uploading" : "Choose a photo"} accept="image/*" disabled={busy} onFile={onFile} primary testId="photo-file" />
              <FilePick label="Take one now" accept="image/*" capture="user" disabled={busy} onFile={onFile} testId="photo-camera" />
            </span>
            <span className={optionNote}>Taking one now: face a window, step a metre from the wall, camera at eye level, crop at mid-chest.</span>
          </span>
        </div>
      </div>
      <Problem>{problem}</Problem>
      <p className={`mt-3.5 ${small}`}>It has to be a real photo of you. We never match faces to check: you tell us it&apos;s you.</p>
    </Modal>
  );
}

function EditDialog({ p, busy, problem, onClose, run }: { p: PresenceView; busy: boolean; problem?: string; onClose: () => void; run: Run }) {
  const [name, setName] = useState(p.displayName);
  const [line, setLine] = useState(p.headline);
  const nameId = useId();
  const lineId = useId();
  return (
    <Modal open onClose={onClose} title="Your name and one line" className="presence-theme">
      <form
        className="mt-4 grid grid-cols-1 gap-4"
        onSubmit={async (e) => {
          e.preventDefault();
          if (await run("line", patchProfile({ displayName: name.trim() || p.login, headline: line }), "Saved your name and one line.")) onClose();
        }}
      >
        <div>
          <label htmlFor={nameId} className={fieldLabel}>
            Your name
          </label>
          <input id={nameId} value={name} onChange={(e) => setName(e.target.value)} maxLength={LIMITS.name} autoComplete="name" className={`${input} mt-2`} />
        </div>
        <div>
          <label htmlFor={lineId} className={fieldLabel}>
            What do you do, in one line?
          </label>
          <input id={lineId} value={line} onChange={(e) => setLine(e.target.value)} maxLength={LIMITS.headline} autoComplete="off" placeholder="e.g. I build AI products end to end." className={`${input} mt-2`} />
        </div>
        <Problem>{problem}</Problem>
        <button type="submit" disabled={busy} className={btnPrimary}>
          Save
        </button>
      </form>
    </Modal>
  );
}

const MAX_OTHER = LIMITS.links - 2;

function LinksDialog({ p, busy, problem, onClose, run }: { p: PresenceView; busy: boolean; problem?: string; onClose: () => void; run: Run }) {
  const firstSite = p.links.find((l) => l.kind === "site");
  const firstLinkedin = p.links.find((l) => l.kind === "linkedin");
  const rest = p.links.filter((l) => l !== firstSite && l !== firstLinkedin).map((l) => l.url);
  const [site, setSite] = useState(firstSite?.url ?? "");
  const [linkedin, setLinkedin] = useState(firstLinkedin?.url ?? "");
  const [others, setOthers] = useState<string[]>(rest.length ? rest : [""]);
  const siteId = useId();
  const linkedinId = useId();
  const otherId = useId();
  return (
    <Modal open onClose={onClose} title="Your links" description={`Your GitHub, github.com/${p.login}, is always shown.`} className="presence-theme">
      <form
        className="mt-4 grid grid-cols-1 gap-4"
        onSubmit={async (e) => {
          e.preventDefault();
          if (await run("links", patchProfile({ links: [site, linkedin, ...others] }), "Saved your links.")) onClose();
        }}
      >
        <div>
          <label htmlFor={siteId} className={fieldLabel}>
            Your site
          </label>
          <input id={siteId} value={site} onChange={(e) => setSite(e.target.value)} inputMode="url" autoComplete="url" autoCapitalize="none" spellCheck={false} placeholder="yourname.dev" maxLength={LIMITS.url} className={`${input} mt-2`} />
        </div>
        <div>
          <label htmlFor={linkedinId} className={fieldLabel}>
            Your LinkedIn profile
          </label>
          <input
            id={linkedinId}
            value={linkedin}
            onChange={(e) => setLinkedin(e.target.value)}
            inputMode="url"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="linkedin.com/in/your-name"
            maxLength={LIMITS.url}
            className={`${input} mt-2`}
          />
          <p className={`mt-1.5 ${small}`}>Only the address. We never open it: to show us the profile, upload it below.</p>
        </div>
        <fieldset>
          <legend className={fieldLabel}>Other links</legend>
          <div className="mt-2 grid grid-cols-1 gap-2">
            {others.map((value, i) => (
              <input
                key={i}
                id={`${otherId}-${i}`}
                aria-label={`Other link ${i + 1}`}
                value={value}
                onChange={(e) => setOthers(others.map((v, j) => (j === i ? e.target.value : v)))}
                inputMode="url"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="x.com/you or a second site"
                maxLength={LIMITS.url}
                className={input}
              />
            ))}
          </div>
          {others.length < MAX_OTHER && (
            <button type="button" onClick={() => setOthers([...others, ""])} className="pp-link mt-2 inline-flex min-h-8 items-center text-[13px]">
              Add another link
            </button>
          )}
        </fieldset>
        <Problem>{problem}</Problem>
        <button type="submit" disabled={busy} className={btnPrimary}>
          Save links
        </button>
      </form>
    </Modal>
  );
}
