import { db } from "@/lib/db";
import { codeClaimsEnabled } from "@/lib/claims/flag.mjs";
import { controlProof, listClaims, ownerState } from "@/lib/games/claims.mjs";
import { profilePath } from "@/lib/profile";
import { loadClaimableProfile } from "@/lib/profile-next/public";
import { toolsEnabled } from "@/lib/tools/server";

// "Your sites" on My profile: what this account claimed, and where each claim
// stands. Only claims: which account added a site through /add is not recorded
// with the site. Drawn on the server for the signed-in account alone
// (app/profile/page.tsx is never cached).

type Claim = { url: string; status: string };

const link = "font-semibold text-ink underline decoration-edge-strong underline-offset-4 hover:decoration-accent";

/** The address as its owner knows it: no scheme, no www, no closing slash. */
const shortAddress = (url: string) => url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");

async function siteOf(claim: Claim, owner: string) {
  const state = await ownerState(db(), claim.url, { fresh: true });
  const claimPage = `/claim?url=${encodeURIComponent(claim.url)}`;
  const site = { url: claim.url, name: shortAddress(claim.url), href: null as string | null, finish: null as string | null };
  if (state.removedAt) return { ...site, words: "Removed" };
  // An address that left the list has no page to link to: /claim would not find it either.
  const profile = await loadClaimableProfile(claim.url);
  if (!profile) return { ...site, words: "Not on the list" };
  // A site that is not working has no public page; it is still managed on its claim page.
  site.href = profile.gone ? claimPage : profilePath(claim.url);
  // The claim pages' own rule (app/api/owner/verify): with claims by code on, only proof of control makes it yours.
  const yours = claim.status === "verified" && (!codeClaimsEnabled() || (await controlProof(db(), { url: claim.url, owner })));
  if (yours) return { ...site, words: state.removeAfter ? "Yours, set to be removed" : "Yours" };
  if (claim.status === "review") return { ...site, words: "A person is checking it" };
  return { ...site, words: "Not proven yet", finish: claimPage };
}

export async function ProfileSites({ raterId }: { raterId: string }) {
  const claims = (await listClaims(db(), raterId)) as Claim[];
  const sites = await Promise.all(claims.map((c) => siteOf(c, raterId)));
  const canAdd = toolsEnabled();
  return (
    <section className="mt-10" aria-labelledby="your-sites">
      <h2 id="your-sites" className="mb-3 text-lg font-semibold">
        Your sites
      </h2>
      {sites.length === 0 ? (
        <p className="rounded-lg border border-dashed border-edge px-4 py-8 text-center text-sm text-mute">
          No claimed sites yet.{" "}
          {canAdd && (
            <>
              <a href="/add" className={link}>
                Add your portfolio
              </a>{" "}
              or{" "}
            </>
          )}
          <a href="/claim" className={link}>
            {canAdd ? "claim yours" : "Claim yours"}
          </a>
          .
        </p>
      ) : (
        <ul className="space-y-2">
          {sites.map((s) => (
            <li key={s.url} className="flex flex-col gap-1 rounded-lg sm:flex-row sm:items-center sm:justify-between sm:gap-4 border border-edge bg-card px-4 py-3 text-sm">
              {s.href ? (
                <a href={s.href} className={`${link} min-w-0 break-all`}>
                  {s.name}
                </a>
              ) : (
                <span className="min-w-0 break-all font-semibold">{s.name}</span>
              )}
              <span className="text-mute">
                {s.words}
                {s.finish && (
                  <>
                    {" · "}
                    <a href={s.finish} className={link}>
                      Finish the claim
                    </a>
                  </>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
