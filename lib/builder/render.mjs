// Draws a portfolio page from the public projection (lib/builder/schema.mjs),
// in one of the designs under lib/builder/designs. Code builds the page;
// nothing the owner typed is ever markup: every string goes through esc(),
// every link through cleanUrl() again, and the page carries no script at all.
// The output is one self-contained HTML document (styles and fonts inline,
// nothing fetched), so the same string can be served on the hosted-pages
// domain later, shown in a preview frame, or saved as a file.
//
// Rules every design keeps: empty sections and empty fields are left out
// (nothing is padded to look full), one h1 (the name), an h2 per section, an
// h3 per entry, visible focus, AA contrast, no horizontal scroll at 360px
// (long links and emails wrap), and motion only when the visitor allows it.
import { DEFAULT_DESIGN, DESIGNS, publicProjection } from "./schema.mjs";
import { creditHtml, shell } from "./designs/parts.mjs";
import { draw as folio } from "./designs/folio.mjs";
import { draw as studio } from "./designs/studio.mjs";
import { draw as casebook } from "./designs/casebook.mjs";
import { draw as night } from "./designs/night.mjs";

export { CREDIT_URL, dateRange, esc, formatDate, hueOf, PAGE_CSP, shortUrl } from "./designs/parts.mjs";

const DESIGN_IMPL = { gallery: studio, resume: folio, casestudy: casebook, night };

/** Display names for the design switch, in the schema's DESIGNS order (Studio first, the default). */
export const DESIGN_NAMES = { gallery: "Studio", resume: "Folio", casestudy: "Casebook", night: "Night" };

/**
 * The whole page as an HTML document. `content` may be a draft or a public
 * projection: it is always projected again here, so a hidden field can never
 * reach the page by being passed the draft. `design` defaults to the
 * content's own theme. Project screenshots and the accent colour come from
 * the content (schema.mjs). `credit` (on unless false) adds the small "Made
 * with PortfolioRank" line free hosted pages carry; a paid plan can drop it.
 */
export function renderPortfolio(content, design, { credit = true } = {}) {
  const c = publicProjection(content);
  const d = DESIGNS.includes(design) ? design : DESIGNS.includes(c.theme) ? c.theme : DEFAULT_DESIGN;
  const out = DESIGN_IMPL[d](c, { credit: creditHtml(credit !== false) });
  const title = c.profile.headline ? `${c.profile.name} - ${c.profile.headline}` : c.profile.name || "Portfolio";
  const description = c.profile.headline || (c.profile.summary ? c.profile.summary.slice(0, 160) : "");
  return shell({ title, description, css: out.css, body: out.body, design: d, colorScheme: out.colorScheme, themeColor: out.themeColor });
}
