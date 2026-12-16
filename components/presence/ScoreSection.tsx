import { mono, sectionEyebrow, type Surface } from "./parts";

// The presence score's place on the profile.
//
// Before a first audit it shows "not audited yet": no number, no chart, and
// per surface only whether the audit has what it needs from the owner
// (./parts.tsx surfacesOf), with the button that starts one (`start`).
// While an audit runs and once there is a result, the audit's own view
// (./AuditPanel.tsx AuditLive and AuditScore) is passed as `audited` and
// takes the place of everything below the heading. The surface rows keep
// their order and names in all three states (site, GitHub, photo, everything
// together, LinkedIn, resume), so they read as one ledger.

const STATE: Record<Surface["state"], string> = { ready: "ready", needs: "needs you", waits: "waits for the rest" };

export function ScoreSection({ surfaces, audited = null, start = null, className = "" }: { surfaces: Surface[]; audited?: React.ReactNode; start?: React.ReactNode; className?: string }) {
  if (audited) {
    return (
      <section aria-labelledby="presence-score" className={className}>
        <h2 id="presence-score" className={sectionEyebrow}>
          Presence score
        </h2>
        {audited}
      </section>
    );
  }
  const real = surfaces.filter((s) => s.key !== "together");
  const ready = real.filter((s) => s.state === "ready").length;
  return (
    <section aria-labelledby="presence-score" className={className}>
      <h2 id="presence-score" className={sectionEyebrow}>
        Presence score
      </h2>
      <div className="mt-2 grid grid-cols-1 gap-x-10 gap-y-4 lg:grid-cols-[auto_minmax(0,1fr)] lg:items-end">
        <div>
          <p className="text-[44px] font-bold leading-[0.95] tracking-tight sm:text-6xl lg:text-7xl" data-presence-state="not-audited">
            Not audited
            <br />
            yet
          </p>
          <p className={`mt-3 ${mono} leading-relaxed text-mute`}>
            scored out of 100 once the audit runs
            <br />
            {ready} of {real.length} surfaces ready for it
          </p>
        </div>
        <p className="max-w-[46ch] text-[17px] leading-snug text-pretty lg:text-xl">
          The audit reads your site, GitHub, photo, LinkedIn and resume the way a recruiter with five seconds would, then tells you what to fix first.{" "}
          <span className="text-mute">It reads what is ready now. Add the rest and audit again whenever you like.</span>
        </p>
      </div>
      {start}

      <ul aria-label="What the audit will read" className="mt-6 border-t border-ink">
        {surfaces.map((s) => (
          <li key={s.key} className="border-b border-edge py-3.5">
            <div className="flex items-baseline gap-2.5">
              <span className="text-base font-semibold tracking-tight">{s.name}</span>
              <span className={`min-w-0 flex-1 truncate ${mono} text-[11.5px] text-mute`}>{s.src}</span>
              <span className={`ml-auto whitespace-nowrap font-mono text-[11px] font-medium uppercase tracking-[0.1em] ${s.state === "ready" ? "text-up" : s.state === "needs" ? "text-accent" : "text-mute"}`}>
                {STATE[s.state]}
              </span>
            </div>
            <div className={`mt-2.5 ${s.state === "needs" ? "pp-meter-needs" : "pp-meter"}`} aria-hidden />
            {s.cta && (
              <p className="mt-2 text-sm">
                <a href={s.cta.href} className="pp-link">
                  {s.cta.label}
                </a>
              </p>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
