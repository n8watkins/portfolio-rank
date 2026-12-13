import { Check, EyeOff, Loader2 } from "lucide-react";
import type { AddedState } from "@/lib/profile-next/added.mjs";
import a from "./added.module.css";

// Under the hero of a site added through "Add your portfolio" (/add) and not
// listed: how far it is, in three steps (lib/profile-next/added.mjs), and who
// can see the page. Server-rendered; the page is re-rendered within 5 minutes
// of a change (app/p/[slug] revalidate), so it moves on by itself on a reload.

type Step = { title: string; text: string; state: "done" | "now" | "next" };

function stepsOf(s: AddedState): Step[] {
  const measured = s.stage === "measured";
  return [
    {
      title: "Checked",
      text: s.checkedOn
        ? `Speed on a phone and a laptop, the link preview and the basics, on ${s.checkedOn}.`
        : "Speed on a phone and a laptop, the link preview and the basics.",
      state: "done",
    },
    {
      title: measured ? "Measured" : s.stage === "measuring" ? "Being measured" : "Waiting to be measured",
      text: measured
        ? "Pictures on a laptop and a phone, its first five seconds, its design and its code score."
        : "A browser visits the site on a laptop and a phone for its pictures, first five seconds, design and code score. Usually within a day.",
      state: measured ? "done" : "now",
    },
    {
      title: "In the face-offs",
      text: "It starts where its code score puts it, and people's votes move it from there.",
      state: "next",
    },
  ];
}

export function AddedSteps({ added }: { added: AddedState }) {
  const steps = stepsOf(added);
  return (
    <section className={a.box} aria-labelledby="added-h" data-added-stage={added.stage}>
      <h2 id="added-h" className={a.h}>
        Added{added.addedOn ? ` on ${added.addedOn}` : ""}
      </h2>
      <ol className={a.steps}>
        {steps.map((st) => (
          <li key={st.title} className={`${a.step} ${a[st.state]}`} aria-current={st.state === "now" ? "step" : undefined}>
            <span className={a.dot} aria-hidden>
              {st.state === "done" ? <Check /> : st.state === "now" && added.stage === "measuring" ? <Loader2 className={a.spin} /> : null}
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
          Unlisted until it joins the face-offs: it is not on PortfolioRank&apos;s lists or in search engines, but anyone with the link can open it.
        </span>
      </p>
    </section>
  );
}
