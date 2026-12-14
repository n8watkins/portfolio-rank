"use client";

import { useEffect } from "react";
import { track } from "@/lib/events/client";

/**
 * The home page's measurement events (lib/events): homepage_view as it shows
 * (the page itself is the same cached render for everyone, so only the
 * browser knows), and entry_selected when a way in marked data-entry is
 * followed. Renders nothing.
 */
export function HomeEvents() {
  useEffect(() => {
    track("homepage_view");
    const onClick = (e: MouseEvent) => {
      // A link or button followed, inside the nearest marked way in (the innermost mark wins).
      const hit = (e.target as Element | null)?.closest?.("a, button");
      const el = hit?.closest("[data-entry]");
      const main = document.getElementById("main");
      if (!hit || !el || !main?.contains(el)) return;
      track("entry_selected", { stage: el.getAttribute("data-entry") ?? "other" });
    };
    document.addEventListener("click", onClick, { capture: true });
    return () => document.removeEventListener("click", onClick, { capture: true });
  }, []);
  return null;
}
