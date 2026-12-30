import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ProfileNext } from "@/components/profile-next/ProfileNext";
import { loadNextProfile } from "@/lib/profile-next/load";
import { loadSeoExtras, profileJsonLd, type Profile } from "@/lib/profile";
import { indexable, profileDescription, type SeoFacts } from "@/lib/profile-seo";
import { jsonLdHtml } from "@/lib/json-ld";
import { SITE_URL } from "@/lib/site";

// A portfolio's profile, /p/<address> (components/profile-next: the owner's
// "Banner" pick, tried out at /p/<address>/next until 2026-12-08, which now
// redirects here, next.config.ts). Every listed site that works has one; a
// site added through "Add your portfolio" has one once that is launched
// (lib/profile-next/public.ts). Rendered on first visit and then served from
// the cache, re-rendered at most every 5 minutes (ISR), and anew once a change
// to it purged the cached page (lib/edge-purge.ts purgeProfile): nothing here
// depends on who is looking; the like state, the lists and the owner's "Check
// again" load in the browser.
export const revalidate = 300;

export async function generateStaticParams() {
  return [];
}

/** The page's own share card (./card/route.tsx), which is also its Open Graph image. */
const cardPath = (p: Profile) => `${p.path}/card`;

/** What search engines read about the profile (lib/profile-seo.ts): its grade's public part, the health check and its social links. */
async function seoFacts(p: Profile): Promise<SeoFacts> {
  const { hidden, inLibrary, socials } = await loadSeoExtras(p.url);
  return { name: p.name, url: p.url, domain: p.domain, tagline: p.tagline, report: p.report, hidden, inLibrary, socials };
}

const titleOf = (p: Profile) => `${p.name} - PortfolioRank`;

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const d = await loadNextProfile(decodeURIComponent(slug));
  if (!d) return {};
  const { p } = d;
  const facts = await seoFacts(p);
  const title = titleOf(p);
  // Indexed: a real profile by code that the health check does not hide (lib/profile-seo.ts indexable).
  // Not in the library, a Gemini "not a portfolio", a hidden site or an added one: noindex.
  const index = indexable(facts);
  const description = index ? profileDescription(facts) : p.tagline ? `${p.tagline} · ${p.domain}` : `Developer portfolio · ${p.domain}`;
  const canonical = `${SITE_URL}${p.path}`;
  const image = cardPath(p);
  return {
    title,
    description,
    ...(index ? {} : { robots: { index: false, follow: true } }),
    alternates: { canonical },
    openGraph: { title, description, url: canonical, type: "profile", images: [{ url: image, width: 1200, height: 630 }] },
    twitter: { card: "summary_large_image", title, description, images: [image] },
  };
}

export default async function ProfilePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const d = await loadNextProfile(decodeURIComponent(slug));
  // An address PortfolioRank doesn't show: unknown, removed by its owner, or not working (lib/profile-next/public.ts).
  if (!d) notFound();
  const { p } = d;
  // A ProfilePage about the person and its breadcrumb trail, indexable profiles only.
  const jsonLd = profileJsonLd(await seoFacts(p), { canonical: `${SITE_URL}${p.path}`, title: titleOf(p) });
  return (
    <>
      {jsonLd && <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdHtml(jsonLd) }} />}
      <ProfileNext d={d} cardImage={cardPath(p)} />
    </>
  );
}
