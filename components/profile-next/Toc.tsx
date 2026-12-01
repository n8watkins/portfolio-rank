"use client";

import { useEffect, useState } from "react";
import r from "./report.module.css";

// The table of contents beside the report on wide screens: section names
// only, sticky, with the section in view marked. Plain in-page links, so it
// works without script (only the mark needs it). Phones have the section
// buttons under "Ways to improve" instead (report.module.css hides this).

export function Toc({ items }: { items: { id: string; label: string }[] }) {
  const [current, setCurrent] = useState(items[0]?.id ?? "");
  useEffect(() => {
    let raf = 0;
    const update = () => {
      raf = 0;
      // The section in view: the last one whose top has passed a line a third of the way down the window;
      // at the very bottom of the page, the last one.
      const line = window.innerHeight * 0.33;
      let now = items[0]?.id ?? "";
      for (const it of items) {
        const el = document.getElementById(it.id);
        if (el && el.getBoundingClientRect().top <= line) now = it.id;
      }
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2) now = items.at(-1)?.id ?? now;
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
  }, [items]);
  return (
    <nav className={r.toc} aria-label="On this page">
      <ul>
        {items.map((it) => (
          <li key={it.id}>
            <a href={`#${it.id}`} aria-current={current === it.id ? "location" : undefined}>
              {it.label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
