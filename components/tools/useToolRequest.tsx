"use client";

import { useCallback } from "react";
import { NOT_CHECKED, useHumanCheck } from "@/components/ui/useHumanCheck";
import { eventHeaders } from "@/lib/events/client";

export type ToolOutcome<T> = { ok: true; data: T } | { ok: false; error: string; message: string };

const FALLBACK: Record<string, string> = {
  bad_request: "Paste your portfolio's address, like yourname.dev.",
  bad_origin: "Something went wrong. Reload the page and try again.",
  turnstile_failed: NOT_CHECKED,
  rate_limited: "That's a lot of checks in a short time. Try again in a little while.",
  daily_limit: "That's today's limit of free checks. It resets at midnight Pacific time.",
  not_found: "The free tools aren't open right now.",
  network: "We couldn't reach PortfolioRank. Check your connection and try again.",
};

/**
 * Posts a free-tool request (app/api/tools/*, /api/add) with a Turnstile token
 * under `action`. `then` finishes the line beside Cloudflare's box, when it
 * wants one ticked first (components/ui/useHumanCheck.tsx). `body()` is asked
 * for when the request goes out, which that box can hold up for a while.
 */
export function useToolRequest(action: string, then: string) {
  const { arm, token, renew, needsTick, widget } = useHumanCheck(action, then);

  const post = useCallback(
    async <T,>(path: string, body: () => Record<string, unknown>): Promise<ToolOutcome<T>> => {
      arm();
      const turnstileToken = await token();
      // They went to another page meanwhile: nothing is sent, and this answer is shown nowhere.
      if (turnstileToken === undefined) return { ok: false, error: "left", message: "" };
      let res: Response;
      try {
        res = await fetch(path, {
          method: "POST",
          headers: { "content-type": "application/json", ...eventHeaders() },
          body: JSON.stringify({ ...body(), ...(turnstileToken ? { turnstileToken } : {}) }),
        });
      } catch {
        renew();
        return { ok: false, error: "network", message: FALLBACK.network };
      }
      renew(res.status);
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (res.ok) return { ok: true, data: data as T };
      const error = typeof data.error === "string" ? data.error : "unknown";
      const message = typeof data.message === "string" && data.message ? data.message : (FALLBACK[error] ?? "Something went wrong. Try again in a moment.");
      return { ok: false, error, message };
    },
    [arm, token, renew]
  );

  return { arm, post, needsTick, widget };
}
