"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Vote } from "lucide-react";
import { PollBar } from "@/components/home/PollBar";
import { NOT_CHECKED, useHumanCheck } from "@/components/ui/useHumanCheck";
import { closesOn, voteCount } from "@/lib/polls/format";
import type { PublicPoll } from "@/lib/polls/server";

/** The card's first read (GET /api/polls/<id>/vote): this visitor's vote, and the poll as it is now. */
type FirstRead = { mine: number | null; open: boolean; turnstile: boolean; poll?: PublicPoll };

/** How long a vote waits for that read, before it goes on without. */
const READ_WAIT = 5_000;

/**
 * This week's poll (app/api/polls). One vote per visitor, no sign-in: the
 * server keys it on the browser and the account. The card asks for this
 * visitor's vote and the totals as they are now once it scrolls into view, so
 * the cached page stays the same for everyone.
 */
export function PollCard({ poll: initial }: { poll: PublicPoll }) {
  const [poll, setPoll] = useState(initial);
  const [mine, setMine] = useState<number | null>(null);
  // The home page is cached for a few minutes, so its poll can have closed meanwhile.
  const [closed, setClosed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const box = useRef<HTMLElement>(null);
  const { arm, disarm, token, renew, widget } = useHumanCheck("poll-vote", "your vote counts");
  // A vote in the card's first moment waits for this: it says whether they voted before, and whether a vote needs the check.
  const firstRead = useRef<Promise<FirstRead | null> | null>(null);
  // Set once a vote is sent: its answer is newer than the first read, which must not overwrite it.
  const sent = useRef(false);

  /** Shows their vote, or that the poll closed. Either way there is nothing left to send, so the check goes. False when there is. */
  const finish = useCallback(
    (b: { mine?: number | null; open?: boolean }) => {
      const over = typeof b.mine === "number" || b.open === false;
      if (typeof b.mine === "number") setMine(b.mine);
      if (b.open === false) setClosed(true);
      if (over) disarm();
      return over;
    },
    [disarm]
  );

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let done = false;
    const io = new IntersectionObserver(
      (entries) => {
        if (done || !entries.some((e) => e.isIntersecting)) return;
        done = true;
        io.disconnect();
        firstRead.current = fetch(`/api/polls/${poll.id}/vote`)
          .then((r) => (r.ok ? r.json() : null))
          .then((b: FirstRead | null) => {
            if (!b || sent.current) return b;
            if (b.poll) setPoll(b.poll);
            if (!finish(b) && b.turnstile) arm();
            return b;
          })
          .catch(() => null);
      },
      { rootMargin: "200px" }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [poll.id, arm, finish]);

  const vote = async (option: number) => {
    setBusy(true);
    setError("");
    try {
      const read = await Promise.race([firstRead.current, new Promise<null>((r) => setTimeout(() => r(null), READ_WAIT))]);
      if (read && finish(read)) return;
      // Unless that read said no: one that failed or didn't come said nothing, and the live site always wants the check.
      if (read?.turnstile !== false) arm();
      const turnstileToken = await token();
      if (turnstileToken === undefined) return;
      sent.current = true;
      const res = await fetch(`/api/polls/${poll.id}/vote`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ option, ...(turnstileToken ? { turnstileToken } : {}) }),
      });
      const b = (await res.json().catch(() => ({}))) as { mine?: number; poll?: PublicPoll; error?: string };
      if (b.poll) setPoll(b.poll);
      if (finish({ mine: b.mine, open: b.error === "closed" ? false : undefined })) return;
      renew(res.status);
      setError(b.error === "turnstile_failed" ? NOT_CHECKED : "Your vote didn't go through. Try again in a moment.");
    } catch {
      renew();
      setError("Your vote didn't go through. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  const voted = mine !== null;
  // The choices give way to the results.
  const results = voted || closed;
  const max = Math.max(...poll.options.map((o) => o.votes));

  return (
    <section ref={box} aria-labelledby={`poll-${poll.id}`} className="card flex h-full flex-col p-5 sm:p-6">
      <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-mute">
        <Vote className="h-4 w-4" aria-hidden /> Poll of the week
      </p>
      <h3 id={`poll-${poll.id}`} className="mt-2 text-xl font-bold tracking-tight text-balance">
        {poll.question}
      </h3>
      {poll.detail && <p className="mt-1 text-sm text-mute">{poll.detail}</p>}

      {poll.kind === "hero" ? (
        <div className="mt-4 grid flex-1 grid-cols-2 gap-3">
          {poll.options.map((o) => (
            <button
              key={o.index}
              type="button"
              disabled={results || busy}
              onClick={() => vote(o.index)}
              aria-pressed={mine === o.index}
              aria-label={results ? `${o.label}: ${o.percent}%, ${voteCount(o.votes)}` : `Vote for ${o.label}${o.site ? `, ${o.site.domain}` : ""}`}
              className={`group relative flex flex-col overflow-hidden rounded-xl border bg-raised text-left transition disabled:cursor-default ${
                mine === o.index ? "border-accent ring-2 ring-accent" : results ? "border-edge" : "card-hover border-edge hover:border-edge-strong"
              }`}
            >
              <span className="relative block aspect-[16/10] w-full">
                {o.site?.hero && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={o.site.hero} alt="" loading="lazy" decoding="async" className="absolute inset-0 h-full w-full object-cover object-top" />
                )}
                {results && (
                  <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/55 to-transparent p-3 pt-8 text-white">
                    {mine === o.index && (
                      <span className="mb-1 inline-flex items-center gap-1 rounded-full bg-fill px-2 py-0.5 text-[11px] font-bold text-on-fill">
                        <Check className="h-3 w-3" aria-hidden /> Your vote
                      </span>
                    )}
                    <span className="block text-2xl font-bold tabular-nums">{o.percent}%</span>
                    <span className="block text-xs text-white/80">{voteCount(o.votes)}</span>
                  </span>
                )}
              </span>
              <span className="flex items-center justify-between gap-2 border-t border-edge bg-card px-3 py-2 text-sm">
                <span className="min-w-0 truncate">
                  <span className="font-semibold">{o.label}</span> {o.site && <span className="text-mute">{o.site.domain}</span>}
                </span>
                {!results && <span className="shrink-0 text-xs font-semibold text-accent">Vote</span>}
              </span>
            </button>
          ))}
        </div>
      ) : (
        <div className="mt-4 grid flex-1 content-start gap-3">
          {poll.options.map((o) =>
            results ? (
              // As tall as the button it replaces, so nothing moves when a returning voter's results arrive.
              <div key={o.index} className="flex min-h-11 flex-col justify-center">
                <PollBar label={o.label} votes={o.votes} pct={o.percent} lead={o.votes === max && max > 0} mine={mine === o.index} />
              </div>
            ) : (
              <button
                key={o.index}
                type="button"
                disabled={busy}
                onClick={() => vote(o.index)}
                className="card-hover h-11 rounded-lg border border-edge bg-card px-4 text-left text-sm font-semibold"
              >
                {o.label}
              </button>
            )
          )}
        </div>
      )}

      {widget}
      {error && (
        <p role="alert" className="mt-3 text-sm text-down">
          {error}
        </p>
      )}
      <p role="status" className="mt-4 text-xs text-mute">
        {closed ? `This poll just closed, with ${voteCount(poll.total)}.` : `${voted ? `Thanks. ${voteCount(poll.total)} so far.` : "One vote per visitor, no sign-in."} Closes ${closesOn(poll.closesAt)}.`}
      </p>
    </section>
  );
}
