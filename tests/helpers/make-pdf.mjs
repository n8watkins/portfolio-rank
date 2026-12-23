// A minimal PDF with plain text lines (Helvetica, no compression), for tests
// that need a real PDF without a fixture file. The text is Latin-1; anything
// outside it becomes "?".

const pdfString = (s) => `(${String(s).replace(/[^\x20-\x7e]/g, "?").replace(/([\\()])/g, "\\$1")})`;

/**
 * The bytes of a PDF showing `lines` top to bottom on its first page. `pages`
 * adds empty pages after it; `links` puts link annotations on it, as a word
 * with an address behind it has.
 */
export function makePdf(lines, { pages = 1, links = [] } = {}) {
  const content = ["BT", "/F1 11 Tf", "14 TL", "50 790 Td", ...lines.map((l) => `${pdfString(l)} Tj T*`), "ET"].join("\n");
  const page = (more) => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 842]${more} >>`;
  const refs = (numbers) => numbers.map((n) => `${n} 0 R`).join(" ");
  // Objects 1 to 5 are always there; the other pages and then the links follow.
  const others = Array.from({ length: pages - 1 }, (_, i) => 6 + i);
  const annots = links.map((_, i) => 6 + others.length + i);
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${refs([3, ...others])}] /Count ${pages} >>`,
    page(` /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R${annots.length ? ` /Annots [${refs(annots)}]` : ""}`),
    `<< /Length ${Buffer.byteLength(content, "latin1")} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    ...others.map(() => page("")),
    ...links.map((url, i) => `<< /Type /Annot /Subtype /Link /Rect [50 ${780 - i * 14} 150 ${792 - i * 14}] /A << /S /URI /URI ${pdfString(url)} >> >>`),
  ];
  let out = "%PDF-1.4\n";
  const offsets = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, "latin1"));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, "latin1"));
}
