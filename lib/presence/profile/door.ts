import { presenceProfileEnabled } from "./flag";
import { presenceOpen } from "./invites.mjs";

// How the shell (components/shell) points at the presence profile (/me):
//   off     the switch is off: no link anywhere, nothing asked
//   invite  by invitation: the footer says so, and the account menu links to
//           it only for an account that would get in (./useProfileAccess.ts)
//   open    every GitHub account may use it
// Decided by the server while it renders and the same for every visitor, so
// cached pages stay cached and cost no database read.

export type ProfileDoor = "off" | "invite" | "open";

export const profileDoor = (env: Record<string, string | undefined> = process.env): ProfileDoor =>
  !presenceProfileEnabled(env) ? "off" : presenceOpen(env) ? "open" : "invite";

/** Who it is for, under every link to it. */
export const doorNote = (door: ProfileDoor) => (door === "invite" ? "For developers, by invitation for now" : "For developers for now");
