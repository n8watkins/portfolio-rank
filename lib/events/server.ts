import { headers } from "next/headers";
import { db } from "@/lib/db";
import { adminRaterId } from "@/lib/session-revocation.mjs";
import { SOURCES, recordEvent } from "./core.mjs";
import { SESSION_HEADER, SESSION_ID, SOURCE_HEADER } from "./source.mjs";

// The server's side of the measurement events (lib/events/core.mjs): what a
// request says about where it came from, and recording an event where the
// server already sees the action (a vote, a claim, an /add, a recheck, a
// report). Recording never throws and never changes the answer.

/**
 * What an event takes from the request: the browser's User-Agent and mobile
 * hint (for the device class and to tell bots apart), and the tab session
 * id and arrival source the site's own pages send (lib/events/client.ts
 * eventHeaders). Hashed or checked against a list before storing.
 */
export type EventContext = { ua: string | null; mobileHint: string; session: string | null; source: string | null };

type HeaderLike = { get(name: string): string | null };

/** The event context of a request (or its headers). */
export function contextOf(from: Request | HeaderLike | null | undefined): EventContext {
  const h: HeaderLike | null = from ? ("headers" in from ? from.headers : from) : null;
  const session = h?.get(SESSION_HEADER) ?? "";
  const source = h?.get(SOURCE_HEADER) ?? "";
  return {
    // No request at all: null, not "" (lib/events/core.mjs trafficOf).
    ua: h ? (h.get("user-agent") ?? "").slice(0, 400) : null,
    mobileHint: h?.get("sec-ch-ua-mobile") ?? "",
    session: SESSION_ID.test(session) ? session : null,
    source: (SOURCES as string[]).includes(source) ? source : null,
  };
}

/** The event context of the request being handled, where no Request object is at hand (Auth.js callbacks). */
export async function currentContext(): Promise<EventContext> {
  try {
    return contextOf(await headers());
  } catch {
    return contextOf(null);
  }
}

export type ServerEvent = {
  name: string;
  /** What makes it one event: the same key is the same event, counted once. */
  key: (string | number)[];
  /** The raw account or practice id (hashed before storing). */
  actor?: string | null;
  /** The portfolio's address (hashed before storing). */
  site?: string | null;
  stage?: string | null;
  reason?: string | null;
  durationMs?: number | null;
  rubric?: number | null;
  at?: Date;
};

/** Records one event from the server; the owner's own account counts as internal traffic. Never throws. */
export async function track(ctx: EventContext | null, e: ServerEvent): Promise<void> {
  try {
    const c = ctx ?? contextOf(null);
    const admin = adminRaterId();
    await recordEvent(
      db(),
      { ...e, ua: c.ua, mobileHint: c.mobileHint, session: c.session, source: c.source, internal: Boolean(admin && e.actor === admin) },
      { secret: process.env.AUTH_SECRET ?? "" }
    );
  } catch {
    // recordEvent logs its own failures; a broken context never breaks the action.
  }
}
