import { notFound } from "next/navigation";
import { AdminHeader } from "@/components/admin/AdminHeader";
import { PresenceInvites } from "@/components/admin/PresenceInvites";
import { requireAdmin } from "@/lib/admin";
import { db, ensureSchema } from "@/lib/db";
import { RESERVE_USD, spendToday } from "@/lib/presence/audit/budget.mjs";
import { presenceProfileEnabled } from "@/lib/presence/profile/flag";
import { listInvites, presenceOpen } from "@/lib/presence/profile/invites.mjs";

// /admin/presence: who may use the presence profile while it is by
// invitation, and what today's audits have cost against the day's limits
// (lib/presence/audit/budget.mjs). Only the admin sees it; anyone else gets
// a 404.
export const dynamic = "force-dynamic";
export const metadata = { title: "Presence - PortfolioRank admin", robots: { index: false, follow: false } };

function access() {
  if (!presenceProfileEnabled()) return "Switched off: nobody sees it yet, invited or not.";
  return presenceOpen() ? "Open to every GitHub account." : "By invitation: only the people below, and you.";
}

export default async function AdminPresencePage() {
  const who = await requireAdmin();
  if ("error" in who) notFound();
  await ensureSchema();
  const [invites, spend] = await Promise.all([listInvites(db()), spendToday(db())]);
  return (
    <>
      <AdminHeader title="Presence">{access()}</AdminHeader>
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2 lg:items-start">
        <section aria-labelledby="presence-invites" className="card p-5 sm:p-6">
          <h2 id="presence-invites" className="mb-4 text-lg font-bold leading-tight tracking-tight">
            Invited
          </h2>
          <PresenceInvites initial={invites} />
        </section>
        <section aria-labelledby="presence-spend" className="card p-5 sm:p-6">
          <h2 id="presence-spend" className="text-lg font-bold leading-tight tracking-tight">
            Audits today
          </h2>
          <dl className="mt-3 grid grid-cols-2 gap-3">
            <div>
              <dt className="text-xs text-mute">Started</dt>
              <dd className="text-2xl font-bold tabular-nums">
                {spend.audits} <span className="text-sm font-normal text-mute">of {spend.capAudits}</span>
              </dd>
            </div>
            <div>
              <dt className="text-xs text-mute">Cost</dt>
              <dd className="text-2xl font-bold tabular-nums">
                ${spend.usd.toFixed(2)} <span className="text-sm font-normal text-mute">of ${spend.capUsd}</span>
              </dd>
            </div>
          </dl>
          <p className="mt-3 text-xs text-mute text-pretty">
            {spend.full && "Today's limit is used up: new audits are refused until midnight UTC. "}
            An audit still running counts as at least ${RESERVE_USD} until it is done. The day ends at midnight UTC.
          </p>
        </section>
      </div>
    </>
  );
}
