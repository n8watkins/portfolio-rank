// Checking and reading what the owner uploads to a presence profile, by the
// bytes themselves (never the file's name or the browser's claim):
//
//   photo     a JPEG or PNG. Everything that is not the picture is taken out
//             before it is stored (EXIF with its camera and GPS details, XMP,
//             comments), since a public profile serves this file to anyone.
//   linkedin  LinkedIn's own data export (the .zip, or the Profile.csv inside
//             it), or the profile's "Save to PDF".
//   resume    a PDF.
//
// A PDF is stored as it came, with the text code could read out of it beside
// it, for the audit to use later; nothing here scores or judges it.
//
// A LinkedIn export is never stored as it came. The .zip also holds the
// owner's messages, connections, phone numbers, email addresses, ad targeting
// and more, so only the profile tables named in LINKEDIN_TABLES are opened
// (by name, whatever folder they are in and however the name is cased), and
// what is stored is their text alone. Every other file is dropped unread.
// From Profile.csv the address, birth date, zip code and instant messenger
// columns are dropped too (PROFILE_PRIVATE_COLUMNS), in the .zip and when
// Profile.csv is uploaded by itself.

const MB = 1024 * 1024;

/** What each slot takes, and the largest file of each format. */
export const SLOTS = {
  photo: { jpeg: 5 * MB, png: 5 * MB },
  linkedin: { zip: 20 * MB, csv: 1 * MB, pdf: 5 * MB },
  resume: { pdf: 5 * MB },
};
/**
 * How a stored file is served, by the format it is stored in. An export is
 * stored as "linkedin-text" (the kept tables' text), never as the zip or csv
 * that was uploaded.
 */
export const FORMAT_TYPES = { jpeg: "image/jpeg", png: "image/png", pdf: "application/pdf", "linkedin-text": "text/plain; charset=utf-8" };
export const FORMAT_EXT = { jpeg: "jpg", png: "png", pdf: "pdf", "linkedin-text": "txt" };
/** The smallest and largest side of a photo, in pixels. */
export const PHOTO_MIN_SIDE = 200;
export const PHOTO_MAX_SIDE = 8000;
/** The text kept beside a document is cut here. */
export const MAX_TEXT_CHARS = 200_000;
/** One table of an export larger than this is skipped (a profile's tables are a few kilobytes). */
const MAX_ENTRY_BYTES = 2 * MB;
/** A PDF with more pages than this is stored but not read. */
const MAX_PDF_PAGES = 40;

/** The profile tables of a LinkedIn export, in the order their text is kept. Nothing else in the export is opened. */
export const LINKEDIN_TABLES = [
  "Profile.csv",
  "Profile Summary.csv",
  "Positions.csv",
  "Education.csv",
  "Skills.csv",
  "Certifications.csv",
  "Projects.csv",
  "Publications.csv",
  "Honors.csv",
  "Languages.csv",
  "Courses.csv",
  "Volunteering.csv",
  "Recommendations_Received.csv",
  "Endorsement_Received_Info.csv",
  "Shares.csv",
];
const TABLE_BY_LOWER = new Map(LINKEDIN_TABLES.map((name) => [name.toLowerCase(), name]));

/** Columns of Profile.csv that are never kept: where the owner lives, when they were born, how to message them. */
export const PROFILE_PRIVATE_COLUMNS = /^(address|birth ?date|birthday|zip ?code|postal ?code|instant ?messengers?)$/i;

/** A refusal the owner can act on: `code` for the API, `message` for the page. */
export class UploadError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "UploadError";
    this.code = code;
  }
}

const starts = (b, sig) => b.length >= sig.length && sig.every((v, i) => b[i] === v);
const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const be16 = (b, o) => (b[o] << 8) | b[o + 1];
const be32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;

/** Text when the bytes are UTF-8 with no NUL in them, else null. */
function utf8(bytes) {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^\ufeff/, "");
  } catch {
    return null;
  }
}

/**
 * LinkedIn's Profile.csv starts with a header row naming First Name, Last
 * Name and Headline. Connections.csv also starts with the two names (other
 * people's), so the headline is required and a list of people (an email
 * address or a "Connected On" column) is refused.
 */
function isProfileCsv(text) {
  const header = (text.slice(0, 2000).split(/\r?\n/)[0] ?? "").split(",").map((name) => name.trim().replace(/^"|"$/g, "").toLowerCase());
  return ["first name", "last name", "headline"].every((name) => header.includes(name)) && !header.some((name) => /^(e-?mail address|connected on)$/.test(name));
}

/** "jpeg", "png", "pdf", "zip" or "csv" (any UTF-8 text with a comma in its first line), or null. */
export function sniffFormat(bytes) {
  if (starts(bytes, [0xff, 0xd8, 0xff])) return "jpeg";
  if (starts(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (starts(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return "pdf";
  if (starts(bytes, [0x50, 0x4b, 0x03, 0x04])) return "zip";
  const head = utf8(bytes.subarray(0, 4096).subarray(0, lastWholeChar(bytes.subarray(0, 4096))));
  if (head != null && /^[^\n]*,/.test(head)) return "csv";
  return null;
}

/** Where to cut a UTF-8 slice so it does not end inside a character. */
function lastWholeChar(b) {
  let end = b.length;
  for (let back = 1; back <= 3 && back <= b.length; back++) {
    const v = b[b.length - back];
    if ((v & 0xc0) === 0x80) continue;
    const need = v >= 0xf0 ? 4 : v >= 0xe0 ? 3 : v >= 0xc0 ? 2 : 1;
    if (need > back) end = b.length - back;
    break;
  }
  return end;
}

const WHAT = {
  photo: "Upload a JPEG or PNG photo.",
  linkedin: "Upload LinkedIn's .zip export, the Profile.csv inside it, or your profile saved as a PDF.",
  resume: "Upload your resume as a PDF.",
};
const mb = (n) => `${Math.round(n / MB)} MB`;

/**
 * The format of an upload for a slot, or an UploadError: empty, not a kind
 * the slot takes, or larger than that kind may be.
 */
export function checkUpload(slot, bytes) {
  const formats = SLOTS[slot];
  if (!formats) throw new UploadError("bad_slot", "That is not something a profile holds.");
  if (!bytes?.length) throw new UploadError("empty", "The file is empty.");
  const format = sniffFormat(bytes);
  if (!format || !(format in formats)) throw new UploadError("bad_type", WHAT[slot]);
  if (bytes.length > formats[format]) throw new UploadError("too_large", `The file is larger than ${mb(formats[format])}.`);
  return format;
}

// ---------------------------------------------------------------------------
// Photos
// ---------------------------------------------------------------------------

/** JPEG segments that are not the picture: EXIF and XMP (APP1), IPTC (APP13), comments. */
const JPEG_DROP = new Set([0xe1, 0xed, 0xfe]);
const JPEG_SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

function cleanJpeg(bytes) {
  const keep = [bytes.subarray(0, 2)];
  let at = 2;
  let size = null;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1];
    if (marker === 0xff) {
      at++;
      continue;
    }
    // The picture's data starts here: the rest is kept as it is.
    if (marker === 0xda) {
      keep.push(bytes.subarray(at));
      return size ? { bytes: concat(keep), ...size } : null;
    }
    const length = be16(bytes, at + 2);
    if (length < 2 || at + 2 + length > bytes.length) return null;
    if (JPEG_SOF.has(marker) && length >= 7) size = { height: be16(bytes, at + 5), width: be16(bytes, at + 7) };
    if (!JPEG_DROP.has(marker)) keep.push(bytes.subarray(at, at + 2 + length));
    at += 2 + length;
  }
  return null;
}

/** PNG chunks that are not the picture: EXIF, text and the time it was last changed. */
const PNG_DROP = new Set(["eXIf", "tEXt", "zTXt", "iTXt", "tIME"]);

function cleanPng(bytes) {
  const keep = [bytes.subarray(0, 8)];
  let at = 8;
  let size = null;
  while (at + 12 <= bytes.length) {
    const length = be32(bytes, at);
    const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
    const end = at + 12 + length;
    if (end > bytes.length) return null;
    if (type === "IHDR" && length >= 8) size = { width: be32(bytes, at + 8), height: be32(bytes, at + 12) };
    if (!PNG_DROP.has(type)) keep.push(bytes.subarray(at, end));
    if (type === "IEND") return size ? { bytes: concat(keep), ...size } : null;
    at = end;
  }
  return null;
}

function concat(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/**
 * A photo ready to store: the same picture with its EXIF, XMP, IPTC, text and
 * comments removed, and its size in pixels. UploadError when the file is not
 * a whole JPEG or PNG, or is smaller or larger than a profile photo may be.
 */
export function cleanPhoto(bytes, format) {
  const out = format === "jpeg" ? cleanJpeg(bytes) : format === "png" ? cleanPng(bytes) : null;
  if (!out) throw new UploadError("bad_image", "This photo could not be read. Try saving it again as a JPEG.");
  const { width, height } = out;
  if (Math.min(width, height) < PHOTO_MIN_SIDE) throw new UploadError("too_small", `The photo is smaller than ${PHOTO_MIN_SIDE} pixels on one side. Use a larger one.`);
  if (Math.max(width, height) > PHOTO_MAX_SIDE) throw new UploadError("too_big", `The photo is wider or taller than ${PHOTO_MAX_SIDE} pixels. Use a smaller one.`);
  return out;
}

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

async function inflateRaw(data, limit) {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const parts = [];
  let total = 0;
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) {
      await reader.cancel().catch(() => {});
      return null;
    }
    parts.push(value);
  }
  return concat(parts);
}

/**
 * The files of a zip whose base name `want` accepts, as name -> bytes, read
 * from the zip's own directory. Entries larger than `maxEntryBytes` (by the
 * directory's count, and again while unpacking) are skipped. Null when the
 * bytes are not a zip this can read (no directory, or a zip64 one).
 */
export async function readZip(bytes, want, { maxEntryBytes = MAX_ENTRY_BYTES, maxEntries = 5000 } = {}) {
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--) {
    if (u32(bytes, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const count = u16(bytes, eocd + 10);
  let at = u32(bytes, eocd + 16);
  if (count === 0xffff || at === 0xffffffff || count > maxEntries) return null;
  const out = new Map();
  for (let n = 0; n < count; n++) {
    if (at + 46 > bytes.length || u32(bytes, at) !== 0x02014b50) return null;
    const method = u16(bytes, at + 10);
    const packed = u32(bytes, at + 20);
    const size = u32(bytes, at + 24);
    const nameLength = u16(bytes, at + 28);
    const local = u32(bytes, at + 42);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    at += 46 + nameLength + u16(bytes, at + 30) + u16(bytes, at + 32);
    const base = name.split("/").pop() ?? "";
    if (!want(base) || out.has(base) || size > maxEntryBytes) continue;
    if (local + 30 > bytes.length || u32(bytes, local) !== 0x04034b50) continue;
    const start = local + 30 + u16(bytes, local + 26) + u16(bytes, local + 28);
    if (start + packed > bytes.length) continue;
    const data = bytes.subarray(start, start + packed);
    const file = method === 0 ? data : method === 8 ? await inflateRaw(data, maxEntryBytes).catch(() => null) : null;
    if (file) out.set(base, file);
  }
  return out;
}

const cut = (text) => (text.length > MAX_TEXT_CHARS ? text.slice(0, MAX_TEXT_CHARS) : text);

/** The rows of a CSV: quoted fields may hold commas, line breaks and doubled quotes. */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

const csvField = (v) => (/[",\n\r]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);
const toCsv = (rows) => rows.map((r) => r.map(csvField).join(",")).join("\n");

/**
 * Profile.csv without its private columns (PROFILE_PRIVATE_COLUMNS), found by
 * the header row's names. Null when the text is not Profile.csv.
 */
export function profileCsvKept(text) {
  if (!isProfileCsv(text)) return null;
  const rows = parseCsv(text);
  const header = rows[0] ?? [];
  const keep = header.map((name) => !PROFILE_PRIVATE_COLUMNS.test(name.trim()));
  return toCsv(rows.filter((r) => r.some((v) => v.trim() !== "")).map((r) => r.filter((_, i) => keep[i] ?? false)));
}

/**
 * What is kept of a LinkedIn export: `{ text, kept }`, the profile tables'
 * text, each under a "## <file>" line, and the names of the files it came
 * from. Only the files in LINKEDIN_TABLES are opened; everything else in the
 * zip is dropped unread. UploadError when the zip cannot be read or has no
 * Profile.csv (so it is not the export).
 */
export async function linkedinExportKept(bytes) {
  const files = await readZip(bytes, (name) => TABLE_BY_LOWER.has(name.toLowerCase()));
  if (!files) throw new UploadError("bad_zip", "This .zip could not be opened. Upload the file LinkedIn emailed you, as it came.");
  const byTable = new Map([...files].map(([name, data]) => [TABLE_BY_LOWER.get(name.toLowerCase()), data]));
  const profileRaw = byTable.has("Profile.csv") ? utf8(byTable.get("Profile.csv")) : null;
  const profile = profileRaw ? profileCsvKept(profileRaw) : null;
  if (!profile) {
    throw new UploadError("not_linkedin", "This .zip has no Profile.csv in it, so it is not LinkedIn's export. On LinkedIn: Settings, Data privacy, Get a copy of your data.");
  }
  const parts = [];
  const kept = [];
  for (const name of LINKEDIN_TABLES) {
    const text = name === "Profile.csv" ? profile : byTable.has(name) ? utf8(byTable.get(name)) : null;
    if (!text?.trim()) continue;
    parts.push(`## ${name}\n${text.trim()}`);
    kept.push(name);
  }
  return { text: cut(parts.join("\n\n")), kept };
}

/** The text of a PDF, or null when it has none to read (scanned pages), is damaged, or is longer than MAX_PDF_PAGES. */
export async function pdfText(bytes) {
  let pdf;
  try {
    const { extractText, getDocumentProxy } = await import("unpdf");
    // A copy: pdf.js may detach the buffer it is given.
    pdf = await getDocumentProxy(new Uint8Array(bytes), { isEvalSupported: false, disableFontFace: true });
    if (pdf.numPages > MAX_PDF_PAGES) return null;
    const out = await extractText(pdf, { mergePages: true });
    const text = (Array.isArray(out.text) ? out.text.join("\n") : String(out.text ?? "")).replace(/[ \t]+\n/g, "\n").trim();
    return text.replace(/\s/g, "").length < 20 ? null : cut(text);
  } catch {
    return null;
  } finally {
    await pdf?.destroy?.();
  }
}

/**
 * What to store for an upload: `{ format, bytes, text, kept, width?, height? }`,
 * where `format` is the format stored (FORMAT_TYPES), not the one uploaded.
 * A photo comes back cleaned (cleanPhoto). A PDF comes back as it was, with
 * the text code could read out of it (null when there was none). A LinkedIn
 * export (.zip or Profile.csv) comes back as the kept tables' text alone,
 * with `kept` naming the files it came from: the uploaded bytes are not in
 * the result, so the caller has nothing else to store.
 * Throws UploadError for anything a profile does not take.
 */
export async function readUpload(slot, input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input ?? []);
  const format = checkUpload(slot, bytes);
  if (slot === "photo") {
    const photo = cleanPhoto(bytes, format);
    return { format, bytes: photo.bytes, text: null, kept: null, width: photo.width, height: photo.height };
  }
  if (format === "pdf") return { format, bytes, text: await pdfText(bytes), kept: null };
  let out;
  if (format === "zip") out = await linkedinExportKept(bytes);
  else {
    const raw = utf8(bytes);
    const profile = raw ? profileCsvKept(raw) : null;
    if (!profile) {
      throw new UploadError("not_linkedin", "This is not LinkedIn's Profile.csv: its first row should name First Name, Last Name and Headline. Upload the .zip LinkedIn emailed you, or the Profile.csv inside it.");
    }
    out = { text: cut(`## Profile.csv\n${profile.trim()}`), kept: ["Profile.csv"] };
  }
  return { format: "linkedin-text", bytes: new TextEncoder().encode(out.text), text: out.text, kept: out.kept };
}

/** A file name safe to keep and to offer back as a download: its last part, plain characters, at most 80. */
export function cleanFileName(name, format) {
  const base = String(name ?? "").split(/[\\/]/).pop() ?? "";
   
  const plain = base.replace(/[\u0000-\u001f\u007f"<>|:*?]/g, "").replace(/\s+/g, " ").trim();
  return [...plain].slice(0, 80).join("") || `file.${FORMAT_EXT[format] ?? "bin"}`;
}
