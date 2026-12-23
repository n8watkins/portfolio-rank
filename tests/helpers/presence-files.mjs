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

/** A JPEG of `width` x `height` with nothing in it but the picture. */
function plainJpeg(width, height) {
  const data = Buffer.alloc(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 180;
    data[i + 1] = 110 + Math.round((((i / 4) % width) / width) * 90);
    data[i + 2] = 90;
    data[i + 3] = 255;
  }
  return jpeg.encode({ data, width, height }, 80).data;
}

/** One marker segment of a JPEG. */
export const jpegSegment = (marker, body) => {
  const len = Buffer.alloc(2);
  len.writeUInt16BE(body.length + 2);
  return Buffer.concat([Buffer.from([0xff, marker]), len, Buffer.from(body)]);
};

/** A JPEG of `width` x `height` with an EXIF block (APP1) and a comment, both naming SECRET_PLACE. */
export function makeJpeg(width = 320, height = 400) {
  const plain = plainJpeg(width, height);
  const exif = jpegSegment(0xe1, Buffer.concat([Buffer.from("Exif\0\0"), Buffer.from(SECRET_PLACE)]));
  const comment = jpegSegment(0xfe, Buffer.from(SECRET_PLACE));
  return new Uint8Array(Buffer.concat([plain.subarray(0, 2), exif, comment, plain.subarray(2)]));
}

/**
 * A phone's photo that holds more than one picture (Multi-Picture Format): an
 * APP2 "MPF" index in the first, which is clean itself, and a second JPEG
 * after its end with SECRET_PLACE in its own EXIF.
 */
export function makeMultiPictureJpeg(width = 320, height = 400) {
  const first = plainJpeg(width, height);
  return new Uint8Array(Buffer.concat([first.subarray(0, 2), jpegSegment(0xe2, Buffer.from("MPF\0MM\0*")), first.subarray(2), makeJpeg(240, 240)]));
}

/** A JPEG with SECRET_PLACE where only some apps write it: other APP segments, and segments after the picture's data. */
export function makeOddJpeg(width = 320, height = 400) {
  const plain = plainJpeg(width, height);
  const place = Buffer.from(SECRET_PLACE);
  const apps = [0xe0, 0xe2, 0xe3, 0xeb, 0xef].map((marker) => jpegSegment(marker, place));
  return new Uint8Array(Buffer.concat([plain.subarray(0, 2), ...apps, plain.subarray(2, -2), jpegSegment(0xfe, place), jpegSegment(0xe1, place), plain.subarray(-2)]));
}

/** A PNG of `width` x `height` with a text chunk naming SECRET_PLACE, and the same in a chunk of each type in `extra`. */
export function makePng(width = 240, height = 300, { extra = [] } = {}) {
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
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk("IHDR", ihdr),
      chunk("tEXt", Buffer.from(`Comment\0${SECRET_PLACE}`)),
      chunk("IDAT", idat),
      ...extra.map((type) => chunk(type, Buffer.from(SECRET_PLACE))),
      chunk("IEND", Buffer.alloc(0)),
    ])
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

/**
 * An export whose owner wrote contact details into their own text, and whose
 * other tables hold posts and other people's names and words: none of
 * LINKEDIN_CONTACTS or LINKEDIN_OTHERS may be stored.
 */
export const LINKEDIN_CONTACTS_EXPORT = {
  ...LINKEDIN_EXPORT,
  "Profile.csv":
    "First Name,Last Name,Headline,Summary,Industry,Websites\n" +
    'Ada,Okafor,Designer - ada.headline@example.com,"I design, and build.\nWrite to ada.summary@example.com or call +44 20 7946 0958.",Design,[PORTFOLIO:https://ada.example/work]\n',
  "Positions.csv":
    "Company Name,Title,Description,Location,Started On,Finished On\n" +
    'Northwind,Senior Designer,"Led ""checkout"", grew sales 40%. Team line (555) 123-4567, team@northwind.example",Leeds,Jan 2019,Mar 2022\n',
  "Projects.csv": "Title,Description,Url,Started On,Finished On\nAtlas,Contact ada [at] atlas [dot] example,https://atlas.example/2019/12345678,2019,\n",
  "Certifications.csv": "Name,Url,Authority,Started On,Finished On,License Number\nUX Basics,,Contoso,Jan 2020,,5551234567\n",
  "Recommendations_Received.csv": "First Name,Last Name,Company,Job Title,Text,Creation Date,Status\nPriya,Raman,Contoso,Lead,Ada is a joy to work with,01/02/21,VISIBLE\n",
  "Endorsement_Received_Info.csv":
    "Endorsement Date,Skill Name,Endorser First Name,Endorser Last Name,Endorser Public Url,Endorsement Status\n2021/01/02,Figma,Tomas,Lindqvist,www.linkedin.com/in/tomas-l,ACCEPTED\n",
  "Shares.csv": "Date,ShareLink,ShareCommentary,SharedUrl,MediaUrl,Visibility\n2021-01-02,https://www.linkedin.com/feed/update/1,Hot take about standups,,,MEMBER_NETWORK\n",
};
export const LINKEDIN_CONTACTS = ["ada.headline", "ada.summary", "7946", "123-4567", "northwind.example", "atlas [dot]"];
export const LINKEDIN_OTHERS = ["Priya", "Raman", "a joy to work with", "Tomas", "Lindqvist", "standups", "Recommendations_Received", "Endorsement", "Shares.csv"];
