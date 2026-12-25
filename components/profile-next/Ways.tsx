"use client";

import { useMemo, useState } from "react";
import { ArrowRight, WandSparkles } from "lucide-react";
import { fixPrompt } from "@/lib/profile-next/prompt.mjs";
import { PromptButton } from "./PromptButton";
import { TileLink } from "./TileLink";
import s from "./profile-next.module.css";
import r from "./report.module.css";

// "Ways to improve", at the top of the report: one card per recommendation,
// each with a tick box, all ticked to begin with. "Copy N as a prompt" copies
// only the ticked ones, as one prompt for an AI coding tool
// (lib/profile-next/prompt.mjs). Each card names its section and goes there.
// Without script the boxes still tick and the list still reads; only the
// button needs it.

export type WayCard = {
  id: string;
  section: string;
  sectionName: string;
  title: string;
  detail: string;
  prompt: string;
  scores?: { label: string; value: number; st: string }[];
};

const SCORE_CLASS: Record<string, string> = { yes: r.scYes, warn: r.scWarn, no: r.scNo };

export function Ways({ ways, url, checkedOn, method, none }: { ways: WayCard[]; url: string; checkedOn: string | null; method: React.ReactNode; none: { title: string; note: string | null } }) {
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const ticked = useMemo(() => ways.filter((w) => !off.has(w.id)), [ways, off]);
  const prompt = useMemo(() => fixPrompt({ url, checkedOn, items: ticked.map((w) => w.prompt) }), [url, checkedOn, ticked]);
  const n = ways.length;
  return (
    <>
      <div className={r.waysHead}>
        <div className={r.waysT}>
          <h2 className={`${r.waysH}${n ? "" : ` ${r.waysNone}`}`} id="pn-ways-h">
            {n === 0 ? none.title : n === 1 ? "1 way to improve" : `${n} ways to improve`}
          </h2>
          {method}
        </div>
        {n > 0 && (
          <PromptButton prompt={prompt} site={url} className={`${s.fixBtn} ${r.copyBtn}`} disabled={ticked.length === 0}>
            <WandSparkles className={s.icS} aria-hidden />
            <span aria-live="polite">{ticked.length ? `Copy ${ticked.length} as a prompt` : "Tick one to copy"}</span>
          </PromptButton>
        )}
      </div>
      {n === 0 && none.note && <p className={r.sel}>{none.note}</p>}
      {n > 0 && (
        <>
          <p className={r.sel}>Tick the ones to work on, then copy them.</p>
          <ul className={r.recs}>
            {ways.map((w) => (
              <li key={w.id} className={`${r.rec}${off.has(w.id) ? ` ${r.recOff}` : ""}`} data-way={w.id}>
                <label className={r.recL}>
                  <input
                    type="checkbox"
                    checked={!off.has(w.id)}
                    onChange={(e) =>
                      setOff((prev) => {
                        const next = new Set(prev);
                        if (e.target.checked) next.delete(w.id);
                        else next.add(w.id);
                        return next;
                      })
                    }
                  />
                  <span className={r.recT}>
                    <b>{w.title}</b>
                    {w.scores && w.scores.length > 0 && (
                      <span className={r.recScores}>
                        {w.scores.map((sc) => (
                          <span key={sc.label} className={`${r.sc} ${SCORE_CLASS[sc.st] ?? ""}`}>
                            {sc.label} <b>{sc.value}</b>
                          </span>
                        ))}
                      </span>
                    )}
                    <small>{w.detail}</small>
                  </span>
                </label>
                <TileLink target={`pn-${w.section}`} className={`${r.recArea} ${r[`ink-${w.section}`] ?? ""}`}>
                  {w.sectionName}
                  <ArrowRight aria-hidden />
                </TileLink>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
