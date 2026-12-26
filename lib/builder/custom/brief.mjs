// What the page maker knows about a person: their interview answers and their
// approved facts. The facts come from the builder's own public projection
// (../schema.mjs), so a hidden field can never reach the model or the page.
//
// Contact details never reach the model. It writes a token such as
// {{email}}, and code puts the real value in afterwards (page.mjs).
import { publicProjection, validateContent } from "../schema.mjs";
import { FIELDS, STYLES, WILD, wildFor } from "./kinds.mjs";

/** The interview, in order. `how` is "words" or "tap"; only the needed ones must be answered. */
export const QUESTIONS = [
  { id: "field", ask: "What kind of work do you do?", how: "tap", needed: true },
  { id: "knownFor", ask: "What do you do, and what do you want to be known for?", how: "words", needed: true },
  { id: "proudest", ask: "Which work are you proudest of, and why?", how: "words", needed: true },
  { id: "outsideWork", ask: "What are you into outside work?", how: "words", needed: true },
  { id: "audience", ask: "Who should see this, and what should they do next?", how: "words", needed: false },
  { id: "style", ask: "What kind of page do you want?", how: "tap", needed: false },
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
    } else if (q.id === "field") {
      value.field = Object.hasOwn(FIELDS, a) ? a : "";
    } else if (q.id === "style") {
      // Empty means "show me one of each".
      value.style = Object.hasOwn(STYLES, a) ? a : "";
    } else {
      value[q.id] = typeof a === "string" ? a.replace(/\s+/g, " ").trim().slice(0, MAX_ANSWER) : "";
    }
    if (q.needed && !value[q.id]) errors.push(`"${q.ask}" needs an answer`);
  }
  if (value.field) value.wild = wildFor(value.field, value.wild);
  return { value, errors };
}

const httpUrl = (u) => typeof u === "string" && /^https?:\/\//.test(u);

/** Everything a page may say and link to, from a person's file ({ content, answers }). */
export function briefFor(person) {
  const { value: answers, errors } = checkAnswers(person.answers);
  const { value: content, errors: dropped } = validateContent(person.content);
  // The builder drops a picture it cannot use. A page without it would be a surprise.
  for (const e of dropped) if (e.path.endsWith(".screenshot")) errors.push(`a project picture ${e.message}`);
  const c = publicProjection(content);
  if (!c.profile.name) errors.push("the person needs a name");
  const seen = {};
  const contacts = c.contact.map((x) => {
    const n = (seen[x.kind] = (seen[x.kind] ?? 0) + 1);
    const value = x.value;
    return { token: `{{${x.kind}${n > 1 ? n : ""}}}`, kind: x.kind, value, href: x.kind === "email" ? `mailto:${value}` : httpUrl(value) ? value : "" };
  });
  const links = [...c.projects.flatMap((p) => [p.url, p.repoUrl]), ...contacts.map((x) => x.href)].filter(Boolean);
  // The model sees each picture beside its token; code puts the file in afterwards.
  const pictures = c.projects.filter((p) => p.screenshot).map((p, i) => ({ token: `{{picture_${i + 1}}}`, id: p.id, title: p.title, data: p.screenshot }));
  const facts = {
    profile: c.profile,
    projects: c.projects.map((p) => ({ ...p, screenshot: undefined, picture: pictures.find((x) => x.id === p.id)?.token })),
    experience: c.experience,
    education: c.education,
    skills: c.skills,
    contact: contacts.map((x) => ({ kind: x.kind, write: x.token, ...(x.href ? { href: x.kind === "email" ? `mailto:${x.token}` : x.token } : {}) })),
  };
  return {
    name: c.profile.name,
    titles: c.projects.map((p) => p.title),
    answers,
    facts,
    contacts,
    pictures,
    links: [...new Set(links)],
    content,
    // The person's own words count as approved: both halves of what they told us.
    approvedText: JSON.stringify([facts, answers, contacts.map((x) => x.value)]),
    errors,
  };
}
