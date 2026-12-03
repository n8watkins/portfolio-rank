"use client";

import { useId, useState } from "react";
import { Monitor, Smartphone } from "lucide-react";
import r from "./report.module.css";

// Speed's Mobile and Desktop tabs: one panel shows at a time, Mobile first.
// The panels are drawn on the server and passed in; arrow keys move between
// the tabs, as a tab list should.

export function SpeedTabs({ tabs }: { tabs: { id: string; name: string; panel: React.ReactNode }[] }) {
  const [on, setOn] = useState(tabs[0]?.id ?? "");
  const base = useId();
  const move = (e: React.KeyboardEvent, i: number) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = tabs[(i + step + tabs.length) % tabs.length];
    setOn(next.id);
    document.getElementById(`${base}-tab-${next.id}`)?.focus();
  };
  return (
    <>
      <div className={r.tabs} role="tablist" aria-label="Device">
        {tabs.map((t, i) => {
          const Icon = t.id === "desktop" ? Monitor : Smartphone;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              id={`${base}-tab-${t.id}`}
              aria-selected={on === t.id}
              aria-controls={`${base}-panel-${t.id}`}
              tabIndex={on === t.id ? 0 : -1}
              onClick={() => setOn(t.id)}
              onKeyDown={(e) => move(e, i)}
            >
              <Icon aria-hidden />
              {t.name}
            </button>
          );
        })}
      </div>
      {tabs.map((t) => (
        <div key={t.id} role="tabpanel" id={`${base}-panel-${t.id}`} aria-labelledby={`${base}-tab-${t.id}`} hidden={on !== t.id} data-device={t.id} className={r.tabPanel}>
          {t.panel}
        </div>
      ))}
    </>
  );
}
