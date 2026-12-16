// Small real files for the presence profile's tests, built in memory: a zip
// (stored or deflated entries), and a JPEG and a PNG that carry the kind of
// metadata a camera writes, so a test can prove it is gone after upload.
import zlib from "node:zlib";
import jpeg from "jpeg-js";

const u16 = (n) => {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n);
  return b;
};
const u32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0);
  return b;
};

/** A zip of `files` ({ "folder/name.csv": "text" | Buffer }), deflated unless `store`. */
export function makeZip(files, { store = false } = {}) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(String(content), "utf8");
    const packed = store ? data : zlib.deflateRawSync(data);
    const nameBytes = Buffer.from(name, "utf8");
    const head = [u16(20), u16(0x0800), u16(store ? 0 : 8), u16(0), u16(0x21), u32(zlib.crc32(data)), u32(packed.length), u32(data.length), u16(nameBytes.length), u16(0)];
    const local = Buffer.concat([u32(0x04034b50), ...head, nameBytes, packed]);
    central.push(Buffer.concat([u32(0x02014b50), u16(20), ...head, u16(0), u16(0), u16(0), u32(0), u32(offset), nameBytes]));
    locals.push(local);
    offset += local.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.concat([u32(0x06054b50), u16(0), u16(0), u16(central.length), u16(central.length), u32(dir.length), u32(offset), u16(0)]);
  return new Uint8Array(Buffer.concat([...locals, dir, end]));
}

/** The text a camera would write into a photo: where it was taken. */
export const SECRET_PLACE = "GPS 52.3702N 4.8952E Keizersgracht";

/** A JPEG of `width` x `height` with an EXIF block (APP1) and a comment, both naming SECRET_PLACE. */
export function makeJpeg(width = 320, height = 400) {
  const data = Buffer.alloc(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 180;
    data[i + 1] = 110 + Math.round((((i / 4) % width) / width) * 90);
    data[i + 2] = 90;
    data[i + 3] = 255;
  }
  const plain = jpeg.encode({ data, width, height }, 80).data;
  const segment = (marker, body) => {
    const len = Buffer.alloc(2);
    len.writeUInt16BE(body.length + 2);
    return Buffer.concat([Buffer.from([0xff, marker]), len, body]);
  };
  const exif = segment(0xe1, Buffer.concat([Buffer.from("Exif\0\0"), Buffer.from(SECRET_PLACE)]));
  const comment = segment(0xfe, Buffer.from(SECRET_PLACE));
  return new Uint8Array(Buffer.concat([plain.subarray(0, 2), exif, comment, plain.subarray(2)]));
}

/** A PNG of `width` x `height` with a text chunk naming SECRET_PLACE. */
export function makePng(width = 240, height = 300) {
  const chunk = (type, body) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(body.length);
    const typed = Buffer.concat([Buffer.from(type, "latin1"), body]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(typed));
    return Buffer.concat([len, typed, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.alloc(1 + width * 3, 0x66);
  row[0] = 0;
  const idat = zlib.deflateSync(Buffer.concat(Array.from({ length: height }, () => row)));
  return new Uint8Array(
    Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("tEXt", Buffer.from(`Comment\0${SECRET_PLACE}`)), chunk("IDAT", idat), chunk("IEND", Buffer.alloc(0))])
  );
}

/** Whether `bytes` hold `text` anywhere (as Latin-1, so it works on any file). */
export const holds = (bytes, text) => Buffer.from(bytes).toString("latin1").includes(text);

/** What a full LinkedIn export holds: the profile's own tables, and the private ones a profile never needs. */
export const LINKEDIN_EXPORT = {
  "Profile.csv":
    "First Name,Last Name,Maiden Name,Address,Birth Date,Headline,Summary,Industry,Zip Code,Geo Location,Twitter Handles,Websites,Instant Messengers\n" +
    'Ada,Okafor,,"12 Canal Street, Leeds","Mar 4, 1994",Product designer who codes,"I design and build, end to end.",Design,LS1 4AB,"Leeds, UK",,,[SKYPE:ada.private]\n',
  "Positions.csv": "Company Name,Title,Description,Location,Started On,Finished On\nNorthwind,Senior Designer,Led the checkout redesign,Leeds,Jan 2022,\n",
  "Skills.csv": "Name\nFigma\nTypeScript\n",
  "Education.csv": "School Name,Start Date,End Date,Notes,Degree Name,Activities\nLeeds Arts University,2012,2015,,BA Graphic Design,\n",
  // Private: none of these may be read, stored or named back.
  "messages.csv": "CONVERSATION ID,FROM,TO,DATE,CONTENT\n1,Ada Okafor,Sam Reyes,2026-01-02,PRIVATE-MESSAGE-do-not-store salary is 71000\n",
  "Connections.csv": "First Name,Last Name,Email Address,Company\nSam,Reyes,PRIVATE-CONNECTION-sam.reyes@example.com,Northwind\n",
  "PhoneNumbers.csv": "Extension,Number,Type\n,PRIVATE-PHONE-07700900123,Mobile\n",
  "Email Addresses.csv": "Email Address,Confirmed,Primary\nPRIVATE-EMAIL-ada@example.com,Yes,Yes\n",
  "Ad_Targeting.csv": "Member Age,Interests\n25-34,PRIVATE-AD-interests\n",
  "Jobs/Job Applications.csv": "Application Date,Company Name\n2026-02-01,PRIVATE-APPLICATION-Contoso\n",
};

/** Strings that appear only in the private files (and the private columns of Profile.csv) of LINKEDIN_EXPORT. */
export const LINKEDIN_PRIVATE = [
  "PRIVATE-MESSAGE",
  "PRIVATE-CONNECTION",
  "PRIVATE-PHONE",
  "PRIVATE-EMAIL",
  "PRIVATE-AD",
  "PRIVATE-APPLICATION",
  "messages.csv",
  "Connections.csv",
  "Sam",
  "Canal Street",
  "1994",
  "LS1 4AB",
  "ada.private",
];
