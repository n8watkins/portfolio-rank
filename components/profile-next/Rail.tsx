import { SquareArrowOutUpRight } from "lucide-react";
import { NewsletterSignup } from "@/components/newsletter/NewsletterSignup";
import r from "./report.module.css";

// What sits beside the report on a very wide screen (1440 px and up), and as
// one quiet card at the very end of the page below that: who builds
// PortfolioRank, with a link to n8builds.dev, and the newsletter's sign-up
// once the newsletter is on.

/** The newsletter's sign-up, as the blog's sidebar has it. Nothing unless `on` says the newsletter is on. */
export function NewsletterCard({ on }: { on: boolean }) {
  if (!on) return null;
  return <NewsletterSignup form="sidebar" layout="stack" className={r.railNews} />;
}

export function Rail({ newsletter }: { newsletter: boolean }) {
  return (
    <aside className={r.rail} aria-label="More from the maker">
      <NewsletterCard on={newsletter} />
      <div className={r.railCard} data-rail="n8builds">
        <div>
          <p className={r.railK}>n8builds</p>
          <p className={r.railP}>PortfolioRank is built by n8builds.</p>
        </div>
        <a className={r.railA} href="https://n8builds.dev" target="_blank" rel="noopener">
          See what else I build
          <SquareArrowOutUpRight aria-hidden />
        </a>
      </div>
    </aside>
  );
}
