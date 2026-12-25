"use client";

import { useState } from "react";
import { SUBMIT_LINK } from "@/lib/nav";
import { EMAIL_SIGNIN_ENABLED } from "@/lib/signin/flag";

const ITEMS: { q: string; a: React.ReactNode }[] = [
  {
    q: "How are portfolios ranked?",
    a: (
      <>
        Each site&apos;s starting rank comes from checks our code measures; then
        head-to-head votes move it, as an ELO rating (like chess).{" "}
        <a href="/how" className="text-accent hover:underline">
          Full explanation&nbsp;→
        </a>
      </>
    ),
  },
  {
    q: "What does the AI do?",
    a: `Code measures the facts that rank a site (links, domain, speed, a fresh footer and the like), and people's votes move it from there. The owner reviews what is listed. No AI model grades a page and no AI comparison runs: an AI check that asks whether a page is a portfolio exists, but it is switched off, and it never changes the rank.`,
  },
  {
    q: "Why do I have to sign in to vote?",
    a: `So each vote that counts has a person behind it. Without an account you get a few practice votes, and they start counting when you sign in with GitHub${EMAIL_SIGNIN_ENABLED ? " or a link sent to your email" : ""}.`,
  },
  {
    q: "What are Superstars (⭐)?",
    a: "Signed in, you earn one ⭐ every 5 votes and can keep up to 5. Spend one on a site you think is exceptional - that vote counts double.",
  },
  {
    q: "Why are face-offs screenshots, not the live site?",
    a: "So a vote takes a few seconds and never makes you leave. We take a desktop and a phone screenshot of each site. Speed and the other checks are measured separately and saved on each portfolio's page.",
  },
  {
    q: "My portfolio is on here - how do I get it off?",
    a: (
      <>
        No problem -{" "}
        <a href="/claim" className="text-accent hover:underline">
          prove it&apos;s yours and remove it
        </a>{" "}
        yourself. 24 hours later it leaves the list, voting and the leaderboard for good; until then you can cancel.
      </>
    ),
  },
  {
    q: "How do I get added?",
    a: (
      <>
        <a
          href={SUBMIT_LINK.href}
          {...(SUBMIT_LINK.newTab ? { target: "_blank", rel: "noopener noreferrer" } : {})}
          className="text-accent hover:underline"
        >
          Add your portfolio
        </a>{" "}
        - it&apos;s free. Every check runs at once; it gets a rank and joins the face-offs after a person has looked at it.
      </>
    ),
  },
];

export function FAQ() {
  // Accordion: one panel open at a time. Animated open/close via the
  // grid-template-rows 0fr→1fr trick (see .accordion-panel in globals.css).
  const [open, setOpen] = useState<number | null>(null);

  return (
    <section className="mx-auto mt-16 max-w-3xl">
      <h2 className="mb-4 text-center text-lg font-semibold">FAQ</h2>
      <div className="space-y-2">
        {ITEMS.map((it, i) => {
          const isOpen = open === i;
          return (
            <div
              key={it.q}
              className="overflow-hidden rounded-xl border border-edge bg-card"
            >
              <button
                id={`faq-q-${i}`}
                onClick={() => setOpen(isOpen ? null : i)}
                aria-expanded={isOpen}
                aria-controls={`faq-a-${i}`}
                className="flex w-full cursor-pointer items-center justify-between px-4 py-3 text-left text-sm font-semibold"
              >
                {it.q}
                <span
                  className={`ml-3 shrink-0 text-mute transition-transform duration-300 ${
                    isOpen ? "rotate-180" : ""
                  }`}
                >
                  ⌄
                </span>
              </button>
              <div
                id={`faq-a-${i}`}
                aria-labelledby={`faq-q-${i}`}
                // `inert` while collapsed keeps the zero-height answer (and any
                // links inside it) out of the tab order and the a11y tree.
                inert={!isOpen}
                className={`accordion-panel grid transition-all duration-300 ease-out ${
                  isOpen ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"
                }`}
              >
                <div className="overflow-hidden">
                  <p className="px-4 pb-3 text-sm leading-relaxed text-mute">
                    {it.a}
                  </p>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
