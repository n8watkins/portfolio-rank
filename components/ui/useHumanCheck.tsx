"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Turnstile, prefetchTurnstile, type TurnstileHandle } from "@/components/ui/Turnstile";

// Cloudflare's "are you a person?" check for a form anyone can send: the poll
// of the week, the email sign-in, the newsletter, "Report a problem" and /add.
//
// Most visitors never see it. Now and then Cloudflare shows a box to tick, and
// the request has to wait for that tick: without a token the live site refuses
// it (lib/turnstile.ts), and resetting the widget meanwhile takes the box away
// from under the visitor. Each form once had its own copy of this waiting, and
// some lost the vote or the sign-in link that way, so there is only this one.
//
//   const human = useHumanCheck("poll-vote", "your vote counts");
//   <form onFocus={human.arm} onPointerEnter={human.arm}> ... {human.widget} </form>
//
//   human.arm();
//   const token = await human.token();
//   if (token === undefined) return;       // the form was closed or left: send nothing
//   const res = await fetch(...);          // with no token (null) too: the server decides
//   if (!res.ok) human.renew(res.status);  // the form stays; human.renew() when the request broke off
//
// What goes out is what the form says at that moment, so read its fields after
// token(). Lock them while it is busy, except while the box is there
// (needsTick): that can take a while, and it is when a typo gets noticed.

/** Shown when the server turned a request down for lack of a good token (its error "turnstile_failed"). */
export const NOT_CHECKED = "We couldn't check that you're a person. If Cloudflare shows a box, tick it, then try again. Still stuck? Reload the page.";

const STEP = 150;
/** The wait for a check that asks nothing of the visitor. It takes a moment, or several seconds on a slow connection. */
const QUIET_WAIT = 10_000;
/** The wait while the box is there to be ticked. */
const TICK_WAIT = 120_000;

type Check = {
  armed: boolean;
  token: string | null;
  /** The widget couldn't run (blocked, offline, a host its key doesn't list). */
  failed: boolean;
  /** Cloudflare's box is there, waiting for its tick. */
  asking: boolean;
  /** The last request took the token with it. */
  spent: boolean;
  /** Moves on when the widget goes away, which drops a request still waiting for it. */
  round: number;
  /** The form has left the page: nothing starts any more. */
  gone: boolean;
};

const FRESH = { token: null, failed: false, asking: false, spent: false };

async function waitForToken(check: Check, restart: () => void): Promise<string | null | undefined> {
  if (check.gone) return undefined;
  if (!check.armed) return null;
  const { round } = check;
  const since = Date.now();
  // It can fail for a moment (offline, a slow network), before the press or after it: each press starts it once more.
  let again = true;
  while (!check.token && Date.now() - since < (check.asking ? TICK_WAIT : QUIET_WAIT)) {
    if (check.failed) {
      if (!again) break;
      again = false;
      restart();
    }
    await new Promise((r) => setTimeout(r, STEP));
    if (check.round !== round) return undefined;
  }
  check.spent = check.token !== null;
  return check.token;
}

/**
 * `action` is the name the server checks the token under. `then` finishes the
 * line shown beside the box while a request waits for it: "tick the box and
 * your vote counts".
 */
export function useHumanCheck(action: string, then: string) {
  const check = useRef<Check>({ armed: false, round: 0, gone: false, ...FRESH });
  const handle = useRef<TurnstileHandle>(null);
  const line = useRef<HTMLParagraphElement>(null);
  const [armed, setArmed] = useState(false);
  const [needsTick, setNeedsTick] = useState(false);
  const [waiting, setWaiting] = useState(false);
  // The box is on screen: from the moment it asks until a reset folds it away. Without a box the widget takes no room.
  const [shown, setShown] = useState(false);

  /** Starts the check: on the form's first focus or hover, and again before asking for the token. */
  const arm = useCallback(() => {
    if (check.current.armed || check.current.gone) return;
    check.current.armed = true;
    prefetchTurnstile();
    setArmed(true);
  }, []);

  /** Takes the widget away, for a form that is closed or done, and drops a request that waits for it. */
  const disarm = useCallback(() => {
    Object.assign(check.current, FRESH, { armed: false, round: check.current.round + 1 });
    setArmed(false);
    setNeedsTick(false);
    setShown(false);
  }, []);

  // Leaving the page takes the widget away too.
  useEffect(() => {
    const c = check.current;
    c.gone = false;
    return () => {
      Object.assign(c, FRESH, { round: c.round + 1, gone: true });
    };
  }, []);

  const restart = useCallback(() => {
    Object.assign(check.current, FRESH);
    setShown(false);
    handle.current?.reset();
  }, []);

  /**
   * The token to send: a string, or null when there is none to be had (never
   * armed, the widget couldn't run, or the wait was over). Undefined when the
   * form went away meanwhile: then send nothing.
   */
  const token = useCallback(async () => {
    setWaiting(true);
    const t = await waitForToken(check.current, restart);
    setWaiting(false);
    return t;
  }, [restart]);

  /**
   * After a request that didn't do its job, when the form stays: a token works
   * only once, so this asks for a new one. `status` is the answer's; leave it
   * out when none came, as the server may have used the token before the
   * connection broke. A 400 leaves the token good: every route looks at what
   * the form says before it looks at the token. A box still waiting for its
   * tick is left alone, and so is a token nobody sent.
   */
  const renew = useCallback(
    (status?: number) => {
      if (status !== 400 && check.current.spent && !check.current.asking) restart();
    },
    [restart]
  );

  // Someone who pressed the button has to see the box their request waits for; on a short screen it can be past the edge.
  useEffect(() => {
    if (needsTick && waiting) line.current?.scrollIntoView({ block: "nearest" });
  }, [needsTick, waiting]);

  const widget = armed ? (
    <div className={shown ? "mt-3" : ""}>
      <Turnstile
        ref={handle}
        action={action}
        onToken={(t) => {
          Object.assign(check.current, FRESH, { token: t });
          setNeedsTick(false);
        }}
        onExpire={() => {
          check.current.token = null;
        }}
        onError={() => {
          Object.assign(check.current, { failed: true, asking: false });
          setNeedsTick(false);
        }}
        onInteractive={() => {
          Object.assign(check.current, { failed: false, asking: true });
          setNeedsTick(true);
          setShown(true);
        }}
        // As tall as the box from the start: Cloudflare says it asks just before it unfolds it.
        className={shown ? "min-h-[70px]" : ""}
      />
      {/* In the page before it has anything to say: a screen reader reads out what changes in it. */}
      <p ref={line} role="status" className={needsTick ? "mt-2 scroll-mb-4 text-sm text-pretty" : ""} data-human-tick={needsTick || undefined}>
        {needsTick && `Cloudflare wants a quick check first: tick the box${waiting ? ` and ${then}` : ""}.`}
      </p>
    </div>
  ) : null;

  return { arm, disarm, token, renew, needsTick, widget };
}
