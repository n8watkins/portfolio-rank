import { Bot } from "lucide-react";

// What the AI check does, for both grading pages (app/grading/page.tsx with
// RANKING_V2 off, components/tiers/EloGrading.tsx with it on), owner
// 2026-11-23: no model grades a page in normal running; grades and tiers come
// from code measurements, face-off votes move the ranking and the owner
// reviews what is listed. The check that asks whether a page is a portfolio
// exists, switched off, and no AI comparison runs (RANKING.md).

export function GeminiQuestions() {
  return (
    <>
      <h3 className="flex items-center gap-2 font-bold">
        <Bot className="h-4 w-4 text-mute" aria-hidden /> The AI check is switched off
      </h3>
      <p className="mt-2 text-sm text-mute">
        Grades and tiers come from code measurements. Face-off votes move the ranking, and the owner reviews what is listed. No AI model
        grades a page, and no AI comparison runs.
      </p>
      <p className="mt-2 text-sm text-mute">
        An AI check that asks whether a page is a portfolio at all exists, but it is switched off. Even when on, it never sets a rank or a tier.
      </p>
    </>
  );
}
