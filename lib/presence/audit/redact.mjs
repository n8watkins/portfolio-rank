// @ts-check
// Takes contact details out of a text: every email address becomes
// "[email address]" and every phone number "[phone number]". The model never
// gets the originals (the privacy page promises it).
//
// It runs in two places, and running it twice changes nothing:
//
//   ai.mjs contentBlocks   on every text of every request, so no stage can
//                          send an address by forgetting about it
//   each stage             on what it read, before the text is cut to length
//                          (a cut through the middle of an address would leave
//                          half of it) and before it becomes the corpus quotes
//                          are looked up in, which must be what the model saw
//
// Code's own checks ("an email address is found in the resume") read the
// original text.
//
// It leaves alone what only looks like contact details: dates and year
// ranges, versions, amounts, web addresses, `git@github.com:owner/repo`,
// GitHub's noreply addresses, package@version, logo@2x.png, and "Engineer @
// acme.com". What it cannot tell apart from an ordinary number, and so leaves,
// is a number with no +, no leading 0, no label and no telephone grouping.
//
// pipeline/redact.mjs does the same for the ranking's prompts. It is not used
// here because a resume is full of what it takes for a phone number
// ("01/2019 - 03/2021") and a README of what it takes for an address
// (git@github.com), and changing it would change the ranking's inputs.

export const EMAIL_PLACEHOLDER = "[email address]";
export const PHONE_PLACEHOLDER = "[phone number]";

/** For the model's brief: what the placeholders are, so they are not taken for the person's mistake. */
export const PLACEHOLDER_BRIEF = `Placeholders. We took contact details out of the texts before you got them: "${EMAIL_PLACEHOLDER}" stands where the person wrote an email address and "${PHONE_PLACEHOLDER}" where they wrote a phone number. The real text has the real ones. Never report a placeholder as a fault, a leftover or a missing detail. When text you write for them needs one, put the placeholder there. If a picture shows an address or a number, do not repeat it.`;

// ---------------------------------------------------------------- email

const LOCAL = "[\\p{L}\\p{N}._%+'-]{0,63}[\\p{L}\\p{N}_+-]";
const LABEL = "[\\p{L}\\p{N}](?:[\\p{L}\\p{N}-]{0,62})";
const TLD = "(?:xn--[a-z0-9-]{2,59}|\\p{L}{2,24})(?![\\p{L}\\p{N}])";
/** Spaces inside one line. */
const S = "[^\\S\\n]";
const DOT = `(?:\\.|${S}{0,3}[\\[({<]${S}?(?:dot|\\.)${S}?[\\])}>]${S}{0,3})`;
const SPOKEN_DOT = `(?:${S}{1,3}dot${S}{1,3})`;
/** "@" however it is written: plain, percent-encoded, as an HTML entity. */
const AT = "(?:@|%40|&#0{0,4}64;|&#x0{0,4}40;|&commat;)";
const BRACKET_AT = `${S}{0,3}[\\[({<]${S}?(?:at|@)${S}?[\\])}>]${S}{0,3}`;
const LABELLED = "(?:e-?mail|mail|contact|reach|write|mailto)";

const IMAGE_FILE = /\.(?:png|jpe?g|gif|svg|webp|avif|ico)$/i;

/** ada@example.com, ada%40example.com, ada&#64;example.com, ada [at] example [dot] com, ada[at]example.com */
const EMAIL = new RegExp(`${LOCAL}(?:${AT}|${BRACKET_AT})${LABEL}(?:(?:${DOT}|${SPOKEN_DOT})${LABEL}){0,6}?(?:${DOT}|${SPOKEN_DOT})(?:${LABEL}${DOT}){0,3}${TLD}`, "giu");
/** ada at example dot com */
const SPOKEN = new RegExp(`${LOCAL}${S}{1,3}at${S}{1,3}${LABEL}(?:(?:\\.|${SPOKEN_DOT})${LABEL}){0,4}?${SPOKEN_DOT}(?:${LABEL}${SPOKEN_DOT}){0,2}(?:com|org|net|edu|gov|info|io|dev|co|ai|app|tech|uk|de|fr|nl|eu|ca|au)(?![\\p{L}\\p{N}])`, "giu");
/** "ada @ example.com" is an address after "Email:", or when its first half could not be a word ("ada.lovelace", "ada99"). Otherwise it is where someone works. */
const SPACED_LABELLED = new RegExp(`(\\b${LABELLED}\\b[^\\n@]{0,20}?${S}|\\b${LABELLED}:)(${LOCAL}${S}{0,3}(?:@|\\bat\\b)${S}{0,3}${LABEL}(?:\\.${LABEL}){0,4}?\\.${TLD})`, "giu");
const SPACED_HANDLE = new RegExp(`(?<![\\p{L}\\p{N}._/-])[\\p{L}]{1,40}[._]?(?:[\\p{L}]{1,40}|\\d{1,8})(?<=[._\\d][\\p{L}\\d]{0,40})${S}{1,3}@${S}{1,3}${LABEL}(?:\\.${LABEL}){0,4}?\\.${TLD}`, "giu");

/** An address that is no one's contact detail, or no address at all. */
const notContact = (/** @type {string} */ m, /** @type {string} */ after) =>
  /@users\.noreply\.github\.com$/i.test(m) || /noreply@github\.com$/i.test(m) || IMAGE_FILE.test(m) || (/^(?:ssh:\/\/)?git@/i.test(m) && /^[:/]/.test(after));

// ---------------------------------------------------------------- phone

/** What may stand between two groups of a phone number. */
const SEP = "[ \\t\\u00a0\\u2009\\u202f.\\-\\u2010-\\u2015/]";
const GAP = `(?:${SEP}{1,3})`;
/** Not inside a longer number, an amount or a version. */
const START = "(?<!\\d[.,]?)(?<![$\\u20ac\\u00a3#_])(?<!\\bv)";
const END = "(?![\\d%])(?![.,]\\d)";
/** A date where a number would start: 01/2019, 01.02.2019, 2019 - 2023, 2019-04. */
const NOT_DATE = "(?!0?\\d{1,2}[\\s./-](?:19|20)\\d{2}(?!\\d))(?!\\d{1,2}[./-]\\d{1,2}[./-](?:19|20)\\d{2}(?!\\d))(?!(?:19|20)\\d{2}[^\\S\\n]{0,3}(?:[-/\\u2010-\\u2015]|to\\b)[^\\S\\n]{0,3}(?:(?:19|20)\\d{2}|\\d{1,2})(?!\\d))";

const PHONES = [
  // +44 20 7946 0958, +1 (555) 123-4567, +49 (0)171 1234567
  `(?<![\\d%+])\\+${SEP}?\\(?\\d(?:[()]|${SEP}){0,3}(?:\\d(?:[()]|${SEP}){0,3}){6,13}\\d`,
  // 0044 20 7946 0958
  `${START}00[1-9](?:${SEP}?\\d){8,13}`,
  // (555) 123-4567, 555.123.4567, 1-555-123-4567
  `${START}(?:1${GAP})?(?:\\([2-9]\\d{2}\\)${SEP}{0,3}\\d{3}${GAP}\\d{4}|[2-9]\\d{2}(?:${SEP}| - )\\d{3}(?:${SEP}| - )\\d{4})`,
  // (11) 98765-4321: an area code in brackets
  `${START}\\(0?\\d{2,4}\\)${SEP}{0,3}\\d{3,5}${SEP}{0,3}\\d{3,4}`,
  // 020 7946 0958, 01 23 45 67 89, 0171/1234567
  `${START}(?<!\\d[-/])${NOT_DATE}(?=\\(?(?:\\d(?:[()]|${SEP}){0,3}){8}\\d)\\(?0\\d{1,5}\\)?(?:${GAP}\\d{2,8}){1,5}`,
  // 98765 43210, 138 1234 5678, 612 345 678
  `${START}(?:[6-9]\\d{4}${GAP}\\d{5}|1[3-9]\\d${GAP}\\d{4}${GAP}\\d{4}|[5-9]\\d{2}[ \\u00a0]\\d{3}[ \\u00a0]\\d{3})`,
  // 5551234567, 15551234567, 07700900123: ten or eleven digits in one run, not part of a hash or a row of bits
  `${START}(?<!\\d[a-f]{1,4})(?![01]+(?!\\d))(?:1[2-9]\\d{9}|0\\d{9,10}|[2-9]\\d{9})(?![a-f]{1,4}\\d)`,
].map((p) => `(?:${p})${END}`);

/** A number that is said to be one: "Phone: 612 345 678", "Tel 12 34 56 78", "M: 5551234". */
const PHONE_LABELLED = new RegExp(
  `((?<![\\p{L}\\p{N}])(?:(?:tele)?phone|tel|mobile|mob|cell|cellphone|whatsapp|signal|fax)(?:${S}(?:number|no|nr))?\\.?${S}{0,3}[:#|]?${S}{0,3}|(?<![\\p{L}\\p{N}])(?:call|text|sms|ph|[mtpc])(?:${S}(?:me|us))?(?:${S}(?:at|on))?${S}?:${S}{0,3})(${NOT_DATE}\\+?\\(?\\d(?:(?:[()]|${SEP}){0,3}\\d){6,14})${END}`,
  "giu"
);
/** A number inside a link that exists to call or message it. */
const PHONE_LINK = /((?:\b(?:tel|sms|callto):|\bwa\.me\/|[?&]phone=)(?:\/\/)?)((?:\+|%2B)?(?:[().\s-]|%20)?\d(?:(?:[().-]|%20| )?\d){6,14})/gi;
/** Web addresses are left whole; anything else on the right is a phone number. */
const URL_OR_PHONE = new RegExp(`(\\b(?:https?:\\/\\/|www\\.)[^\\s<>"'|,;)\\]]+|\\b(?:[a-z0-9-]{1,63}\\.){1,5}[a-z]{2,24}\\/[^\\s<>"'|,;)\\]]+)|(${PHONES.join("|")})`, "giu");

/**
 * A resume's text can run a phone number into the year after it ("+1 555 123
 * 4567 2019 - 2023"). A last group that is a year is given back when what is
 * left is a whole number without it.
 */
function phoneOnly(/** @type {string} */ m) {
  const year = new RegExp(`${SEP}+(?:19|20)\\d{2}$`).exec(m);
  const left = year ? m.slice(0, year.index) : m;
  return year && left.replace(/\D/g, "").length >= 10 ? PHONE_PLACEHOLDER + year[0] : PHONE_PLACEHOLDER;
}

/** `text` with every email address and phone number replaced by its placeholder. */
export function redactContacts(/** @type {unknown} */ text) {
  // Characters that show as nothing, used to hide an address from readers like this one.
  let s = String(text ?? "").replace(/(?<=[\p{L}\p{N}.@+-])[\u200b-\u200d\u2060\ufeff\u00ad]+(?=[\p{L}\p{N}.@+-])/gu, (z, at, all) => (/[@\d]/.test(all.slice(Math.max(0, at - 64), at + 64)) ? "" : z));
  s = s.replace(EMAIL, (m, at, all) => (notContact(m, all.slice(at + m.length, at + m.length + 1)) ? m : EMAIL_PLACEHOLDER));
  s = s.replace(SPOKEN, EMAIL_PLACEHOLDER).replace(SPACED_LABELLED, (_m, label) => `${label}${EMAIL_PLACEHOLDER}`).replace(SPACED_HANDLE, EMAIL_PLACEHOLDER);
  s = s.replace(PHONE_LINK, (_m, link) => `${link}${PHONE_PLACEHOLDER}`);
  s = s.replace(URL_OR_PHONE, (m, url) => (url ? m : phoneOnly(m)));
  return s.replace(PHONE_LABELLED, (_m, label) => `${label}${PHONE_PLACEHOLDER}`);
}

/**
 * The same through a plain JSON value. For facts that are sent as JSON: there
 * a line break is written "\n", and its n would sit against the number after it.
 * @template T
 * @param {T} value
 * @returns {T}
 */
export function redactDeep(value) {
  if (typeof value === "string") return /** @type {T} */ (redactContacts(value));
  if (Array.isArray(value)) return /** @type {T} */ (value.map(redactDeep));
  if (value && typeof value === "object") return /** @type {T} */ (Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactDeep(v)])));
  return value;
}
