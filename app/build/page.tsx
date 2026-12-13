import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { builderPreviewAllowed } from "@/lib/builder/flag.mjs";
import { FIXTURES, FIXTURE_NAMES } from "@/lib/builder/fixtures";
import { DESIGN_NAMES, renderPortfolio } from "@/lib/builder/render.mjs";
import { DESIGNS, publishBlockers } from "@/lib/builder/schema.mjs";

// The portfolio builder's fixture preview: each design drawn from each
// synthetic draft, at phone and desktop width. Local only (BUILDER_ENABLED
// and a dev or test build, lib/builder/flag.mjs); a 404 everywhere else.
// Each frame is the page as a string (srcDoc), so it runs with no script and
// its own styles, exactly as a hosted page would.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Builder preview - PortfolioRank", robots: { index: false, follow: false } };

const DESKTOP = 1280;
const SCALE = 0.45;

export default function BuilderPreview() {
  if (!builderPreviewAllowed()) notFound();
  return (
    <div className="wrap py-10">
      <h1 className="text-2xl font-semibold">Builder preview</h1>
      <p className="mt-2 max-w-2xl text-mute">Three designs drawn by code from synthetic drafts. Open one alone to check it at any width.</p>
      {FIXTURE_NAMES.map((fixture) => {
        const blockers = publishBlockers(FIXTURES[fixture]);
        return (
          <section key={fixture} aria-labelledby={`fx-${fixture}`} className="mt-12">
            <h2 id={`fx-${fixture}`} className="text-xl font-semibold capitalize">
              {fixture} draft
            </h2>
            {blockers.length > 0 && (
              <ul className="mt-2 text-sm text-mute">
                {blockers.map((b) => (
                  <li key={b}>Before publishing: {b}</li>
                ))}
              </ul>
            )}
            {DESIGNS.map((design: string) => {
              const html = renderPortfolio(FIXTURES[fixture], design);
              return (
                <div key={design} className="mt-6">
                  <h3 className="font-semibold">
                    {DESIGN_NAMES[design as keyof typeof DESIGN_NAMES]}{" "}
                    <a className="text-sm font-normal text-accent underline" href={`/build/${fixture}/${design}`}>
                      open alone
                    </a>
                  </h3>
                  <div className="mt-3 flex flex-wrap items-start gap-6">
                    <iframe title={`${fixture}, ${design}, phone`} srcDoc={html} sandbox="" width={390} height={760} className="rounded-lg border border-edge bg-white" />
                    <div style={{ width: DESKTOP * SCALE, height: 900 * SCALE }} className="overflow-hidden rounded-lg border border-edge">
                      <iframe title={`${fixture}, ${design}, desktop`} srcDoc={html} sandbox="" width={DESKTOP} height={900} style={{ transform: `scale(${SCALE})`, transformOrigin: "0 0" }} />
                    </div>
                  </div>
                </div>
              );
            })}
          </section>
        );
      })}
    </div>
  );
}
