import type { Metadata } from "next";
import { ShieldCheck } from "lucide-react";
import feed from "@/data/feed.json";
import { ClaimFlow } from "@/components/claim/ClaimFlow";
import { VerifyFlow } from "@/components/claim/VerifyFlow";
import { toolsEnabled } from "@/lib/tools/server";
import { codeClaimsEnabled } from "@/lib/claims/flag.mjs";
import { loadProfile, profilePath } from "@/lib/profile";
import { normalizeGradeUrl } from "@/lib/grader/url.mjs";
import { btnPrimary } from "@/components/ui/styles";
import { isGone, isKnownPortfolio } from "@/lib/roster";
import { heroOf, shotBases } from "@/lib/shots";
// The introduction, shared with the redesigned profile's claim card.
import { claimIntro } from "@/lib/profile-next/claim-copy.mjs";

// Claim your portfolio: /claim?url=<a listed portfolio>, or /claim to find it
// by its address (Settings, "Remove my portfolio"). Always on, so an owner can
// prove a site is theirs and hide its grade or remove it whatever the feature
// switches say; "Check again" comes with claims by code (lib/claims/flag.mjs).
// The steps and the owner's actions run in the browser on /api/owner/claims,
// /api/owner/actions and /api/recheck; this page only finds the site on the
// list and draws it.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Claim your portfolio - PortfolioRank", robots: { index: false, follow: false } };

const FEED = feed as { name: string; url: string }[];

const hostOf = (s: string) => {
  try {
    return new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
};

/** The listed portfolio an address means: the exact URL, else the same host. */
function find(input: string) {
  const exact = FEED.find((p) => p.url === input);
  if (exact) return exact;
  const host = hostOf(input.trim());
  return host ? FEED.find((p) => hostOf(p.url) === host) : undefined;
}

/** With "Add your portfolio" on, a site added through /add can be claimed too (lib/profile.ts). */
async function findAdded(input: string): Promise<{ name: string; url: string } | undefined> {
  const target = normalizeGradeUrl(input);
  if (!target.ok) return undefined;
  const p = await loadProfile(target.url);
  return p ? { name: p.name, url: p.url } : undefined;
}

export default async function ClaimPage({ searchParams }: { searchParams: Promise<{ url?: string }> }) {
  const asked = (await searchParams).url;
  const tools = toolsEnabled();
  // Claims by code you deploy: with the claims on the profile (CLAIMS_ENABLED) or with "Add your portfolio" (lib/claims/flag.mjs).
  const code = codeClaimsEnabled();
  const found = typeof asked === "string" && asked.trim() ? find(asked.slice(0, 500)) : undefined;
  const site = found && isKnownPortfolio(found.url) ? found : tools && typeof asked === "string" && asked.trim() ? await findAdded(asked.slice(0, 500)) : undefined;
  if (!site) {
    return (
      <div className="mx-auto w-full max-w-xl px-4 py-12 sm:px-6 sm:py-16">
        <section aria-labelledby="find" className="card p-5 sm:p-6">
          <span className="icon-tile h-10 w-10">
            <ShieldCheck className="h-5 w-5" aria-hidden />
          </span>
          <h1 id="find" className="mt-3 text-2xl font-bold tracking-tight">
            Remove or manage your portfolio
          </h1>
          <p className="mt-2 text-sm text-mute">
            {claimIntro(code)}
          </p>
          <form method="get" className="mt-5 flex flex-col gap-2 sm:flex-row">
            <label className="sr-only" htmlFor="claim-url">
              Your portfolio address
            </label>
            <input
              id="claim-url"
              name="url"
              defaultValue={typeof asked === "string" ? asked.slice(0, 500) : ""}
              placeholder="yourname.dev"
              autoComplete="url"
              required
              className="h-11 w-full min-w-0 rounded-lg border border-edge bg-bg px-3 text-base outline-none focus:border-accent sm:flex-1 sm:text-sm"
            />
            <button type="submit" className={btnPrimary}>
              Find it
            </button>
          </form>
          {typeof asked === "string" && asked.trim() && (
            <p role="status" className="mt-3 text-sm text-down">
              That address isn&apos;t on the list. Check the spelling, or it may already be removed.
            </p>
          )}
        </section>
      </div>
    );
  }
  const url = site.url;
  const domain = hostOf(url) || url;
  const [shots, gone] = await Promise.all([shotBases([url]), isGone(url)]);
  const hero = shots.has(url) ? heroOf(shots.get(url)!) : null;
  // A site that is not working has no page here until it works again.
  const page = gone ? null : profilePath(url);
  // With claims by code on, ownership is proven with code the owner deploys (components/claim/VerifyFlow.tsx).
  if (code) return <VerifyFlow url={url} name={site.name ?? domain} domain={domain} hero={hero} page={page} />;
  return <ClaimFlow url={url} name={site.name ?? domain} domain={domain} hero={hero} page={page} />;
}
