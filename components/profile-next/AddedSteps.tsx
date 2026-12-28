import { Check, EyeOff } from "lucide-react";
import { ROUTES } from "@/lib/nav";
import type { AddedState } from "@/lib/profile-next/added.mjs";
import a from "./added.module.css";

// Under the hero of a site that is not listed (lib/profile-next/added.mjs):
// how far one added through "Add your portfolio" (/add) is, in three steps; of
// one nobody added, what is true of it instead, with the way to add it; and
// who can see the page. Server-rendered and cached (worker/edge-cache.ts), so
// it moves on by itself: within about an hour of an add (lib/reviews/added.mjs
// purgeAddedProfiles), and each night.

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

/** What is said of a site nobody added in place of the steps, or null for an added one. */
function notAdded(s: AddedState): { title: string; text: string } | null {
  const checked = s.checkedOn ? ` Its last checks ran on ${s.checkedOn}.` : "";
  switch (s.stage) {
    case "not_added":
      return { title: "Not added yet", text: `This site has not been added to PortfolioRank${s.measured || s.checkedOn ? "" : " or measured"}.${checked}` };
    case "joining":
      return {
        title: "Joining the face-offs",
        text: `It joins with the next daily list update${s.measured ? "" : ", and a browser then measures it"}. It starts where its code score puts it, and people's votes move it from there.${checked}`,
      };
    case "left_off":
      return { title: "Not in the face-offs", text: `It was not added to the lists, so it stays unlisted. ${s.checkedOn ? "Its checks and this page stay" : "This page stays"} here.` };
    case "taken_off":
      return { title: "Not in the face-offs", text: `It was taken off PortfolioRank's lists.${checked}` };
    default:
      return null;
  }
}

/** `url`: the address the "Add it" link takes to /add, or null when /add would refuse it. */
export function AddedSteps({ added, url }: { added: AddedState; url: string | null }) {
  const none = notAdded(added);
  return (
    <section className={a.box} aria-labelledby="added-h" data-added-stage={added.stage} data-added-review={added.review ?? undefined}>
      <h2 id="added-h" className={a.h}>
        {none ? none.title : `Added${added.addedOn ? ` on ${added.addedOn}` : ""}`}
      </h2>
      {none ? (
        <p className={a.x}>
          {none.text}
          {added.stage === "not_added" && url && ROUTES.add && (
            <>
              {" "}
              <a href={`${ROUTES.add}?url=${encodeURIComponent(url)}`}>Add it</a>, and its checks run while you wait. Added it just now? This page can take about an hour to say so.
            </>
          )}
        </p>
      ) : (
        <ol className={a.steps}>
          {stepsOf(added).map((st) => (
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
      )}
      <p className={a.note}>
        <EyeOff aria-hidden />
        <span>
          {added.review === "declined" || (none && added.stage !== "joining")
            ? "Unlisted: it is not on PortfolioRank's lists or in search engines, but anyone with the link can open it."
            : "Unlisted until it joins the face-offs: it is not on PortfolioRank's lists or in search engines, but anyone with the link can open it."}
        </span>
      </p>
    </section>
  );
}
