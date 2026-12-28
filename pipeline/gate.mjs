// The HTTP gate shared by pipeline/capture.mjs (before screenshots) and
// pipeline/health.mjs (the weekly health check): is a site up, parked or for
// sale? Tables ported from pipeline/check_parking_redirects.py.
import { firstTitle, removeElements, stripTags } from "./page-controls.mjs";
import { metaDescription, portfolioSignals } from "./signals.mjs";

// Hosts that serve only parked or for-sale domains. Not godaddysites.com:
// that is GoDaddy's website builder, which hosts real sites.
export const PARKING_DOMAINS = new Set([
  "sedoparking.com", "sedo.com", "bodis.com", "parkingcrew.net",
  "sav.com", "dan.com", "afternic.com", "hugedomains.com",
  "undeveloped.com", "buydomains.com", "brandbucket.com", "efty.com",
  "domainmarket.com", "above.com", "parklogic.com", "uniregistry.com",
  "domainnameshop.com", "registrar-servers.com", "topdns.com",
  "secureserver.net", "domaincontrol.com",
  "domainnamesales.com", "domainagents.com", "squadhelp.com",
  "flippa.com", "epik.com",
  // 2026-11-23 benchmark: swaroop.codes and karrarnazim.space redirect to an
  // expireddomains.com sale listing, www.saurabhdaware.in to inb.link's
  // "Default Domain Lander Page", and abdulmomin.dev's Sedo lander forwards to
  // findonlineresults.com (?dn=abdulmomin.dev), a parked domain's ad feed.
  "expireddomains.com", "inb.link", "findonlineresults.com",
]);
export const PARKING_PHRASES = [
  "domain for sale", "buy this domain", "this domain is for sale",
  "make an offer", "parked domain", "this domain is parked",
  "domain parking", "purchase this domain", "inquire about this domain",
  "this web page is parked", "the domain has expired", "domain has expired",
  "this domain expired", "renew this domain", "domain registration expired",
  // GoDaddy's parking lander (nic-nguyen.com, 2026-11-23): "<domain> has
  // expired and is parked free, courtesy of GoDaddy.com."
  "has expired and is parked", "parked free, courtesy of",
  // inb.link's lander and expireddomains.com's listing title (2026-11-23).
  "default domain lander", "buy this expired domain",
];

// What a parking service's own lander carries in its HTML, whatever its text:
// the script that draws GoDaddy's lander (img1.wsimg.com/parking-lander,
// window.LANDER_SYSTEM, its traffic tag "ap: parking"; nic-nguyen.com/lander,
// 2026-11-23) and scripts loaded (a `src`, never a `data-src`) from the
// parking hosts themselves; and Sedo's lander, which loads its spinner and
// icon from img.sedoparking.com (`<img src>`, `<link href>`; abdulmomin.dev,
// 2026-11-23, served by "Parking/1.0"). Like the phrases, a marker counts only
// on a page with little visible text.
const PARKING_MARKERS = [
  [/\bwindow\.LANDER_SYSTEM\s*=/, "GoDaddy parking lander"],
  [/\/\/img\d*\.wsimg\.com\/parking-lander\//i, "GoDaddy parking lander"],
  [/_trfd\.push\([^)]*?["']?\bap["']?\s*:\s*["']parking["']/, "GoDaddy parking lander"],
  [/<(?:img|link)\b[^>]*?\s(?:src|href)\s*=\s*["']?(?:https?:)?\/\/img\.sedoparking\.com\//i, "Sedo parking lander"],
  [/<script\b[^>]*?\ssrc\s*=\s*["']?(?:https?:)?\/\/(?:[\w-]+\.)*(sedoparking\.com|parkingcrew\.net|bodis\.com|parklogic\.com|above\.com|dan\.com|afternic\.com|hugedomains\.com)\//i, "a script from a parking service"],
];

// The title of Sedo's lander: the domain itself, a dash, a keyword and
// "Resources and Information." ("abdulmomin.dev - abdulmomin Resources and
// Information.", 2026-11-23). The whole title must be that, and the domain
// must be the page's own (www. aside), so a page that says "resources and
// information" in a sentence, or a title naming another site, is not it.
const SEDO_TITLE = /^((?:[a-z0-9-]+\.)+[a-z]{2,})\s+-\s+[^|]{1,80}?\s+resources and information\.?$/i;

/** The parking lander a page's title says it is (SEDO_TITLE on the page's own domain), or undefined. */
export function parkingTitle(title, finalUrl) {
  const t = String(title ?? "").replace(/&nbsp;|&#160;| /gi, " ").replace(/\s+/g, " ").trim();
  const m = t.match(SEDO_TITLE);
  const own = netloc(finalUrl);
  if (!m || !own) return undefined;
  const named = m[1].toLowerCase().replace(/^www\./, "");
  return named === own ? "Sedo parking lander" : undefined;
}

// Pages that stand where the site was, served with a 200: a web server's own
// default page, a host's placeholder or error page, a maintenance page, a
// notice that the site was removed. Found 2026-11-23: http://gianlucafiore.it
// (nginx, from a stale address among the domain's DNS answers),
// https://datasciencefolio.streamlit.app, https://iamharshdoshi.com
// (maintenance), aditya113141.github.io (a removal notice), a muse.ai page
// ("Content not found"). Each rule needs the evidence of that page itself:
//   - `sentence`: a sentence only that page says (a server's own default
//     page needs its sentence, never its <title> alone: a portfolio can keep
//     the default title over its own body);
//   - `title`, `html`: when given, must hold as well (IIS: its iisstart image);
//   - `whole`: the page's whole text is that, and nothing else.
// And only on a page with little visible text (PARKED_MAX_TEXT) that shows
// fewer than PLACEHOLDER_MAX_SIGNALS portfolio signals (./signals.mjs): every
// such page saved so far reads 0 or 1, a portfolio that says "the website is
// not published yet (NDA)" or "shows a banner when maintenance mode is on"
// reads 3 or more.
const PLACEHOLDERS = [
  { what: "nginx's default page", sentence: /\bthe nginx web server is successfully installed and working\b/ },
  { what: "Apache's default page", sentence: /\bthis is the default welcome page used to test the correct operation of the apache2? server\b|\bthis page is used to test the proper operation of the apache http server\b/ },
  { what: "Apache's default page", whole: /^it works!?$/i, title: /^(?:it works!?)?$/i },
  { what: "IIS's default page", title: /^(?:iis windows server|iis\d*|internet information services)$/i, html: /<img\b[^>]*\ssrc\s*=\s*["']?[^"'>]*iisstart\.(?:png|jpg)/i },
  { what: "Caddy's default page", sentence: /\byour web server is working\. now make it work for you\b/ },
  { what: "Plesk's default page", sentence: /\bthis page (?:is|was) generated by plesk\b/, title: /^domain default page$/i },
  // HostGator's placeholder for a new account.
  { what: "a host's placeholder page", sentence: /\bfuture home of something quite cool\b/ },
  // A platform's own page, with its own title: its header links (GitHub, "contact support") are the platform's, so the
  // signals guard is not applied (`platform`).
  { what: "GitHub Pages' page for no site", sentence: /\bthere isn['’]t a github pages site here\b/, title: /^site not found · github pages$/i, platform: true },
  { what: "a host's page for an unpublished site", whole: /^(?:this|the) (?:site|website) (?:is not|isn['’]t|has not been|hasn['’]t been) (?:yet )?published\.?$/i },
  { what: "Streamlit's error page", sentence: /\boh no\. error running app\b/, title: /^streamlit$/i, platform: true },
  // The WordPress maintenance plugin's page: its title and its sentence.
  { what: "a maintenance page", sentence: /\bmaintenance mode is on\b/, title: /^site is undergoing maintenance$/i },
  { what: "a notice that the site was removed", whole: /^everything is removed[.!]?$/i },
  { what: "a not-found page", whole: /^(?:404\s*[:|-]?\s*)?(?:content|page|site|file) not found\.?$|^404(?: not found)?\.?$|^not found\.?$/i },
];
/** At this many portfolio signals or more a page is the site, whatever placeholder words it carries. */
export const PLACEHOLDER_MAX_SIGNALS = 2;

/** The visible text of an HTML document's body (its title aside). */
const bodyText = (html) => {
  const h = String(html ?? "");
  const at = h.search(/<body\b/i);
  return visibleText(at >= 0 ? h.slice(at) : h.replace(/<title\b[\s\S]*?<\/title>/i, " "));
};

/**
 * What stands where the site was (PLACEHOLDERS, or an empty "Index of /"),
 * or undefined. Only on a page with little visible text and fewer than
 * PLACEHOLDER_MAX_SIGNALS portfolio signals. `text`: the page's own visible
 * text when the caller has it (the browser's, which leaves the title out).
 */
export function placeholderPage({ html = "", text, title } = {}) {
  const own = String(text ?? bodyText(html)).replace(/\s+/g, " ").trim();
  if (own.length > PARKED_MAX_TEXT) return undefined;
  const fewSignals = portfolioSignals(html || own, "").score < PLACEHOLDER_MAX_SIGNALS;
  const t = String(title ?? titleOf(html)).replace(/\s+/g, " ").trim();
  const lower = own.toLowerCase();
  const hit = PLACEHOLDERS.find(
    (p) =>
      (p.sentence || p.whole || p.html) &&
      (p.platform || fewSignals) &&
      (!p.sentence || p.sentence.test(lower)) &&
      (!p.whole || p.whole.test(own)) &&
      (!p.title || p.title.test(t)) &&
      (!p.html || p.html.test(String(html)))
  );
  if (hit) return hit.what;
  if (fewSignals && /^index of \//i.test(t)) {
    // A directory listing with nothing in it: no link but the parent folder and the column sorts.
    const entries = [...String(html).matchAll(/<a\b[^>]*?\shref\s*=\s*["']?([^"'\s>]+)/gi)].map((m) => m[1]).filter((h) => !/^(?:\?C=|\.\.\/?$|\/$)/i.test(h));
    if (html && entries.length === 0) return "an empty directory listing";
  }
  return undefined;
}

// A page that belongs to somebody else: the person let the domain go, and
// whoever has it now runs a gambling, adult or pill-shop page there
// (www.adpandey.com, 2026-12-24: "HEBOHWIN99 ... SLOT88 & TOTO ONLINE ..."
// where a portfolio was). It loads and has plenty to say, so no rule above
// sees it. Each entry is one term, however it is written (plainWords), that
// such a page says it is and a portfolio does not: never "casino", "poker",
// "betting", "slot" or "jackpot" alone, which a developer's projects carry,
// nor an everyday word of a language ("situs", "resmi", "daftar", "bonus") or
// phrase ("real money", in the text of nine listed portfolios). Of the 3,192
// listed pages read that day, only that one has any of these terms in its
// title, description or headings.
const SPAM = [
  {
    what: "a gambling page",
    terms: [
      // Indonesian and Malay.
      "togel", "gacor", "max ?win", "taruhan", "link alternatif",
      "slot ?(?:88|777|online)|(?:situs|agen|link|bandar|rtp) slot",
      "toto ?(?:online|slot|macau|togel|4d)|(?:situs|agen|bandar) toto",
      "judi ?(?:online|bola|slot)|(?:situs|agen|bandar) judi",
      // Vietnamese: "nổ hũ" (and NOHU90), "nhà cái", "cá cược", "tài xỉu", "game bài", "bắn cá".
      "no ?hu\\d*", "nha cai", "ca cuoc", "tai xiu", "game bai|ban ca",
      // Turkish.
      "deneme bonusu", "bahis (?:siteleri|sitesi)|(?:canl[iı]|kacak) bahis",
      // English.
      "(?:online|live) casinos?|casinos? (?:online|live|siteleri)", "sportsbooks?|betting sites?",
      "real money (?:games?|slots?|casinos?)", "free spins?", "(?:no deposit|casino) bonus(?:es)?",
      // Bookmakers, and a made-up brand with its lucky number (HEBOHWIN99).
      "sbobet|1xbet|mostbet", "[a-z]{2,}(?:win|bet|slot|toto|togel|qq|mpo)\\d{2,4}",
    ],
  },
  {
    what: "an adult page",
    terms: [
      "porn[a-z]*", "xxx (?:videos?|movies?|tube)", "sex (?:videos?|movies?|tube|stories)", "sex (?:cams?|chat)|cam girls?",
      "xvideos|xnxx|xhamster", "hentai|bokep", "call girls?", "escort services?", "(?:independent|female|vip) escorts?|escorts? (?:girls?|agency|bayan)",
    ],
  },
  {
    what: "a pill-shop page",
    terms: [
      "viagra|sildenafil", "cialis|tadalafil", "levitra|vardenafil", "kamagra", "tramadol|xanax",
      "(?:online|canadian) pharmac(?:y|ies)|pharmacy online", "(?:without|no) (?:a )?prescription",
    ],
  },
].map(({ what, terms }) => ({ what, terms: terms.map((t) => new RegExp(`(?<![a-z0-9])(?:${t})(?![a-z0-9])`)) }));
/** Different terms of one kind that make a page present itself as that kind. */
const SPAM_MIN_TERMS = 3;
/** The most of a page's title, description and headings read for the terms. */
const SAYS_MAX = 20000;

/** Lower case, without accents, styled letters as plain ones. */
export const fold = (s) =>
  String(s ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
// Letters no accent can be taken off (fold leaves them), as people type them without: "Łukasz" is "Lukasz".
const PLAIN_LETTERS = { ł: "l", ø: "o", đ: "d", ð: "d", ħ: "h", ı: "i", ß: "ss", æ: "ae", œ: "oe", þ: "th" };
// Their names in HTML; an accented letter's name is the letter and its accent ("&uuml;", "&Scaron;").
const LETTER_NAMES = new Map(Object.entries({ lstrok: "ł", oslash: "ø", dstrok: "đ", eth: "ð", hstrok: "ħ", imath: "ı", inodot: "ı", szlig: "ß", aelig: "æ", oelig: "œ", thorn: "þ" }));
const ACCENTED = /&([a-z])(?:acute|grave|circ|uml|tilde|cedil|ring|caron|breve|macr|ogon|dot|dblac);/gi;
/** HTML with the letters and digits written as character references ("M&uuml;ller", "N&#250;&#241;ez") as letters. Any other reference stays, so markup stays markup. */
const withLetters = (html) =>
  String(html ?? "")
    .replace(/&#(?:x([\da-f]{1,6})|(\d{1,7}));/gi, (ref, hex, dec) => {
      const code = hex ? parseInt(hex, 16) : Number(dec);
      const c = code <= 0x10ffff ? String.fromCodePoint(code) : "";
      return /^[\p{L}\p{M}\p{N}]$/u.test(c) ? c : ref;
    })
    .replace(ACCENTED, "$1")
    .replace(/&([a-z]{3,6});/gi, (ref, name) => LETTER_NAMES.get(name.toLowerCase()) ?? ref);
/** The words of a piece of a page, folded, in plain letters, with one space between them (a hyphen is a space). */
const plainWords = (s) =>
  fold(withLetters(s))
    .replace(/[łøđðħıßæœþ]/g, (c) => PLAIN_LETTERS[c])
    .replace(/&[a-z#0-9]+;/g, " ")
    .replace(/[\s_-]+/g, " ");

/** The words of a page's headings, in one pass: an opening tag that is never closed starts no heading. */
function headingText(html) {
  const h = String(html ?? "");
  const found = [];
  let from = -1;
  for (const m of h.matchAll(/<(\/?)h[1-6]\b/gi)) {
    if (m[1] && from >= 0) found.push(h.slice(from, m.index));
    from = m[1] ? -1 : m.index;
  }
  return stripTags(found.join(" | "));
}

/**
 * Whether a page's words (plainWords) name the listed person: a part of the
 * name of four or more letters anywhere in them, or of any length in a script
 * other than Latin (two characters are a whole Chinese name). A name with no
 * such part ("Liz Lam") counts by any of its parts as a word of its own. The
 * page's own address names nobody: "adpandey.com", or "Adpandey" where the
 * page uses its address as its name, unless that is a part of the name itself.
 * A name listed in Latin letters may stand there in another alphabet ("Иван
 * Петров" for Ivan Petrov), so a title or a heading (`says`) with a word in
 * one may be the name; in the text it may as well be a menu of languages.
 */
function namesPerson(name, says, text, finalUrl) {
  const apart = /[^\p{L}\p{M}\p{N}]+/u;
  const parts = plainWords(name).split(apart).filter(Boolean);
  const otherScript = /[^\p{Script=Latin}\p{N}]/u;
  if (!parts.some((p) => otherScript.test(p)) && /(?:(?!\p{Script=Latin})\p{L}){2}/u.test(says)) return true;
  const words = `${says} ${text}`;
  const telling = parts.filter((p) => [...p].length >= 4 || otherScript.test(p));
  const names = (word) => (telling.length ? telling.some((p) => word.includes(p)) : parts.includes(word));
  const address = plainWords(netloc(finalUrl));
  const labels = address.split(apart);
  return (address ? words.replaceAll(address, " ") : words).split(apart).some((word) => names(word) && (parts.includes(word) || !labels.includes(word)));
}

/**
 * A page's HTML without the page's own address, in its links to itself and in
 * its words: "janedoe.cv" or "/portfolio/" there says where the page is, not
 * what it is. So does a hyphenated part of its host ("janedoe-portfolio").
 */
function withoutAddress(html, finalUrl) {
  const host = netloc(finalUrl);
  if (!host) return html;
  const literal = (s) => s.replace(/\W/g, "\\$&");
  const path = new URL(finalUrl).pathname.replace(/\/+$/, "");
  // The path also as a share link carries it ("?u=https%3A%2F%2Fjane.dev%2Fmy-portfolio").
  const own = [host, path, encodeURIComponent(path), ...host.split(".").filter((label) => label.includes("-"))].filter(Boolean);
  return html.replace(new RegExp(`(?:${own.map(literal).join("|")})(?![\\w-])`, "gi"), " ");
}

/**
 * The failure reason of an address that now belongs to somebody else ("taken
 * over: the address now shows <what>", SPAM), or undefined. A wrong answer
 * hides a real person's portfolio, so all of it must hold, and in doubt the
 * page is the person's:
 *   - the page presents itself as spam: SPAM_MIN_TERMS different terms of one
 *     kind in its title, description and headings, never in its text alone,
 *     and one of them in the title (spam headings hidden in a real portfolio
 *     leave its title as it was);
 *   - it is no portfolio (./signals.mjs): no projects, resume or GitHub
 *     profile, and no role in its head ("Casino game developer"), its own
 *     address aside (withoutAddress). A contact or an about link says nothing:
 *     the spam pages have those too;
 *   - nothing on it names the listed person (namesPerson). So never without a
 *     `name`, and never on a page without words. Served HTML with only a few
 *     may be a single-page app's before its scripts ran: the browser's page
 *     (`text`) decides, and there a few are enough (a banner, LOGIN, DAFTAR).
 */
export function takenOver({ finalUrl = "", html = "", text, title, name = "" } = {}) {
  if (!String(name ?? "").trim()) return undefined;
  const head = plainWords(String(title ?? titleOf(html)).slice(0, SAYS_MAX));
  const kinds = SPAM.filter(({ terms }) => terms.some((t) => t.test(head)));
  if (!kinds.length) return undefined;
  const says = plainWords(`${head} | ${metaDescription(html)} | ${headingText(html)}`.slice(0, SAYS_MAX));
  const spam = kinds.find(({ terms }) => terms.filter((t) => t.test(says)).length >= SPAM_MIN_TERMS);
  if (!spam) return undefined;
  const own = String(text ?? bodyText(withLetters(html))).trim();
  if (own.length < (text == null ? SHELL_TEXT : 1)) return undefined;
  const shows = portfolioSignals(withoutAddress(String(html || own), finalUrl), "");
  if (shows.projects || shows.resume || shows.github || shows.role) return undefined;
  return namesPerson(name, says, plainWords(own), finalUrl) ? undefined : `taken over: the address now shows ${spam.what}`;
}

// The User-Agent of the plain requests (and of the capture's browser, which
// imports UA). It names a current Chrome, worked out from the date, so it
// never goes stale: a pinned "Chrome/124" was 2.5 years old by 2026-11, and
// sites behind bot rules dropped the connection for it while answering 200
// to curl and to Chrome 125+ (the 2026-11-16 health run). Chrome ships a
// major version about every four weeks, with a longer gap over the winter
// holidays; CHROME_RATE_DAYS averages both, and the estimate stays a version
// behind stable, which is what most real visitors run. No Node APIs: the
// Worker bundles this file (lib/grader/quick.ts).
const CHROME_ANCHOR = { major: 141, at: Date.UTC(2025, 8, 30) }; // Chrome 141 stable, 2025-09-30
const CHROME_RATE_DAYS = 30;

/** The Chrome major version a current desktop visitor runs at `now` (never below the anchor's). */
export function chromeMajor(now = Date.now()) {
  const days = (Number(now) - CHROME_ANCHOR.at) / 86400000;
  return CHROME_ANCHOR.major + Math.max(0, Math.floor(days / CHROME_RATE_DAYS) - 1);
}

/** A desktop Chrome User-Agent for a major version (Chrome itself reports only the major). */
export const chromeUA = (major = chromeMajor()) =>
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 " +
  `(KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;

export const UA = chromeUA();

export const netloc = (url) => {
  try {
    const n = new URL(url).hostname.toLowerCase();
    return n.startsWith("www.") ? n.slice(4) : n;
  } catch {
    return "";
  }
};

export const isParkingDomain = (url) => {
  const d = netloc(url);
  return [...PARKING_DOMAINS].some((p) => d === p || d.endsWith("." + p));
};

// A real portfolio can mention "make an offer" or "domain parking" in its
// content, so a phrase only counts on a page that is mostly that message:
// in the <title>, or on a page with little visible text. A check of all 2,103
// roster sites (2026-11-10) found 10 keyword hits, all on real portfolios
// with 1,349 to 86,484 characters of text.
export const PARKED_MAX_TEXT = 1200;

/** The first parking phrase found in a string, or undefined. */
const findPhrase = (s) => {
  // Rendered text breaks lines between elements ("nic-nguyen.com\nhas expired and is parked").
  const body = String(s ?? "").toLowerCase().replace(/\s+/g, " ");
  return PARKING_PHRASES.find((p) => body.includes(p));
};

/** The page's <title>, if any. */
export const titleOf = (html) => firstTitle(html).trim();

/**
 * The parking phrase that marks this page as parked, or undefined. Pass the
 * raw HTML (for the title) and/or the visible text.
 */
export function parkingPhrase({ html = "", text, title } = {}) {
  const t = title ?? titleOf(html);
  const fromTitle = findPhrase(t);
  if (fromTitle) return fromTitle;
  const visible = text ?? visibleText(html);
  if (visible.length > PARKED_MAX_TEXT) return undefined;
  return findPhrase(visible);
}

/**
 * The parking service whose lander this HTML is (PARKING_MARKERS), or
 * undefined. Only on a page with little visible text (PARKED_MAX_TEXT), as
 * for the phrases. `text`: the visible text when the caller has it.
 */
export function parkingMarker(html, text) {
  const visible = text ?? visibleText(html);
  if (visible.length > PARKED_MAX_TEXT) return undefined;
  const h = String(html ?? "");
  return PARKING_MARKERS.find(([re]) => re.test(h))?.[1];
}

/**
 * Whether the page where a visit ended (a plain request's answer, or the
 * browser's rendered page) is a parking page, and why: the failure reason,
 * or null. The one judgement of the health check (pipeline/health.mjs
 * checkSite, on the browser's page) and the capture (pipeline/capture.mjs
 * judgeDesktop), as httpGate makes it on the served page. Only positive
 * evidence counts, in order:
 *   - it ended on a parking host (isParkingDomain): "redirects to <host>";
 *   - a parking phrase in the title, or on a short page: "parking phrase: ...";
 *   - a parking service's lander (parkingMarker, or on a short page a lander's
 *     own title, parkingTitle): "parking page: <service>";
 *   - on a short page, a web server's default page, a host's placeholder or
 *     error page, a maintenance or removal notice (placeholderPage):
 *     "not the site: <what>" (a stable prefix other code matches on). The
 *     health check counts it as a failed check of the parked kind on
 *     whichever ladder runs; it is never a removal by itself;
 *   - somebody else's gambling, adult or pill-shop page, which does not name
 *     the listed person, `name` (takenOver): "taken over: the address now
 *     shows <what>".
 * A path, a short or empty page, or a page that could not be read is never
 * evidence: a single-page app's first HTML is nearly empty too.
 */
export function parkedPage({ finalUrl = "", html = "", text, title, name = "" } = {}) {
  if (isParkingDomain(finalUrl)) return `redirects to ${netloc(finalUrl)}`;
  const visible = String(text ?? visibleText(html)).trim();
  const phrase = parkingPhrase({ html, text: visible, title });
  if (phrase) return `parking phrase: "${phrase}"`;
  const marker = parkingMarker(html, visible) ?? (visible.length <= PARKED_MAX_TEXT ? parkingTitle(title ?? titleOf(html), finalUrl) : undefined);
  if (marker) return `parking page: ${marker}`;
  const placeholder = placeholderPage({ html, text, title });
  if (placeholder) return `not the site: ${placeholder}`;
  return takenOver({ finalUrl, html, text, title, name }) ?? null;
}

// A home page that is nothing but a redirect made on load (a script setting
// location, or a meta refresh of a few seconds), as parking services serve
// one (nic-nguyen.com, 2026-11-23: 114 bytes,
// `window.onload=function(){window.location.href="/lander"}`). Only small
// pages with no text of their own (<noscript> text counts as text) are read
// for one, and only a redirect that always runs on load: a script whose whole
// body is the assignment, or a window.onload / load / DOMContentLoaded handler
// whose whole body is. Never one inside a click handler or a condition, a
// variable or property that happens to be named location, or a long meta
// refresh (a session timeout). The redirect is followed and judged
// (parkedAfterClientRedirect), never called parked for being small.
export const CLIENT_REDIRECT_MAX_HTML = 8192;
/** A meta refresh waiting longer than this many seconds is not a redirect of the home page. */
export const META_REFRESH_MAX_S = 5;
/** Fewer characters of its own than this, and a page is only a redirect, or shows its words once its scripts have run. */
const SHELL_TEXT = 30;
const ASSIGN = /^(?:(?:window|document|self|top)\.)?location(?:\.href)?\s*=\s*(["'`])([^"'`\s]+)\1$/;
const CALL = /^(?:(?:window|document|self|top)\.)?location\.(?:replace|assign)\(\s*(["'`])([^"'`\s]+)\1\s*\)$/;
const FN = String.raw`(?:function\s*\w*\s*\(\s*\)|\(\s*\)\s*=>)\s*\{([\s\S]*)\}`;
const ON_LOAD = [
  new RegExp(String.raw`^(?:window\.)?onload\s*=\s*${FN}$`),
  new RegExp(String.raw`^(?:window|document)\.addEventListener\(\s*["'](?:load|DOMContentLoaded)["']\s*,\s*${FN}\s*(?:,\s*\w+\s*)?\)$`),
];

/** A statement's text without the semicolons and space around it. */
const statement = (s) => String(s).trim().replace(/;+\s*$/, "").trim();

/** The fixed address a script whose whole body is a redirect on load sends the browser to, or null. */
function scriptTarget(body) {
  let s = statement(body);
  const wrapped = ON_LOAD.map((re) => s.match(re)).find(Boolean);
  if (wrapped) s = statement(wrapped[1]);
  const m = s.match(ASSIGN) ?? s.match(CALL);
  return m ? m[2] : null;
}

/**
 * Where a page that is only a client-side redirect on load sends the browser,
 * as an absolute http(s) URL, or null: a meta refresh with a URL after at most
 * META_REFRESH_MAX_S seconds, or an inline script that only sets the location
 * to a fixed address (scriptTarget). Only for a page of at most
 * CLIENT_REDIRECT_MAX_HTML characters with no text of its own.
 */
export function clientRedirect(html, baseUrl) {
  const h = String(html ?? "");
  if (!h || h.length > CLIENT_REDIRECT_MAX_HTML) return null;
  // Its own text, <noscript> included (a single-page app's "You need to enable JavaScript").
  const own = stripTags(removeElements(removeElements(h, "script"), "style")).replace(/&[a-z#0-9]+;/gi, " ").replace(/\s+/g, " ").trim();
  if (own.length >= SHELL_TEXT) return null;
  let target = null;
  for (const tag of h.match(/<meta\b[^>]*>/gi) ?? []) {
    if (!/http-equiv\s*=\s*["']?refresh\b/i.test(tag)) continue;
    const content = tag.match(/\bcontent\s*=\s*(["'])([\s\S]*?)\1/i)?.[2] ?? tag.match(/\bcontent\s*=\s*([^\s>]+)/i)?.[1] ?? "";
    const m = content.match(/^\s*(\d+(?:\.\d+)?)?\s*[;,]?\s*url\s*=\s*['"]?([^'"\s]+)/i);
    if (m && Number(m[1] ?? 0) <= META_REFRESH_MAX_S) {
      target = m[2];
      break;
    }
  }
  if (!target) {
    for (const [, body] of h.matchAll(/<script\b(?![^>]*\ssrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi)) {
      target = scriptTarget(body);
      if (target) break;
    }
  }
  if (!target) return null;
  try {
    const u = new URL(target, baseUrl);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

const withoutHash = (url) => String(url).replace(/#.*$/, "");

/**
 * Follows one client-side redirect (clientRedirect) from the page at `from`
 * to `to`, and returns { reason, finalUrl } when it lands on a parking page,
 * else null. A parking host is decided by its name, without a request. Any
 * other host is not followed (a person's domain sending visitors to their
 * other site is a move, judged by the health check's redirectVerdict on the
 * browser's page). On the same host: one plain GET with the gate's headers,
 * fetch and timeout (HTTP redirects followed as in httpGate, no further
 * client redirect), then parkedPage on what it answered. A page there that
 * could not be read (a dropped connection, a timeout, an error status) or that
 * shows no positive evidence is no verdict: null, and the browser decides, as
 * for timeouts and bot walls everywhere else.
 */
async function parkedAfterClientRedirect(from, to, { fetchImpl, timeoutMs, userAgent, name }) {
  if (isParkingDomain(to)) return { reason: `redirects to ${netloc(to)}`, finalUrl: to };
  if (netloc(to) !== netloc(from) || withoutHash(to) === withoutHash(from)) return null;
  try {
    const res = await fetchImpl(to, { redirect: "follow", headers: navigationHeaders(userAgent), signal: AbortSignal.timeout(timeoutMs) });
    const landed = res.url || to;
    if (isParkingDomain(landed)) return { reason: `redirects to ${netloc(landed)}`, finalUrl: landed };
    if (!res.ok) return null;
    const reason = parkedPage({ finalUrl: landed, html: await readBody(res, PAGE_MAX_HTML), name });
    return reason ? { reason, finalUrl: landed } : null;
  } catch {
    return null;
  }
}

/**
 * Runs in the page (page.evaluate): the rendered text, and whether the page
 * shows visual content without text. Canvas apps (Flutter web draws the whole
 * site on a canvas) and image-only pages have no innerText but are not blank.
 */
export function readRenderedPage() {
  const text = document.body?.innerText ?? "";
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    return r.width >= 100 && r.height >= 100;
  };
  const media = [...document.querySelectorAll("canvas, img, svg, video, flt-glass-pane, flutter-view")].some(visible);
  // The rendered DOM, for the portfolio-likeness signals and facts of
  // single-page apps, at most 400,000 characters. A page longer than that
  // loses what no fact reads first (inline script and style bodies, image
  // srcsets, style attributes, inline data: images, SVG path data), so the
  // cut no longer takes its footer's GitHub and email links (facts audit,
  // 2026-11-21: two of 70 listed sites lost them to inline images and
  // srcsets). Then, if it is still too long, the empty elements that carry
  // nothing but classes go: singhshailendra.in (2026-11-23) drew its
  // background grid from 4,700 empty Tailwind divs, 340,000 characters of
  // class names before its menu and text, so the cut took all of them. An
  // element goes only when it holds no text and no other element and its only
  // attributes are class or style, and only a wrapper kind (div, span, i, p,
  // li, ul, section, figure): never a link, button, image, an id or a label.
  // Its wrapper then goes on the next of at most 12 passes if it is empty too.
  // The cut stays the bound against a pathological page.
  const MAX = 400000;
  let html = document.documentElement.outerHTML;
  if (html.length > MAX) {
    html = html
      .replace(/(<(script|style)\b[^>]*>)[\s\S]*?(<\/\2>)/gi, "$1$3")
      .replace(/\s(?:srcset|sizes|style|d|points)="[^"]*"/g, "")
      .replace(/data:[\w.+-]+\/[\w.+-]+[^"')\s]{64,}/g, "data:");
    const empty = /<(div|span|i|p|li|ul|section|figure)((?:\s+(?:class|style)="[^"<>]*")*)\s*>\s*<\/\1>/gi;
    for (let pass = 0; pass < 12 && html.length > MAX; pass++) {
      const before = html.length;
      html = html.replace(empty, "");
      if (html.length === before) break;
    }
  }
  html = html.slice(0, MAX);
  return { text, media, html };
}

/** Visible text of an HTML document, roughly: tags, scripts and styles removed. */
export function visibleText(html) {
  // Linear passes (./page-controls.mjs): the quick grade reads up to 1.5 MB
  // from any address, and /<[^>]+>/g took 13 s on 500 KB of "a <b && c".
  return stripTags(removeElements(removeElements(removeElements(html, "script"), "style"), "noscript"))
    .replace(/&[a-z#0-9]+;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Failures of the request itself that say nothing about the site: the
// connection was dropped or reset mid-way (a bot filter often does this to an
// automated client: UND_ERR_SOCKET "other side closed", ECONNRESET, an HTTP/2
// protocol error), the answer was too slow (a timeout while waiting for the
// headers or the body), or the runner's own DNS resolver failed for a moment
// (EAI_AGAIN). They are retried and asked of the browser like any error, and
// the health check never counts them as a failed check (pipeline/health.mjs).
// Connection refused and a TLS failure are not on the list: those are what a
// site that is really down looks like. Nor is a connection that never opened
// (CONNECT_TIMEOUT_CODE, NO_ROUTE_CODE), but it can be the path from this
// machine's network, so it is marked `noConnection` and the health check asks
// a second network before it counts (./second-look.mjs).
const TRANSIENT_CODE = /^(UND_ERR_SOCKET|ECONNRESET|EPIPE|ECONNABORTED|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT|UND_ERR_ABORTED|EAI_AGAIN|ERR_HTTP2_\w+)$/;
const CONNECT_TIMEOUT_CODE = /^(UND_ERR_CONNECT_TIMEOUT|ETIMEDOUT)$/;
const NO_ROUTE_CODE = /^(EHOSTUNREACH|ENETUNREACH)$/;

const errorCode = (e) => String(e?.cause?.code ?? e?.code ?? "");
/** The request's own deadline ran out (AbortSignal.timeout): the answer, or its body, was too slow. */
const isDeadline = (e) => e?.name === "TimeoutError" || e?.cause?.name === "TimeoutError";

/** The gate's answer for a request (or a body read) that threw. */
function requestFailed(e) {
  const code = errorCode(e);
  const msg = String(e?.cause?.code ?? e?.cause?.message ?? e?.cause ?? e?.message ?? e);
  if (code === "ENOTFOUND" || (!code && /ENOTFOUND/.test(msg))) return { status: "dead", reason: "DNS resolution failed" };
  if (code === "EAI_AGAIN" || /EAI_AGAIN/.test(msg)) return { status: "error", reason: "DNS lookup failed for a moment (EAI_AGAIN)", transient: true };
  if (CONNECT_TIMEOUT_CODE.test(code) || e?.cause?.name === "ConnectTimeoutError") return { status: "error", reason: "connect timeout (nothing answers at the address)", noConnection: true };
  if (NO_ROUTE_CODE.test(code)) return { status: "error", reason: `no route to the address (${code})`, noConnection: true };
  if (/CERT|certificate|SSL/i.test(msg)) return { status: "error", reason: "TLS error" };
  if (isDeadline(e)) return { status: "error", reason: "timeout", transient: true };
  if (TRANSIENT_CODE.test(code)) return { status: "error", reason: `connection dropped (${code})`, transient: true };
  return { status: "error", reason: msg.slice(0, 120) };
}

/** A parkedPage reason that is a web server's own default page. */
const SERVER_DEFAULT = /^not the site: (?:nginx|Apache|IIS|Caddy|Plesk)'s default page$/;

/**
 * The same address in its https and www forms (same path): https://host,
 * then https://www.host (or the host without www.), each one plain GET with
 * the gate's headers. The first that answers 200 with a page that is not
 * parked or a placeholder (parkedPage): { finalUrl, httpStatus, html }.
 * Else null: the first answer stands.
 */
async function otherForm(address, { fetchImpl, timeoutMs, userAgent, name }) {
  let u;
  try {
    u = new URL(address);
  } catch {
    return null;
  }
  const host = u.hostname;
  const toggled = host.startsWith("www.") ? host.slice(4) : `www.${host}`;
  const forms = [...new Set([`https://${host}${u.pathname}${u.search}`, `https://${toggled}${u.pathname}${u.search}`])].filter((f) => f !== address);
  for (const form of forms) {
    try {
      const res = await fetchImpl(form, { redirect: "follow", headers: navigationHeaders(userAgent), signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) continue;
      const landed = res.url || form;
      const html = await readBody(res, PAGE_MAX_HTML);
      if (isParkingDomain(landed) || parkedPage({ finalUrl: landed, html, name })) continue;
      return { finalUrl: landed, httpStatus: res.status, html };
    } catch {
      // A form that cannot be reached (a certificate for another name, a refused connection) is no answer.
    }
  }
  return null;
}

/** The body of an answer, read under the same deadline as the request; throws like the request does. */
const readBody = async (res, limit) => String(await res.text()).slice(0, limit);

/**
 * The most of a page's HTML the gate keeps (the whole body is downloaded
 * either way): a bound against a pathological page, the same as the
 * signals' (./signals.mjs SIGNALS_MAX_HTML). It was 262,144, and singhshailendra.in's
 * 591,613-character home page (2026-11-23) starts its menu and text at
 * 533,000, after its background grid's class names.
 */
export const PAGE_MAX_HTML = 2000000;

/**
 * The page-request headers of a desktop Chrome that Node's fetch carries as
 * given: the User-Agent, Accept and Accept-Language. Some hosts answer a
 * request with only a User-Agent with an error (juanbenito.vercel.app: HTTP
 * 500 "Internal Server Error", 21 bytes) and the page to these (HTTP 200,
 * 107 KB; 2026-11-17, confirmed with Accept and Accept-Language alone).
 * No Sec-Fetch-* or Upgrade-Insecure-Requests: Node's fetch (undici) rewrites
 * sec-fetch-mode to "cors", and "cors" beside sec-fetch-dest "document" is a
 * pair no browser sends.
 */
export const navigationHeaders = (userAgent = chromeUA()) => ({
  "User-Agent": userAgent,
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
});

/**
 * The reason for an error answer: "HTTP <status>", with what the host says
 * when it names a cause that may pass by itself (a Vercel project paused
 * until its free allowance resets, a deployment that no longer exists while
 * the person still owns the address), so those can be told apart later.
 */
export function httpReason(status, page = "") {
  const p = String(page ?? "");
  if (/deployment is temporarily paused|DEPLOYMENT_PAUSED/i.test(p)) return `HTTP ${status}: deployment paused`;
  if (status === 402) return "HTTP 402: payment required (hosting paused)";
  if (/DEPLOYMENT_NOT_FOUND/.test(p)) return `HTTP ${status}: deployment not found`;
  return `HTTP ${status}`;
}

/**
 * HTTP-level gate. Returns { status: 'live'|'dead'|'parked'|'error', reason,
 * finalUrl?, httpStatus?, html?, transient? }. 'dead' is definitive (the name
 * does not exist, 404, 410); 'error' is anything that may be transient
 * (timeout, TLS, 5xx, 403 from a bot wall) and must be retried, never treated
 * as final. `transient` marks an error that says nothing about the site
 * (TRANSIENT_CODE, a timeout). An error answer (4xx, 5xx) carries the start
 * of its page in `html`, so a bot wall can be told from a broken site.
 * `userAgent` defaults to UA, worked out for the current date. `name` is the
 * listed person's, for a page that now belongs to somebody else (takenOver).
 */
export async function httpGate(url, { fetchImpl = globalThis.fetch, timeoutMs = 15000, userAgent = chromeUA(), name = "" } = {}) {
  // One deadline covers the request and the body: a slow body is a timeout, not a crash.
  const signal = AbortSignal.timeout(timeoutMs);
  let res;
  try {
    res = await fetchImpl(url, { redirect: "follow", headers: navigationHeaders(userAgent), signal });
  } catch (e) {
    return requestFailed(e);
  }
  const finalUrl = res.url || url;
  if (!res.ok) {
    const page = await readBody(res, 65536).catch(() => "");
    const reason = httpReason(res.status, page);
    if (res.status === 404 || res.status === 410) return { status: "dead", reason, finalUrl, httpStatus: res.status };
    return { status: "error", reason, finalUrl, httpStatus: res.status, html: page };
  }
  if (isParkingDomain(finalUrl))
    return { status: "parked", reason: `redirects to ${netloc(finalUrl)}`, finalUrl, httpStatus: res.status };
  let html;
  try {
    html = await readBody(res, PAGE_MAX_HTML);
  } catch (e) {
    return { ...requestFailed(e), finalUrl, httpStatus: res.status };
  }
  const parked = parkedPage({ finalUrl, html, name });
  if (parked && SERVER_DEFAULT.test(parked)) {
    // A server's default page may come from one stale address among the domain's answers (gianlucafiore.it,
    // 2026-11-23: nginx on one of three addresses, the site on https://www.): the other forms decide.
    const other = await otherForm(finalUrl, { fetchImpl, timeoutMs, userAgent, name });
    if (other) return { status: "live", reason: "", finalUrl: other.finalUrl, httpStatus: other.httpStatus, html: other.html };
  }
  if (parked) return { status: "parked", reason: parked, finalUrl, httpStatus: res.status };
  // A home page that is only a redirect made in the page: where it sends the browser decides (one hop).
  const to = clientRedirect(html, finalUrl);
  const landed = to ? await parkedAfterClientRedirect(finalUrl, to, { fetchImpl, timeoutMs, userAgent, name }) : null;
  if (landed) return { status: "parked", reason: landed.reason, finalUrl: landed.finalUrl, httpStatus: res.status };
  return { status: "live", reason: "", finalUrl, httpStatus: res.status, html };
}
