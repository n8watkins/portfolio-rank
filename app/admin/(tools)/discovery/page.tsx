import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronRight, ExternalLink } from "lucide-react";
import { AdminHeader } from "@/components/admin/AdminHeader";
import { tag } from "@/components/ui/Chip";
import { requireAdmin } from "@/lib/admin";
import { db, ensureSchema } from "@/lib/db";
import { weekByDay } from "@/lib/discovery/week-days.mjs";

// /admin/discovery (owner, 2026-12-14: "build the day by day tracking page"): discovery's
// trial week (lib/discovery/trial-week.mjs) one day per card, from the decision log
// (lib/discovery/week-days.mjs): how many sites each daily run listed on its own, dropped
// (by reason) and sent to review, with every site in a list under it, the owner's answer on
// each review site and whether each listed site is on the site yet. Only the admin sees it;
// anyone else gets a 404.
export const dynamic = "force-dynamic";
export const metadata = { title: "Discovery week - PortfolioRank admin", robots: { index: false, follow: false } };

type Week = Awaited<ReturnType<typeof weekByDay>>;
type Day = Week["days"][number];
type Site = Day["listed"][number];

const DROP_WORDS: Record<string, string> = {
  not_portfolio: "not a portfolio",
  dead: "dead",
  empty: "empty or unfinished",
  blocked: "blocked our check",
  parked: "parked domain",
  duplicate: "duplicate",
  unsure: "unsure, checked again later",
  owner_removed: "owner removed it",
  excluded: "excluded",
};

const n = (v: number) => v.toLocaleString("en-US");
const PT = "America/Los_Angeles";
const dayName = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const runTime = (date: string) => new Date(`${date}T22:00:00Z`).toLocaleString("en-US", { hour: "numeric", minute: "2-digit", timeZone: PT, timeZoneName: "short" });
const domainOf = (url: string) => {
  try {
    const u = new URL(url);
    return (u.hostname.replace(/^www\./, "") + (u.pathname === "/" ? "" : u.pathname)).replace(/\/$/, "");
  } catch {
    return url;
  }
};

const tagWrap = tag.replace("h-6", "min-h-6 py-0.5 leading-snug").replace("rounded-full", "rounded-xl");
const tagUp = `${tagWrap.replace("text-mute", "")} text-up ring-up/40`;
const tagDown = `${tagWrap.replace("text-mute", "")} text-down ring-down/40`;
const tagAccent = `${tagWrap.replace("text-mute", "")} text-accent ring-accent/40`;

function SiteRow({ s }: { s: Site }) {
  const domain = domainOf(s.url);
  const note =
    s.outcome === "dropped"
      ? { text: DROP_WORDS[s.reason ?? ""] ?? s.reason ?? "dropped", cls: tagWrap }
      : s.outcome === "review"
        ? s.owner === "approved"
          ? { text: "You approved", cls: tagUp }
          : s.owner === "rejected"
            ? { text: "You rejected", cls: tagDown }
            : s.owner === "closed"
              ? { text: "Closed without your answer", cls: tagWrap }
              : { text: "Waiting for you", cls: tagAccent }
        : s.live
          ? { text: "On the site", cls: tagUp }
          : { text: "Not listed yet", cls: tagWrap };
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-edge py-2 first:border-t-0" data-site={s.url}>
      <a href={s.url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-9 min-w-0 items-center gap-1 text-sm font-semibold [overflow-wrap:anywhere] hover:text-accent">
        {domain}
        <ExternalLink className="h-3.5 w-3.5 shrink-0 text-mute" aria-hidden />
        <span className="sr-only">(opens the site)</span>
      </a>
      <span className={note.cls}>{note.text}</span>
      {s.outcome === "review" && s.reason && <span className="w-full text-xs text-mute">Unsure about: {s.reason.replace(/,/g, ", ")}</span>}
    </li>
  );
}

function SiteList({ title, sites, open = false, kind }: { title: string; sites: Site[]; open?: boolean; kind: string }) {
  if (sites.length === 0) return null;
  return (
    <details className="group/l mt-3" open={open} data-list={kind}>
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 rounded-xl border border-edge bg-card px-4 py-2.5 text-sm font-bold [&::-webkit-details-marker]:hidden">
        <span>
          {title} <span className="font-semibold text-mute tabular-nums">{n(sites.length)}</span>
        </span>
        <ChevronRight aria-hidden className="h-4 w-4 shrink-0 text-mute transition group-open/l:rotate-90 motion-reduce:transition-none" />
      </summary>
      <ul className="mt-1 px-1">
        {sites.map((s) => (
          <SiteRow key={`${kind}:${s.url}`} s={s} />
        ))}
      </ul>
    </details>
  );
}

function DayCard({ d, index }: { d: Day; index: number }) {
  const total = d.listed.length + d.dropped.length + d.review.length;
  const reasons = Object.entries(d.byReason).sort((a, b) => b[1] - a[1]);
  return (
    <li className="card p-4 sm:p-5" data-day={d.date} data-state={d.state}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 className="text-lg font-bold tracking-tight">
          Day {index + 1} <span className="font-semibold text-mute">· {dayName(d.date)}</span>
        </h2>
        <span className="text-sm text-mute tabular-nums">
          {d.state === "done"
            ? `${n(total)} sites checked`
            : d.state === "no_run"
              ? "No run recorded"
              : d.state === "today"
                ? `Runs today at ${runTime(d.date)}`
                : `Runs at ${runTime(d.date)}`}
        </span>
      </div>
      {d.state === "no_run" && <p className="mt-2 text-sm text-down text-pretty">This day&rsquo;s run wrote nothing. Check the Discover workflow on GitHub.</p>}
      {d.state === "done" && (
        <>
          <dl className="mt-3 grid grid-cols-3 gap-2" data-day-counts>
            {[
              ["Listed", d.listed.length, "text-up"],
              ["Dropped", d.dropped.length, ""],
              ["To review", d.review.length, "text-accent"],
            ].map(([label, v, cls]) => (
              <div key={label as string} className="rounded-xl bg-raised p-3">
                <dt className="text-xs text-mute">{label}</dt>
                <dd className={`mt-1 text-2xl font-bold leading-none tabular-nums ${cls}`}>{n(v as number)}</dd>
              </div>
            ))}
          </dl>
          {reasons.length > 0 && (
            <p className="mt-2 text-xs text-mute text-pretty">
              Dropped: {reasons.map(([k, v]) => `${DROP_WORDS[k] ?? k} ${n(v)}`).join(" · ")}
            </p>
          )}
          <SiteList title="Listed on its own" sites={d.listed} kind="listed" />
          <SiteList title="Sent to your review" sites={d.review} kind="review" />
          <SiteList title="Dropped" sites={d.dropped} kind="dropped" />
        </>
      )}
    </li>
  );
}

export default async function AdminDiscoveryWeekPage() {
  const who = await requireAdmin();
  if ("error" in who) notFound();
  await ensureSchema();
  const w = await weekByDay(db());
  const t = w.totals;
  const reportAt = new Date(w.reportAt).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: PT, timeZoneName: "short" });
  const tiles: [string, number, string][] = [
    ["Listed on its own", t.listed, `${n(t.liveNow)} on the site now`],
    ["Dropped", t.dropped, "never checked again"],
    ["Sent to review", t.review, `${n(t.approved)} approved · ${n(t.rejected)} rejected · ${n(t.waiting)} waiting${t.closed ? ` · ${n(t.closed)} closed` : ""}`],
  ];

  return (
    <>
      <AdminHeader title="Discovery week" actions={t.waiting > 0 ? <Link href="/admin/review" className="inline-flex min-h-11 items-center text-sm font-semibold text-accent hover:underline">Open Review ({n(t.waiting)} waiting)</Link> : undefined}>
        {w.ended
          ? `The trial week (${dayName(w.week.start)} to ${dayName(w.week.until)}) is over and discovery is off. The closing email goes out ${reportAt}.`
          : `The trial week runs ${dayName(w.week.start)} to ${dayName(w.week.until)}, once a day. After the last run discovery stops on its own, and the closing email goes out ${reportAt}.`}
      </AdminHeader>

      <section aria-label="The week so far" className="grid grid-cols-1 gap-3 sm:grid-cols-3" data-week-totals>
        {tiles.map(([label, v, sub]) => (
          <div key={label} className="card flex min-w-0 flex-col p-4">
            <span className="text-xs text-mute">{label}</span>
            <span className="mt-1.5 text-3xl font-bold leading-none tabular-nums">{n(v)}</span>
            <span className="mt-1.5 text-xs text-mute text-pretty">{sub}</span>
          </div>
        ))}
      </section>

      <ol className="mt-6 grid gap-3" aria-label="Day by day">
        {w.days.map((d, i) => (
          <DayCard key={d.date} d={d} index={i} />
        ))}
      </ol>
    </>
  );
}
