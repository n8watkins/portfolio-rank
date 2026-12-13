import { dataUrl, shareCard } from "@/lib/og-card";
import { readPublicFile } from "@/lib/publicFile";
import { db } from "@/lib/db";
import { loadPublicProfile } from "@/lib/profile-next/public";
import { loadProfileTier } from "@/lib/tiers-view";
import { familyOf, tierLabel } from "@/lib/tiers.mjs";
import { readGradeShot } from "@/lib/grader/server";
import { SITE_HOST } from "@/lib/site";
import { safeFetch } from "@/lib/safefetch";
import { shareImageUrl } from "@/lib/profile-next/report.mjs";

// A profile's share card (1200 by 630, lib/og-card.tsx, the grid every
// n8builds card uses), at /p/<address>/card: the portfolio's name and role
// beside its own screenshot, with its tier tile while tiers are shown, as the
// grade report's card draws it (app/grade/[id]/opengraph-image.tsx). The page
// (../page.tsx) shows it under "Is this your portfolio? Claim it or share it"
// and names it as its Open Graph image. Not found exactly when the page is.

const amber = "#fbbf24";
const TIER_BG: Record<string, string> = { S: amber, A: "#3a2a0a", B: "#1c1c21", C: "#1c1c21", D: "#1c1c21" };
const TIER_INK: Record<string, string> = { S: "#0a0a0b", A: amber, B: "#ededf0", C: "#ededf0", D: "#8b8b93" };

/** The site's top screenful (hero.jpg): from the bucket on the Worker, else from SHOTS_BASE_URL when it is a full address (local runs). */
async function heroShot(url: string): Promise<Uint8Array | null> {
  const row = (await db().execute({ sql: "SELECT shot_key FROM portfolios WHERE url = ? AND shot_key IS NOT NULL", args: [url] })).rows[0];
  if (!row) return null;
  const key = String(row.shot_key);
  const fromBucket = await readGradeShot(key, "hero.jpg").catch(() => null);
  if (fromBucket) return fromBucket;
  const base = process.env.SHOTS_BASE_URL ?? "";
  if (!/^https?:\/\//.test(base)) return null;
  const res = await fetch(`${base.replace(/\/+$/, "")}/${key}/hero.jpg`).catch(() => null);
  return res?.ok ? new Uint8Array(await res.arrayBuffer()) : null;
}

/** The most of a site's own share image the card reads. */
const MAX_SHARE_IMAGE_BYTES = 2_000_000;

/**
 * Before a site's first capture (a site added through /add): its own share image, as its polish check found it
 * loading (cache inspect:<url>), PNG or JPEG only (what the card's renderer draws), fetched with safeFetch.
 */
async function ownShareImage(url: string): Promise<{ bytes: Uint8Array; type: string } | null> {
  const row = (await db().execute({ sql: "SELECT v FROM cache WHERE k = ?", args: [`inspect:${url}`] })).rows[0];
  if (!row) return null;
  const ins = JSON.parse(String(row.v)) as { ok?: boolean; ogImage?: string | null; ogImageLoads?: boolean; finalUrl?: string };
  const src = ins.ok && ins.ogImageLoads ? shareImageUrl(ins.ogImage, ins.finalUrl ?? url) : null;
  if (!src) return null;
  const got = await safeFetch(src, { timeoutMs: 6_000 });
  const type = got?.res.headers.get("content-type")?.split(";")[0].trim().toLowerCase() ?? "";
  if (!got?.res.ok || !got.res.body || !/^image\/(png|jpeg)$/.test(type)) return null;
  const reader = got.res.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_SHARE_IMAGE_BYTES) {
      await reader.cancel().catch(() => {});
      return null;
    }
    parts.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    bytes.set(p, at);
    at += p.byteLength;
  }
  return { bytes, type };
}

export async function GET(_req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const url = decodeURIComponent((await params).slug);
  const p = await loadPublicProfile(url);
  if (!p) return new Response("Not found", { status: 404 });
  const [medium, extraBold, mark, n8, t, shot] = await Promise.all([
    readPublicFile("/og/Inter-Medium.ttf"),
    readPublicFile("/og/Inter-ExtraBold.ttf"),
    readPublicFile("/og/pr-logo.svg"),
    readPublicFile("/og/n8-icon.png"),
    p.listed ? loadProfileTier(url, null, p.hideGrade).catch(() => null) : null,
    heroShot(url)
      .then((b) => (b ? { bytes: b, type: "image/jpeg" } : ownShareImage(url)))
      .catch(() => null),
  ]);
  const letter = t?.shown ? tierLabel(t.shown) : null;
  const family = t?.shown ? (familyOf(t.shown) ?? "C") : null;
  const name = p.name;
  const tagline = p.tagline ? `${p.tagline} · ${p.domain}` : `Developer portfolio · ${p.domain}`;

  const card = shareCard({
    colors: {
      bg: "#0a0a0b",
      bgImage: "radial-gradient(circle at 80% 40%, rgba(251,191,36,0.14), rgba(10,10,11,0) 55%)",
      ink: "#ededf0",
      muted: "#8b8b93",
      body: "#c4c4cb",
      accent: amber,
    },
    font: "Inter",
    fonts: [
      { name: "Inter", data: medium, weight: 500 },
      { name: "Inter", data: extraBold, weight: 800 },
    ],
    logo: dataUrl(mark, "image/svg+xml"),
    n8Icon: dataUrl(n8, "image/png"),
    host: SITE_HOST,
    name,
    nameSize: name.length > 22 ? 46 : name.length > 14 ? 58 : 72,
    nameTracking: -1.6,
    tagline: tagline.length > 70 ? `${tagline.slice(0, 68)}…` : tagline,
    visual: (
      <div style={{ display: "flex", position: "absolute", left: 628, top: 120, width: 640, height: 430 }}>
        {shot ? (
          // eslint-disable-next-line @next/next/no-img-element -- rendered by Satori, not the browser
          <img
            src={dataUrl(shot.bytes.buffer.slice(shot.bytes.byteOffset, shot.bytes.byteOffset + shot.bytes.byteLength) as ArrayBuffer, shot.type)}
            width={640}
            height={400}
            alt=""
            style={{ borderRadius: 18, border: "1.5px solid #26262b", boxShadow: "0 30px 70px rgba(0,0,0,0.55)", objectFit: "cover", objectPosition: "left top" }}
          />
        ) : (
          <div style={{ display: "flex", width: 640, height: 400, borderRadius: 18, border: "1.5px solid #26262b", background: "#121215" }} />
        )}
        {letter && family && (
          <div
            style={{
              display: "flex",
              position: "absolute",
              left: -36,
              bottom: 0,
              width: 132,
              height: 132,
              borderRadius: 30,
              alignItems: "center",
              justifyContent: "center",
              fontSize: letter.length > 2 ? 46 : letter.length > 1 ? 62 : 76,
              fontWeight: 800,
              background: TIER_BG[family] ?? TIER_BG.C,
              color: TIER_INK[family] ?? TIER_INK.C,
              border: `3px solid ${family === "S" ? "#0a0a0b" : amber}`,
              boxShadow: "0 18px 40px rgba(0,0,0,0.5)",
            }}
          >
            {letter}
          </div>
        )}
      </div>
    ),
  });
  const headers = new Headers(card.headers);
  headers.set("cache-control", "public, max-age=3600");
  headers.set("x-robots-tag", "noindex");
  return new Response(card.body, { status: 200, headers });
}
