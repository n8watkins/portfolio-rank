"use client";

import { useEffect, useState } from "react";
import type { SessionState } from "@/lib/session-client";
import type { ProfileDoor } from "./door";

// Whether the account menu links to the presence profile. Only an account
// that would get in sees the link; /me itself always checks again.
// A signed-out visitor, an email account, the admin, and everyone while the
// profile is off or open to all are answered here without a request. Only a
// signed-in GitHub account, while it is by invitation, asks the server: once
// per page load, and the browser keeps the answer for 10 minutes
// (app/api/presence/access/route.ts).

let asked: Promise<boolean> | null = null;

function ask(login: string): Promise<boolean> {
  // The login only keeps two accounts in one browser from sharing a kept answer; the server reads the session.
  asked ??= fetch(`/api/presence/access?for=${encodeURIComponent(login)}`)
    .then((r) => (r.ok ? r.json() : null))
    .then((b: { access?: boolean } | null) => b?.access === true)
    .catch(() => false);
  return asked;
}

export function useProfileAccess(door: ProfileDoor, session: SessionState): boolean {
  const [invited, setInvited] = useState(false);
  const github = session !== null && session !== "loading" && session.provider === "github" ? session : null;
  const login = door === "invite" && github && !github.isAdmin ? github.login : null;
  useEffect(() => {
    if (!login) return;
    let alive = true;
    void ask(login).then((yes) => alive && setInvited(yes));
    return () => {
      alive = false;
    };
  }, [login]);
  if (door === "off" || !github) return false;
  return door === "open" || github.isAdmin || invited;
}
