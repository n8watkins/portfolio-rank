// A profile's file as its upload records it (lib/presence/profile/store.mjs
// saveUpload): written down first, then given its row. For tests that need the
// record and not the bytes.
import { writeDown } from "../../lib/presence/profile/deletes.mjs";
import * as store from "../../lib/presence/profile/store.mjs";

export async function putFile(db, file) {
  await db.execute(writeDown([file.objectKey], file.now));
  return store.putFile(db, file);
}
