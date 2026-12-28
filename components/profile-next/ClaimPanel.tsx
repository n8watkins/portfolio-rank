"use client";

import { useCallback, useEffect, useState } from "react";
import { signIn } from "next-auth/react";
import { BadgeCheck, Clock, Code2, Eye, EyeOff, FileText, LoaderCircle, RefreshCw, ShieldCheck, Trash2, TriangleAlert, UserCheck } from "lucide-react";
import { CopyButton } from "@/components/ui/CopyButton";
import { useClientSession } from "@/lib/session-client";
import { rememberRecheckNotice } from "./CheckAgain";
import s from "./profile-next.module.css";
import r from "./report.module.css";
import c from "./claim.module.css";
import { eventHeaders } from "@/lib/events/client";
import { EMAIL_CLAIM_NOTE } from "@/components/claim/email-note";

// The claim on the profile itself (CLAIMS_ENABLED, lib/claims/flag.mjs), in
// place of the link to /claim: sign in with GitHub, prove the site is yours
// with code you deploy (POST /api/owner/verify: a file at the site's root or
// a meta tag, or at once for your own GitHub Pages site), then the owner's
// tools: re-check the site (/api/recheck), hide its report and remove it
// (/api/owner/actions). The page itself is cached for everyone, so all of
// this loads in the browser, and looking never opens a claim: GET
// /api/owner/verify only reads it, "Claim it" starts one.
//
// What it shows, in order of the claim's life:
//   signed out      what claiming offers and "Claim with GitHub"
//   email account   the same, with a note that claims need GitHub
//   not claimed     "Claim it"
//   someone else's  another account has proven it (never which); a co-owner
//                   can still prove it with their own code
//   pending         the two ways to prove it, each with Verify
//   failed          the same, with what the check found (or a review that
//                   found no proof)
//   review          proven, but a person checks it first (a GitHub account
//                   younger than MIN_GITHUB_ACCOUNT_AGE_DAYS, or more than
//                   MAX_VERIFIED sites; the rule /api/owner/claims keeps too;
//                   the numbers come with the answer, as `rules`)
//   verified        Check again, Hide the report, Remove; then the removal's
//                   own states (confirm, held with Cancel, removed)

export type ClaimView = {
  url: string;
  status: "pending" | "verified" | "review" | "rejected";
  verified: boolean;
  method: string | null;
  review: "new_account" | "limit" | "manual" | null;
  file: { path: string; url: string; content: string };
  meta: { tag: string };
  state: { hideGrade: boolean; removedAt: string | null; removeAfter: string | null };
};

type Phase = "loading" | "ready" | "confirm-remove";

const REASONS: Record<string, string> = {
  not_found: "We didn't find it yet. Check it's deployed at exactly that address, then verify again.",
  off_site: "The site redirected to another site, so we couldn't check it.",
  too_many_redirects: "The site redirected too many times.",
  unreachable: "We couldn't reach the site just now. Try again in a moment.",
  timeout: "The site took longer than 5 seconds to answer.",
};
const ERRORS: Record<string, string> = {
  rate_limited: "That's 5 checks this hour. Try again in a little while.",
  account_too_new: "Owner tools need an older GitHub account.",
  not_owner: "This account hasn't proven it owns this site.",
  hide_needs_meta: "Hiding the report needs the code on your site first.",
  remove_needs_meta: "Removing the site needs the code on your site first.",
  cancel_needs_meta: "Cancelling a removal needs the code on your site first.",
  network: "We couldn't reach PortfolioRank. Check your connection and try again.",
};
const errorText = (b: Record<string, unknown>) =>
  b.error === "account_too_new" && Number(b.minAccountAgeDays) > 0
    ? `Owner tools need a GitHub account at least ${Number(b.minAccountAgeDays)} days old.`
    : (ERRORS[String(b.error)] ?? "That didn't work. Try again in a moment.");

/** The review rule's numbers, as /api/owner/verify sends them (MIN_GITHUB_ACCOUNT_AGE_DAYS, MAX_VERIFIED). */
export type ClaimRules = { minAccountAgeDays: number; maxVerified: number };

const rulesOf = (b: Record<string, unknown>): ClaimRules | null => {
  const r = b.rules as Partial<ClaimRules> | undefined;
  return r && Number.isFinite(r.minAccountAgeDays) && Number.isFinite(r.maxVerified) ? { minAccountAgeDays: Number(r.minAccountAgeDays), maxVerified: Number(r.maxVerified) } : null;
};

/** Why a proven claim waits for a person, in the rule's own numbers. */
export function reviewText(review: ClaimView["review"], rules: ClaimRules | null, domain: string): string {
  if (review === "new_account") {
    const age = rules && rules.minAccountAgeDays > 0 ? `less than ${rules.minAccountAgeDays} days old` : "new";
    return `We found your proof. Your GitHub account is ${age}, so a person checks the claim before ${domain} is yours to manage.`;
  }
  if (review === "limit") {
    const count = rules ? `${rules.maxVerified} site${rules.maxVerified === 1 ? "" : "s"}` : "as many sites as we confirm by ourselves";
    return `We found your proof. Your account already manages ${count}, so a person checks this claim before ${domain} is yours to manage.`;
  }
  return "A person checks this claim by hand. Once it's accepted, the owner's tools appear here.";
}

async function call(method: "GET" | "POST", path: string, body?: unknown): Promise<{ ok: boolean; status: number; body: Record<string, unknown> }> {
  try {
    const res = await fetch(path, {
      method,
      cache: "no-store",
      ...(body ? { headers: { "content-type": "application/json", ...eventHeaders() }, body: JSON.stringify(body) } : {}),
    });
    return { ok: res.ok, status: res.status, body: await res.json().catch(() => ({})) };
  } catch {
    return { ok: false, status: 0, body: { error: "network" } };
  }
}

const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";

const GitHubMark = () => (
  <svg viewBox="0 0 16 16" aria-hidden fill="currentColor">
    <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
  </svg>
);

export function ClaimPanel({ url, domain, can, steps, recheck }: { url: string; domain: string; can: string; steps: string; recheck: boolean }) {
  const session = useClientSession();
  const [phase, setPhase] = useState<Phase>("loading");
  const [claim, setClaim] = useState<ClaimView | null>(null);
  const [others, setOthers] = useState(false);
  const [busy, setBusy] = useState<"" | "start" | "file" | "meta" | "act" | "recheck">("");
  const [failed, setFailed] = useState("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [confirmText, setConfirmText] = useState("");
  const [rules, setRules] = useState<ClaimRules | null>(null);

  const github = session !== "loading" && session !== null && session.provider === "github";
  const emailAccount = session !== "loading" && session !== null && session.provider === "email";

  // Signed in with GitHub: this account's claim, if any (reading never opens one).
  useEffect(() => {
    if (!github) return;
    let live = true;
    call("GET", `/api/owner/verify?url=${encodeURIComponent(url)}`).then((res) => {
      if (!live) return;
      if (res.ok) {
        setClaim((res.body.claim as ClaimView | null) ?? null);
        setOthers(Boolean(res.body.others));
        setRules(rulesOf(res.body));
      } else setError(errorText(res.body));
      setPhase("ready");
    });
    return () => {
      live = false;
    };
  }, [github, url]);

  const verify = useCallback(
    async (method: "start" | "file" | "meta") => {
      setBusy(method);
      setError("");
      setFailed("");
      const res = await call("POST", "/api/owner/verify", { url, method });
      setBusy("");
      if (!res.ok) return setError(errorText(res.body));
      setClaim(res.body.claim as ClaimView);
      setOthers(Boolean(res.body.others));
      setRules(rulesOf(res.body));
      if (res.body.reason) setFailed(REASONS[String(res.body.reason)] ?? REASONS.not_found);
    },
    [url]
  );

  const act = async (action: "hide_grade" | "show_grade" | "remove" | "cancel_remove") => {
    setBusy("act");
    setError("");
    setNote("");
    const res = await call("POST", "/api/owner/actions", { url, action, ...(action === "remove" ? { confirm: true } : {}) });
    setBusy("");
    if (!res.ok) return setError(errorText(res.body));
    const state = res.body.state as ClaimView["state"];
    setClaim((prev) => (prev ? { ...prev, state } : prev));
    setPhase("ready");
    if (action === "hide_grade") setNote("Hidden. Others now see that the owner chose to hide the report.");
    if (action === "show_grade") setNote("Shown again. Everyone sees the report.");
  };

  const runRecheck = async () => {
    setBusy("recheck");
    setError("");
    setNote("");
    const res = await call("POST", "/api/recheck", { url });
    if (res.ok) {
      rememberRecheckNotice(url, typeof res.body.message === "string" ? res.body.message : undefined);
      window.location.reload();
      return;
    }
    setBusy("");
    setError(typeof res.body.message === "string" ? res.body.message : "Couldn't check again. Try again later.");
  };

  const signInHere = () => signIn("github", { callbackUrl: `${window.location.href.split("#")[0]}#pn-claim` });

  // ------------------------------------------------------------ what to draw
  let body: React.ReactNode;
  const status = claim?.status;

  if (session === "loading" || (github && phase === "loading")) {
    body = (
      <Intro title="Is this your portfolio?" can={can} steps={steps}>
        <span className={c.loading} role="status">
          <LoaderCircle className={c.spin} aria-hidden /> Checking for a claim
        </span>
      </Intro>
    );
  } else if (!github) {
    body = (
      <Intro title="Is this your portfolio?" can={can} steps={steps}>
        {emailAccount && (
          <p className={c.callout} role="note">
            {EMAIL_CLAIM_NOTE}
          </p>
        )}
        <button type="button" className={`${s.ctaClaim} ${c.cta}`} onClick={signInHere}>
          <GitHubMark />
          {emailAccount ? "Continue with GitHub" : "Claim with GitHub"}
        </button>
      </Intro>
    );
  } else if (!claim && others) {
    body = (
      <>
        <Head icon={<UserCheck aria-hidden />} tone="mute" title="Already claimed" />
        <p className={r.shareP}>
          Someone has already proven {domain} is theirs. Is it yours too, say a site you share? Prove it with your own code and you get the same owner tools.
        </p>
        <button type="button" className={`${s.ctaShare} ${c.cta}`} disabled={busy !== ""} onClick={() => verify("start")}>
          {busy === "start" ? <LoaderCircle className={c.spin} aria-hidden /> : <ShieldCheck aria-hidden />} It&apos;s mine too
        </button>
      </>
    );
  } else if (!claim) {
    body = (
      <Intro title="Is this your portfolio?" can={can} steps={steps}>
        <button type="button" className={`${s.ctaClaim} ${c.cta}`} disabled={busy !== ""} onClick={() => verify("start")}>
          {busy === "start" ? <LoaderCircle className={c.spin} aria-hidden /> : <ShieldCheck aria-hidden />} Claim it
        </button>
      </Intro>
    );
  } else if (status === "review") {
    body = (
      <>
        <Head icon={<Clock aria-hidden />} tone="warn" title="Waiting for a review" />
        <p className={r.shareP}>{reviewText(claim.review, rules, domain)}</p>
        <p className={c.small}>There&apos;s nothing more to do. Come back to this page to see the answer.</p>
      </>
    );
  } else if (status === "verified" && claim.state.removedAt) {
    body = (
      <>
        <Head icon={<Trash2 aria-hidden />} tone="down" title={`${domain} is removed`} />
        <p className={r.shareP}>It&apos;s gone from PortfolioRank and joins our exclusion list this week.</p>
      </>
    );
  } else if (status === "verified" && claim.state.removeAfter) {
    body = (
      <>
        <Head icon={<Clock aria-hidden />} tone="down" title={`${domain} will be removed`} />
        <p className={r.shareP}>
          It leaves PortfolioRank on {when(claim.state.removeAfter)}, then joins our exclusion list. Changed your mind? Keep it listed before then.
        </p>
        <button type="button" className={`${s.ctaShare} ${c.cta}`} disabled={busy !== ""} onClick={() => act("cancel_remove")}>
          {busy === "act" && <LoaderCircle className={c.spin} aria-hidden />} Keep {domain} listed
        </button>
      </>
    );
  } else if (status === "verified" && phase === "confirm-remove") {
    const ok = confirmText.trim().toLowerCase() === domain.toLowerCase();
    body = (
      <>
        <Head icon={<TriangleAlert aria-hidden />} tone="down" title={`Remove ${domain} from PortfolioRank?`} />
        <ul className={c.facts}>
          <li>It&apos;s removed 24 hours from now. Until then you can cancel it here.</li>
          <li>It then leaves the rankings, face-offs and browse, and this page.</li>
          <li>It joins our exclusion list, so it won&apos;t come back from the community list.</li>
        </ul>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (ok) void act("remove");
          }}
        >
          <label htmlFor="pn-claim-confirm" className={c.label}>
            Type <b>{domain}</b> to confirm
          </label>
          <input id="pn-claim-confirm" className={c.input} value={confirmText} onChange={(e) => setConfirmText(e.target.value)} autoComplete="off" spellCheck={false} />
          <div className={c.row}>
            <button type="submit" className={c.danger} disabled={!ok || busy !== ""}>
              <Trash2 aria-hidden /> Remove my portfolio
            </button>
            <button type="button" className={s.ctaShare} onClick={() => setPhase("ready")}>
              Keep it
            </button>
          </div>
        </form>
      </>
    );
  } else if (status === "verified") {
    body = (
      <>
        <Head icon={<BadgeCheck aria-hidden />} tone="up" title="You own this portfolio" />
        <p className={r.shareP}>{proofLine(claim.method)}</p>
        <ul className={c.tools}>
          {recheck && (
            <li>
              <RefreshCw aria-hidden className={c.toolIc} />
              <span>
                <b>Check again</b>
                <small>Runs every check on {domain} now, at most once an hour.</small>
              </span>
              <button type="button" className={s.ctaShare} disabled={busy !== ""} onClick={runRecheck}>
                {busy === "recheck" ? (
                  <>
                    <LoaderCircle className={c.spin} aria-hidden /> Checking
                  </>
                ) : (
                  "Check again"
                )}
              </button>
            </li>
          )}
          <li>
            {claim.state.hideGrade ? <EyeOff aria-hidden className={c.toolIc} /> : <Eye aria-hidden className={c.toolIc} />}
            <span>
              <b id="pn-claim-hide">Hide the report</b>
              <small>
                {claim.state.hideGrade
                  ? "Hidden: this page says you chose to hide it, with no score or tier. The site stays listed."
                  : "The site stays listed and in face-offs; this page stops showing the report, score and tier."}
              </small>
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={claim.state.hideGrade}
              aria-labelledby="pn-claim-hide"
              className={c.switch}
              disabled={busy !== ""}
              onClick={() => act(claim.state.hideGrade ? "show_grade" : "hide_grade")}
            >
              <span />
            </button>
          </li>
          <li className={c.toolDown}>
            <Trash2 aria-hidden className={c.toolIc} />
            <span>
              <b>Remove from PortfolioRank</b>
              <small>Takes it off the rankings for good, a day after you ask.</small>
            </span>
            <button
              type="button"
              className={c.dangerOutline}
              disabled={busy !== ""}
              onClick={() => {
                setConfirmText("");
                setError("");
                setNote("");
                setPhase("confirm-remove");
              }}
            >
              Remove
            </button>
          </li>
        </ul>
      </>
    );
  } else {
    // pending or rejected: the two ways to prove it.
    const bad = failed || (status === "rejected" ? "A review found no proof that this site is yours. Prove it with the code below." : "");
    body = (
      <>
        <Head
          icon={bad ? <TriangleAlert aria-hidden /> : <Code2 aria-hidden />}
          tone={bad ? "down" : "accent"}
          title={bad ? (status === "rejected" && !failed ? "This claim wasn't accepted" : "Not found yet") : `Prove ${domain} is yours`}
        />
        {bad ? (
          <p className={c.failed} role="alert">
            {bad}
          </p>
        ) : (
          <p className={r.shareP}>Put one of these on your site and deploy it, then press Verify. Only someone who can deploy to {domain} can do that.</p>
        )}
        {others && <p className={c.small}>Someone else has proven it too; each owner proves it with their own code.</p>}
        <div className={c.ways}>
          <div className={c.way}>
            <p className={c.wayH}>
              <FileText aria-hidden /> A file at your site&apos;s root
            </p>
            <p className={c.small}>
              Create <code>{claim.file.path}</code> containing only this code. It should open at <span className={c.addr}>{claim.file.url}</span>
            </p>
            <pre className={c.code}>{claim.file.content}</pre>
            <div className={c.row}>
              <CopyButton text={claim.file.content} label="Copy code" />
              <button type="button" className={`${s.ctaClaim} ${c.verify}`} disabled={busy !== ""} onClick={() => verify("file")}>
                {busy === "file" ? <LoaderCircle className={c.spin} aria-hidden /> : <BadgeCheck aria-hidden />} Verify the file
              </button>
            </div>
          </div>
          <div className={c.way}>
            <p className={c.wayH}>
              <Code2 aria-hidden /> Or a meta tag on your home page
            </p>
            <p className={c.small}>Add this line inside the &lt;head&gt; of {domain}&apos;s home page.</p>
            <pre className={c.code}>{claim.meta.tag}</pre>
            <div className={c.row}>
              <CopyButton text={claim.meta.tag} label="Copy tag" />
              <button type="button" className={`${s.ctaClaim} ${c.verify}`} disabled={busy !== ""} onClick={() => verify("meta")}>
                {busy === "meta" ? <LoaderCircle className={c.spin} aria-hidden /> : <BadgeCheck aria-hidden />} Verify the tag
              </button>
            </div>
          </div>
        </div>
        <p className={c.small}>The code is yours and this site&apos;s alone. You can verify 5 times an hour.</p>
      </>
    );
  }

  return (
    <div className={c.panel} id="pn-claim" data-claim={stateName(session, phase, claim, others)} aria-busy={busy !== "" || phase === "loading"}>
      <div className={c.body}>
        {body}
        {note && (
          <p role="status" className={c.ok}>
            {note}
          </p>
        )}
        {error && (
          <p role="alert" className={c.failed}>
            {error}
          </p>
        )}
      </div>
    </div>
  );
}

/** The state the panel shows, as one word on data-claim (the tests and the preview read it). */
function stateName(session: ReturnType<typeof useClientSession>, phase: Phase, claim: ClaimView | null, others: boolean): string {
  if (session === "loading") return "loading";
  if (session === null) return "signed-out";
  if (session.provider === "email") return "email";
  if (phase === "loading") return "loading";
  if (!claim) return others ? "someone-else" : "not-claimed";
  if (claim.status === "verified") return claim.state.removedAt ? "removed" : claim.state.removeAfter ? "removal-held" : phase === "confirm-remove" ? "confirm-remove" : "verified";
  return claim.status;
}

/** How the claim was proven, in the owner's words. */
function proofLine(method: string | null): string {
  if (method === "github_pages") return "GitHub says this site belongs to your account, so there was nothing to add.";
  if (method === "file") return "Verified with the file. You can take it down now.";
  if (method === "meta") return "Verified with the meta tag. You can take it down now.";
  return "Verified by a review.";
}

function Intro({ title, can, steps, children }: { title: string; can: string; steps: string; children: React.ReactNode }) {
  return (
    <div className={c.intro}>
      <div>
        <h2 className={r.shareH}>{title}</h2>
        <p className={r.shareP}>{can}</p>
        <p className={r.claimSteps}>{steps}</p>
      </div>
      <div className={c.introAct}>{children}</div>
    </div>
  );
}

function Head({ icon, tone, title }: { icon: React.ReactNode; tone: "up" | "down" | "warn" | "mute" | "accent"; title: string }) {
  return (
    <h2 className={`${r.shareH} ${c.head}`}>
      <span className={`${c.badge} ${c[tone]}`}>{icon}</span>
      {title}
    </h2>
  );
}
