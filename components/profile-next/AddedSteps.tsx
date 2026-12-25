import { Check, EyeOff } from "lucide-react";
import type { AddedState } from "@/lib/profile-next/added.mjs";
import a from "./added.module.css";

// Under the hero of a site added through "Add your portfolio" (/add) and not
// listed: how far it is, in three steps (lib/profile-next/added.mjs), and who
// can see the page. Server-rendered; the page is re-rendered within 5 minutes
// of a change (app/p/[slug] revalidate), so it moves on by itself on a reload.

type Step = { title: string; text: string; state: "done" | "now" | "next" };

function measureStep(s: AddedState): Step {
  if (s.stage === "measured")
    return { title: "Measured", text: "Pictures on a laptop and a phone, its first five seconds, its design and its code score.", state: "done" };
  if (s.stage === "retrying")
    return {
      title: "Not measured yet",
      text: `The browser could not take its pictures last time. It tries again${s.retryOn ? ` on ${s.retryOn}` : " soon"}.`,
      state: "now",
    };
  return {
    title: "Waiting to be measured",
    text: "Tonight a browser visits it on a laptop and a phone for its pictures, first five seconds, design and code score.",
    state: "now",
  };
}

function faceOffStep(s: AddedState): Step {
  if (s.review === "approved")
    return { title: "Joining the face-offs", text: "Approved: it joins with the next daily list update, where its code score puts it, and people's votes move it from there.", state: "now" };
  if (s.review === "declined")
    return { title: "Not in the face-offs", text: "It was not added to the lists, so it stays unlisted. Its checks and this page stay here.", state: "next" };
  return {
    title: s.review === "waiting" ? "Waiting for a person to look" : "In the face-offs",
    text: "It gets a rank only after a person has looked at it: it starts where its code score puts it, and people's votes move it from there.",
    state: s.review === "waiting" ? "now" : "next",
  };
}

function stepsOf(s: AddedState): Step[] {
  return [
    {
      title: "Checked",
      text: s.checkedOn
        ? `Speed on a phone and a laptop, the link preview and the basics, on ${s.checkedOn}.`
        : "Speed on a phone and a laptop, the link preview and the basics.",
      state: "done",
    },
    measureStep(s),
    faceOffStep(s),
  ];
}

export function AddedSteps({ added }: { added: AddedState }) {
  const steps = stepsOf(added);
  return (
    <section className={a.box} aria-labelledby="added-h" data-added-stage={added.stage} data-added-review={added.review ?? undefined}>
      <h2 id="added-h" className={a.h}>
        Added{added.addedOn ? ` on ${added.addedOn}` : ""}
      </h2>
      <ol className={a.steps}>
        {steps.map((st) => (
          <li key={st.title} className={`${a.step} ${a[st.state]}`} aria-current={st.state === "now" ? "step" : undefined}>
            <span className={a.dot} aria-hidden>
              {st.state === "done" ? <Check /> : null}
            </span>
            <div>
              <p className={a.t}>
                {st.title}
                <span className={a.vh}>{st.state === "done" ? ", done" : st.state === "now" ? ", in progress" : ", next"}</span>
              </p>
              <p className={a.x}>{st.text}</p>
            </div>
          </li>
        ))}
      </ol>
      <p className={a.note}>
        <EyeOff aria-hidden />
        <span>
          {added.review === "declined"
            ? "Unlisted: it is not on PortfolioRank's lists or in search engines, but anyone with the link can open it."
            : "Unlisted until it joins the face-offs: it is not on PortfolioRank's lists or in search engines, but anyone with the link can open it."}
        </span>
      </p>
    </section>
  );
}
