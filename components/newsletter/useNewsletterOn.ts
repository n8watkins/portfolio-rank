"use client";

import { useEffect, useState } from "react";

// Whether the newsletter is live, for every sign-up form and mention on a
// page: NEXT_PUBLIC_NEWSLETTER_ENABLED (the build's copy of the deploy-level
// kill switch) and then GET /api/newsletter/status (the owner's switch, and
// the subscriber count the sign-up box may show), asked once per page load
// and shared by every caller. Off until the answer says on, so nothing shows
// while the switch is off or the answer is slow.

type Status = { on: boolean; readers: number | null };

const OFF: Status = { on: false, readers: null };
const BUILT_ON = process.env.NEXT_PUBLIC_NEWSLETTER_ENABLED === "true";
let ask: Promise<Status> | null = null;

function status(): Promise<Status> {
  ask ??= fetch("/api/newsletter/status")
    .then((r) => (r.ok ? r.json() : OFF))
    .then((b: { on?: unknown; readers?: unknown }) =>
      b.on === true ? { on: true, readers: typeof b.readers === "number" && Number.isInteger(b.readers) ? b.readers : null } : OFF
    )
    .catch(() => OFF);
  return ask;
}

/** { on, readers }: readers is the count to show ("Join 37 readers"), null below the threshold. */
export function useNewsletterStatus(): Status {
  const [s, setS] = useState<Status>(OFF);
  useEffect(() => {
    if (!BUILT_ON) return;
    let live = true;
    status().then((v) => live && setS(v));
    return () => {
      live = false;
    };
  }, []);
  return s;
}

export function useNewsletterOn(): boolean {
  return useNewsletterStatus().on;
}
