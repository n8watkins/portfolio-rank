// Where every destination in the shell lives today. The header, footer, phone
// tab bar and More sheet all link through ROUTES, so a page lane ships its
// page by setting its route here; null hides every link to a page that does
// not exist yet, so the live site never links to a 404.
import { SITE } from "@/lib/site";

export const ROUTES: Record<
  | "top"
  | "play"
  | "faceoff"
  | "guess"
  | "browse"
  | "blog"
  | "polls"
  | "about"
  | "grading"
  | "grade"
  | "add"
  | "me"
  | "removed"
  | "profile"
  | "votes"
  | "settings",
  string | null
> = {
  top: "/top",
  play: "/play",
  faceoff: "/play",
  // "/play?mode=guess" once GAMES_V2 is on in production: until then the
  // quiz is hidden and its APIs answer 404 (lib/games/server.ts).
  guess: null,
  browse: "/browse",
  // The blog's pages always exist; the shell shows its links only once a
  // post is published (components/shell/useBlogLive.ts).
  blog: "/blog",
  polls: "/polls",
  // "/about" when the about page ships.
  about: "/how",
  grading: "/grading",
  // The old visitor grader is retired (owner, 2026-12-13): /grade redirects
  // to /add, or home while /add is off (next.config.ts). Null, so the links still written against it show nothing.
  grade: null,
  // "Add your portfolio": every check at once, then the profile; while
  // TOOLS_ENABLED is on (inlined the same way). It replaces "Grade yours" and
  // the free tools in the shell (owner, 2026-11-12).
  add: process.env.NEXT_PUBLIC_TOOLS_ENABLED === "true" ? "/add" : null,
  me: "/me",
  removed: "/removed",
  profile: "/profile",
  votes: "/votes",
  settings: "/settings",
};

/** Which top-level destination a path belongs to (for aria-current). */
export type NavKey = "home" | "top" | "play" | "browse" | "blog" | "grade" | "other";

export function navKeyFor(pathname: string): NavKey {
  if (pathname === "/") return "home";
  const first = "/" + (pathname.split("/")[1] ?? "");
  switch (first) {
    case "/top":
      return "top";
    case "/rank":
    case "/play":
      return "play";
    case "/browse":
      return "browse";
    case "/blog":
      return "blog";
    case "/add":
    case "/me":
      return "grade";
    default:
      return "other";
  }
}

export type NavItem = { key: NavKey; href: string; label: string };

const only = <T extends { href: string | null }>(items: T[]) =>
  items.filter((i): i is T & { href: string } => i.href !== null);

/** The desktop header's destinations (owner, redesign preview). */
// With "Add your portfolio" on: Play, Top and Blog, and the add button
// beside them (owner, 2026-11-12); Browse moves to the footer and More.
export const NAV: NavItem[] = only(
  ROUTES.add
    ? [
        { key: "play" as const, href: ROUTES.play, label: "Play" },
        { key: "top" as const, href: ROUTES.top, label: "Top" },
        { key: "blog" as const, href: ROUTES.blog, label: "Blog" },
      ]
    : [
        { key: "top" as const, href: ROUTES.top, label: "Leaderboard" },
        { key: "play" as const, href: ROUTES.play, label: "Play" },
        { key: "browse" as const, href: ROUTES.browse, label: "Browse" },
        { key: "blog" as const, href: ROUTES.blog, label: "Blog" },
      ]
);

/**
 * Where a page's "submit yours" link goes: the site's own Add page, or the
 * GitHub form while /add is not live (it answers 404 then). `newTab` is for
 * the GitHub form, which leaves the site.
 */
export const SUBMIT_LINK: { href: string; newTab: boolean } = ROUTES.add ? { href: ROUTES.add, newTab: false } : { href: SITE.submit, newTab: true };

export type PrimaryAction = { href: string; label: string };

/** The one highlighted action: "Add your portfolio", or null while /add is not live. */
export function primaryAction(): PrimaryAction | null {
  if (ROUTES.add) return { href: ROUTES.add, label: "Add your portfolio" };
  return null;
}

export type FooterLink = { href: string; label: string; ext?: boolean };
