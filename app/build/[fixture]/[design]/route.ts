import { builderPreviewAllowed } from "@/lib/builder/flag.mjs";
import { FIXTURES, type FixtureName } from "@/lib/builder/fixtures";
import { renderPortfolio } from "@/lib/builder/render.mjs";
import { DESIGNS } from "@/lib/builder/schema.mjs";

// One builder design drawn from one synthetic fixture, as the whole page a
// hosted portfolio would be (lib/builder/render.mjs), for checking it at real
// phone widths. Local only: BUILDER_ENABLED and a dev or test build
// (lib/builder/flag.mjs); a 404 everywhere else.
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ fixture: string; design: string }> }) {
  if (!builderPreviewAllowed()) return new Response("Not found", { status: 404 });
  const { fixture, design } = await params;
  if (!Object.hasOwn(FIXTURES, fixture) || !DESIGNS.includes(design)) return new Response("Not found", { status: 404 });
  const html = renderPortfolio(FIXTURES[fixture as FixtureName], design);
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-robots-tag": "noindex",
      // The page's own policy: no script, no outside requests. Hosted pages get the same.
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
    },
  });
}
