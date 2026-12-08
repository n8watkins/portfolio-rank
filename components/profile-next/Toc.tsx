"use client";

import { useEffect, useState } from "react";
import r from "./report.module.css";

// The table of contents beside the report on wide screens: each section's
// icon and name, sticky a third of the way down the window, with the section
// in view marked. Plain in-page links, so it works without script (only the
// mark needs it). The icons are drawn on the server and passed in. Phones
// have the section buttons under "Ways to improve" instead
// (report.module.css hides this).

export type TocItem = { id: string; label: string; icon: React.ReactNode; ink?: string };

export function Toc({ items }: { items: TocItem[] }) {
  const [current, setCurrent] = useState(items[0]?.id ?? "");
  // The ids alone: the effect must not start again when the icons are drawn again.
  const ids = items.map((it) => it.id).join(" ");
  useEffect(() => {
    const list = ids.split(" ").filter(Boolean);
    let raf = 0;
    const update = () => {
      raf = 0;
      // The section in view: the last one whose top has passed a line a third of the way down the window;
      // at the very bottom of the page, the last one.
      const line = window.innerHeight * 0.33;
      let now = list[0] ?? "";
      for (const id of list) {
        const el = document.getElementById(id);
        if (el && el.getBoundingClientRect().top <= line) now = id;
      }
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2) now = list.at(-1) ?? now;
      setCurrent(now);
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [ids]);
  return (
    <nav className={r.toc} aria-label="On this page">
      <ul>
        {items.map((it) => (
          <li key={it.id}>
            <a href={`#${it.id}`} aria-current={current === it.id ? "location" : undefined}>
              <span className={`${r.tocIc} ${it.ink ?? ""}`}>{it.icon}</span>
              {it.label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
