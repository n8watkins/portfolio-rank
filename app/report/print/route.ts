import { cookies } from "next/headers";
import { auth } from "@/auth";
import { db, ensureSchema } from "@/lib/db";
import { isHidden, isKnownPortfolio } from "@/lib/roster";
import { SITE_URL } from "@/lib/site";
import { BASE_ELO } from "@/lib/elo";
import { ownerState, proofLevel } from "@/lib/games/claims.mjs";
import { gamesEnabled, sign, unsign } from "@/lib/games/server";
import { openOneTimeLink } from "@/lib/grader/links.mjs";
import { authSecret } from "@/lib/grader/server";
import { loadNextProfile, type NextTier } from "@/lib/profile-next/load";
import { PEOPLE_VOTES_NOTE, PROVISIONAL_BELOW } from "@/lib/tiers-copy";
import { renderReportCard } from "@/lib/report-card.mjs";
import { siteKeyOf } from "@/lib/grader/url.mjs";
import { contextOf, track } from "@/lib/events/server";

// The report download (GAMES_V2): the portfolio's profile as a report card
// (lib/report-card.mjs), from the data the profile shows, as a page the
// browser prints or saves as a PDF. Code checks and people's votes only: no
// AI letter and no AI notes.

/**
 * The site's place as a top percentage of the ranked portfolios, when the profile's tier carries it (the tier
 * board's topPct and of, PR #385); null until then, and the report shows the band of the code score instead.
 */
function placeOf(tier: NextTier): { top: number | null; of: number | null } | null {
  const t = tier as NextTier & { topPct?: number | null; of?: number | null };
  return t.tier && t.topPct != null && t.of != null ? { top: t.topPct, of: t.of } : null;
}
//   GET /report/print?url=<portfolio>  for signed-in visitors
//   GET /report/print?t=<token>        a one-time link from the report email
//       (lib/grader/links.mjs, scope "report-link"): used up on the spot, it
//       lets this browser open that one report for an hour (a signed
//       cookie), then redirects to ?url=
// 401 without either, 404 for a site not on the list or removed by its
// owner, 403 when the owner hid the grade (except for the owner), 410 for a
// used, expired or forged link.
// A report served records report_shared (stage "download", lib/events) once a
// day per person and portfolio, so reloading the page counts nothing more.
export const dynamic = "force-dynamic";
const PASS_COOKIE = "pr_report";
const PASS_MS = 60 * 60 * 1000;

const page = (status: number, title: string, text: string) =>
  new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${title} - PortfolioRank</title><style>body{margin:0;font:16px/1.5 system-ui,sans-serif;color:#16181d;background:#fff}main{max-width:560px;margin:0 auto;padding:48px 16px}a{color:#4f46e5}</style></head><body><main><h1>${title}</h1><p>${text}</p><p><a href="/">PortfolioRank</a></p></main></body></html>`,
    { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "private, no-store", "referrer-policy": "no-referrer" } }
  );

export async function GET(req: Request) {
  if (!gamesEnabled()) return page(404, "Not found", "There is nothing here.");
  const q = new URL(req.url).searchParams;
  await ensureSchema();
  const jar = await cookies();

  const token = q.get("t");
  if (token) {
    const link = await openOneTimeLink(db(), token.slice(0, 4096), { scope: "report-link", secret: authSecret() });
    if (!link.ok) return page(410, "This link has been used", "Report links from email work once, for 24 hours. Ask for a new one on the portfolio's page.");
    const url = link.subject;
    const exp = Date.now() + PASS_MS;
    jar.set(PASS_COOKIE, sign("report", `${exp}|${url}`), {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production" && !/^http:/.test(process.env.SITE_URL ?? ""),
      maxAge: PASS_MS / 1000,
      path: "/report",
    });
    return new Response(null, {
      status: 303,
      headers: { location: `/report/print?url=${encodeURIComponent(url)}`, "cache-control": "private, no-store", "referrer-policy": "no-referrer" },
    });
  }

  const url = q.get("url") ?? "";
  if (!url || !isKnownPortfolio(url) || (await isHidden(url))) return page(404, "Not found", "That portfolio isn't on PortfolioRank.");
  const session = await auth();
  const pass = unsign("report", jar.get(PASS_COOKIE)?.value);
  const passOk = (() => {
    const m = pass?.match(/^(\d{13})\|(.+)$/);
    return Boolean(m && Number(m[1]) > Date.now() && m[2] === url);
  })();
  if (!session?.raterId && !passOk) return page(401, "Sign in to download", "Reports download for signed-in visitors, or from a one-time link sent by email.");

  const state = await ownerState(db(), url);
  // A hidden grade is the owner's alone: proof only someone who can deploy to the site can give
  // (lib/games/claims.mjs controlProof), not a link from the page to a GitHub profile.
  if (state.hideGrade) {
    const proof = session?.raterId ? await proofLevel(db(), { url, owner: session.raterId }) : "none";
    if (proof === "link") {
      // Verified by a link only (an owner who hid the grade before hiding needed more): say how to get access.
      return page(
        403,
        "Prove the site is yours",
        `Your claim on this portfolio rests on a link to your GitHub profile, which collaborators can have too, so it doesn't open a hidden grade. Add the verification file or meta tag on <a href="/claim?url=${encodeURIComponent(url)}">the claim page</a>, then download the report here.`
      );
    }
    if (proof !== "control") return page(403, "Grade hidden", "The owner of this portfolio chose to hide its grade.");
  }
  // Exactly what the profile shows (lib/profile-next/load.ts), so the report gains whatever the profile gains.
  // Past the check above, a hidden grade is only ever read by its verified owner: their report is the full one.
  const d = await loadNextProfile(url, state.hideGrade);
  if (!d) return page(404, "Not found", "That portfolio isn't on PortfolioRank.");
  if (!d.report?.sections.length && !d.code) return page(404, "No report yet", "This portfolio hasn't been measured yet.");
  const html = renderReportCard({
    d,
    place: placeOf(d.tier),
    provisionalBelow: PROVISIONAL_BELOW,
    votesNote: PEOPLE_VOTES_NOTE,
    baseElo: BASE_ELO,
    siteUrl: SITE_URL,
    now: new Date(),
  });
  await track(contextOf(req), {
    name: "report_shared",
    key: ["download", session?.raterId ?? `pass:${pass}`, siteKeyOf(url), new Date().toISOString().slice(0, 10)],
    actor: session?.raterId ?? null,
    site: url,
    stage: "download",
  });
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "private, no-store", "referrer-policy": "no-referrer" } });
}
