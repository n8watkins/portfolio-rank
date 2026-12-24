// What the page maker knows about a person: their interview answers and their
// approved facts. The facts come from the builder's own public projection
// (../schema.mjs), so a hidden field can never reach the model or the page.
//
// Contact details never reach the model. It writes a token such as
// {{email}}, and code puts the real value in afterwards (page.mjs). A page the
// model still works on holds stand-ins (withStandIns), because it is shown
// pictures of that page.
import { publicProjection, validateContent } from "../schema.mjs";

/** The interview, in order. `how` is "words" or "tap"; only the needed ones must be answered. */
export const QUESTIONS = [
  { id: "feel", ask: "What should your page feel like: an app or site people know, your own idea, a clean page in your style, or a surprise?", how: "tap", needed: false },
  { id: "feelWords", ask: "Which app, what idea or what style? Say it in your own words.", how: "words", needed: false },
  { id: "knownFor", ask: "What do you do, and what do you want to be known for?", how: "words", needed: true },
  { id: "proudest", ask: "Which work are you proudest of, and why?", how: "words", needed: true },
  { id: "tryIt", ask: "If a visitor could try or understand one thing you made in a minute, which one, and what should click?", how: "words", needed: false },
  { id: "outsideWork", ask: "What are you into outside work?", how: "words", needed: true },
  { id: "audience", ask: "Who should see this, and what should they do next?", how: "words", needed: false },
  { id: "taste", ask: "Which of these two do you like more?", how: "tap", needed: false },
  { id: "wild", ask: "How wild should it be?", how: "tap", needed: false },
  { id: "loves", ask: "What look do you love? A site, a game, a film or a place.", how: "words", needed: false },
  { id: "never", ask: "What do you never want to see on your page?", how: "words", needed: false },
];

/** The picture pairs of the taste question. */
export const TASTE_PAIRS = [
  ["loud", "quiet"],
  ["playful", "serious"],
  ["dark", "bright"],
  ["still", "moving"],
  ["handmade", "precise"],
  ["dense", "roomy"],
];
export const WILD = ["safe", "bold", "crazy"];
/** The first is what a person gets who does not say. */
export const FEELS = ["clean", "app", "own", "surprise"];
const MAX_ANSWER = 800;

/** The answers, cleaned, and what is wrong with them. */
export function checkAnswers(raw) {
  const errors = [];
  const value = {};
  for (const q of QUESTIONS) {
    const a = raw?.[q.id];
    if (q.id === "taste") {
      const picked = Array.isArray(a) ? a : [];
      value.taste = TASTE_PAIRS.map((pair) => pair.find((side) => picked.includes(side))).filter(Boolean);
    } else if (q.id === "wild") {
      value.wild = WILD.includes(a) ? a : "bold";
    } else if (q.id === "feel") {
      value.feel = FEELS.includes(a) ? a : FEELS[0];
    } else {
      value[q.id] = typeof a === "string" ? a.replace(/\s+/g, " ").trim().slice(0, MAX_ANSWER) : "";
    }
    if (q.needed && !value[q.id]) errors.push(`"${q.ask}" needs an answer`);
  }
  if ((value.feel === "app" || value.feel === "own") && !value.feelWords) errors.push("say which app or what idea the page should feel like");
  return { value, errors };
}

const httpUrl = (u) => typeof u === "string" && /^https?:\/\//.test(u);
const hrefOf = (kind, value) => (kind === "email" ? `mailto:${value}` : httpUrl(value) ? value : "");
// The person's own words count as approved: both halves of what they told us.
const approved = (facts, answers, contacts) => JSON.stringify([facts, answers, contacts.map((x) => x.value)]);

/** Everything a page may say and link to, from a person's file ({ content, answers }). */
export function briefFor(person) {
  const { value: said, errors } = checkAnswers(person.answers);
  const { value: content } = validateContent(person.content);
  const c = publicProjection(content);
  if (!c.profile.name) errors.push("the person needs a name");
  const seen = {};
  const contacts = c.contact.map((x) => {
    const n = (seen[x.kind] = (seen[x.kind] ?? 0) + 1);
    return { token: `{{${x.kind}${n > 1 ? n : ""}}}`, kind: x.kind, value: x.value, href: hrefOf(x.kind, x.value) };
  });
  // An email or phone number typed into an answer or a summary is a contact detail too.
  const hide = (x) => {
    const inside = (value) => JSON.stringify(value).slice(1, -1);
    return JSON.parse(contacts.filter((k) => k.kind === "email" || k.kind === "phone").reduce((out, k) => out.split(inside(k.value)).join(k.token), JSON.stringify(x)));
  };
  const answers = hide(said);
  const links = [...c.projects.flatMap((p) => [p.url, p.repoUrl]), ...contacts.map((x) => x.href)].filter(Boolean);
  const facts = hide({
    profile: c.profile,
    projects: c.projects.map((p) => ({ ...p, screenshot: undefined })),
    experience: c.experience,
    education: c.education,
    skills: c.skills,
    contact: contacts.map((x) => ({ kind: x.kind, write: x.token, ...(x.href ? { href: x.kind === "email" ? `mailto:${x.token}` : x.token } : {}) })),
  });
  return {
    name: c.profile.name,
    titles: c.projects.map((p) => p.title),
    answers,
    facts,
    contacts,
    links: [...new Set(links)],
    content,
    approvedText: approved(facts, answers, contacts),
    // Naming an app they like is not working with it: its name may not go on the page.
    factText: JSON.stringify(facts),
    errors,
  };
}

/** The same brief with a made-up contact of the same length for each real one, so the page wraps as it will. */
export function withStandIns(brief) {
  const contacts = brief.contacts.map((c) => {
    const value = c.value.replace(/^https?:\/\/|\p{L}|\d/gu, (m) => (m.length > 1 ? m : /\d/.test(m) ? "0" : "n"));
    return { ...c, value, href: hrefOf(c.kind, value) };
  });
  return { ...brief, contacts, links: [...brief.links, ...contacts.map((c) => c.href).filter(Boolean)], approvedText: approved(brief.facts, brief.answers, contacts) };
}
