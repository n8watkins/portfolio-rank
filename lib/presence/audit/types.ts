// The presence audit's data: what goes in, what comes out, and what moves
// between its stages (docs/PRESENCE-AUDIT.md). Types only: the code is in the
// .mjs files beside this one, which tests and scripts/presence-audit.mjs
// import directly.

/** The six places a person shows up. "together" is the pass across the others. */
export type SurfaceId = "photo" | "site" | "github" | "linkedin" | "resume" | "together";

/** Who decided a check: our code (one right answer) or the AI model (taste, from screenshots, photos and text). */
export type JudgedBy = "code" | "ai";

/**
 * pass, partial and fail count towards the score. "unsure" (looked, could not
 * tell) and "not_checked" (nothing to look at, e.g. no browser capture) are
 * left out of it.
 */
export type CheckStatus = "pass" | "partial" | "fail" | "unsure" | "not_checked";

/** How long a fix takes: five minutes, an hour, or a weekend. */
export type Effort = "5min" | "1hour" | "weekend";

export type Goal = "job" | "contract" | "clients" | "showcase";

export type ImageMediaType = "image/jpeg" | "image/png" | "image/webp" | "image/gif";

/**
 * A picture the audit can look at. Give `data` (the bytes) or a public `url`
 * the model can fetch. `id` is how findings point back at it.
 */
export type ImageRef = {
  id: string;
  /** What it is, in a few words: "portfolio.n8builds.dev, first screen at 1280px". */
  label: string;
  mediaType?: ImageMediaType;
  data?: Uint8Array;
  url?: string;
  width?: number;
  height?: number;
};

/** What proves a check or a finding. */
export type Evidence = {
  /**
   * quote: words copied from text we collected (code confirms they are there).
   * screenshot: something visible in one of the audit's images.
   * measurement: a value our code measured or an API returned.
   */
  kind: "quote" | "screenshot" | "measurement";
  /** Where it is from: an image id, a check id, a URL or an API field. */
  source: string;
  /** The quote itself, what the screenshot shows, or the measured value. */
  text: string;
  /** For a screenshot: roughly where to look, as percentages of the image. An estimate, for a highlight box. */
  region?: { x: number; y: number; w: number; h: number } | null;
  /** Set by code after the model answers: the quote was found, or the image or check exists. */
  verified?: boolean;
};

/** One line of a surface's checklist. */
export type Check = {
  /** "<surface>.<key>", e.g. "site.five_second". */
  id: string;
  surface: SurfaceId;
  by: JudgedBy;
  /** The criterion, as the product outline words it. */
  criterion: string;
  status: CheckStatus;
  /** 0 to 1 when the status counts (pass 1, fail 0, partial in between); null otherwise. */
  value: number | null;
  /** Its share of the surface score (criteria.mjs). */
  weight: number;
  note: string;
  evidence: Evidence[];
};

/** A change worth making, with its proof, its size and what it is worth. */
export type Finding = {
  id: string;
  surface: SurfaceId;
  title: string;
  evidence: Evidence[];
  whyItMatters: string;
  /** What top-ranked peers do instead. `measured` false means we had no peer data for this, and say so. */
  peerComparison: { measured: boolean; text: string };
  fix: string;
  /** Text the person can paste as is (a bio, a headline), when the fix has one. */
  copyText: string | null;
  effort: Effort;
  /** A second, bigger step after the first ("5 min, then 1 hour"). */
  thenEffort: Effort | null;
  /** The checks this fix would turn to a pass. The expected gain is computed from them. */
  resolves: string[];
  /** Points each surface's score would rise if `resolves` all passed (score.mjs expectedGain). */
  expectedGain: Partial<Record<SurfaceId, number>>;
  /** The same, for the overall score. */
  overallGain: number;
};

export type SurfaceResult = {
  id: SurfaceId;
  /**
   * read: audited. missing: the person has not given it to us. failed: we
   * tried and could not (the error says why); it is left out of the overall
   * score like a missing one.
   */
  status: "read" | "missing" | "failed";
  /** 0 to 100, or null when not read or nothing could be scored. */
  score: number | null;
  /** Photo only: the score if the best real photo were used everywhere. */
  potentialScore?: number | null;
  /** Photo only: concrete advice for a better photo. */
  advice?: string[];
  /** Where this surface's judgment was shaky, in the model's own words. */
  caveats?: string[];
  /** What was read: "portfolio.n8builds.dev", "github.com/n8watkins". */
  source: string;
  /** One or two sentences behind the score. */
  summary: string;
  checks: Check[];
  counts: Record<CheckStatus, number>;
  /** For a missing surface: what to hand over. For a failed one: what went wrong. */
  needs?: string;
  error?: string;
};

/** One thing the audit did, for the page to narrate while it runs. */
export type ProgressStep = {
  /** Order within the audit, from 0. */
  seq: number;
  at: string;
  stage: StageId;
  kind: "start" | "log" | "surface_done" | "done";
  by: JudgedBy | null;
  /** A sentence for the big line: "Reading your first screen like a recruiter with five seconds." */
  narration?: string;
  /** The question being asked of the picture on screen. */
  question?: string;
  /** A short line for the log: "123 links checked. 1 answered 503". */
  log?: string;
  /** The image being looked at (an ImageRef id). */
  shot?: string;
  /** On surface_done: the surface's score. */
  score?: number | null;
  /** Said by the job around the stages (job.mjs: the browser capture), not by a stage. */
  job?: boolean;
};

/** One model call, as billed. */
export type AiCallLog = {
  stage: string;
  /** The model asked for. */
  model: string;
  /** The model that answered (differs after a refusal fallback). */
  servedBy: string;
  attempt: number;
  ms: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  images: number;
  /** null when the answering model has no price in ai.mjs PRICES. When the API never said, the most it can have cost. */
  usd: number | null;
  /** The most it could cost, worked out before it was sent. */
  atMostUsd?: number;
  /** The API turned it away before running it, so it is not billed. */
  rejected?: boolean;
  stopReason: string | null;
  ok: boolean;
  error?: string;
};

export type UsageLog = {
  calls: AiCallLog[];
  inputTokens: number;
  outputTokens: number;
  /** null when any call could not be priced. */
  usd: number | null;
  ms: number;
};

export type AuditResult = {
  version: number;
  auditedAt: string;
  subject: { name: string | null; githubLogin: string | null; siteUrl: string | null; goal: Goal | null };
  overall: {
    /** 0 to 100, or null when no surface was read. */
    score: number | null;
    surfacesRead: number;
    surfacesTotal: number;
    /** The weights actually used, after leaving out surfaces not read (they add up to 1). */
    weights: Partial<Record<SurfaceId, number>>;
    formula: string;
  };
  /** One or two sentences: the audit's honest read of the whole picture. */
  headline: string;
  /** Something that went wrong on our side and that the whole result suffers from, said at the top of the page. */
  notice?: string;
  surfaces: Record<SurfaceId, SurfaceResult>;
  /** The fixes that matter most, best first (score.mjs rankFindings), at most five. */
  fixes: Finding[];
  /** Every other finding that survived the critic. */
  alsoWorthDoing: Finding[];
  critic: {
    /** False when the second pass could not run: the findings are then the first pass's, unreviewed. */
    ran: boolean;
    kept: number;
    rewritten: number;
    /** What the second pass, and code's evidence check, threw out, and why. */
    removed: { title: string; surface: SurfaceId; reason: "generic" | "wrong" | "unkind" | "unsupported" | "duplicate"; note: string }[];
  };
  /** What to know before trusting the audit as a whole (the second pass writes these; each surface keeps its own). */
  caveats: string[];
  steps: ProgressStep[];
  usage: UsageLog;
};

// ---------------------------------------------------------------- input

/** What a browser saw on the site. Optional: without it the browser-only checks are "not_checked". */
export type SiteCapture = {
  /** First screen at desktop width. */
  desktopTop?: ImageRef;
  /** First screen at phone width. */
  phoneTop?: ImageRef;
  /** The rest of the page, one screen at a time, top to bottom. */
  desktopSections?: ImageRef[];
  phoneSections?: ImageRef[];
  /** The page's HTML after scripts ran: used in place of the fetched HTML, which a client-rendered site leaves almost empty. */
  renderedHtml?: string;
  perf?: { fcpMs?: number; lcpMs?: number; loadMs?: number; transferBytes?: number; source: string };
  /** At phone width: the page's scroll width against the screen's. */
  phoneLayout?: { viewportWidth: number; scrollWidth: number };
  /** Text contrast measured from rendered pixels. */
  contrast?: { measured: number; failing: { text: string; ratio: number; need: number }[] };
  /** How far down the first project starts, in screens. */
  firstProjectScreens?: { desktop?: number; phone?: number };
  /** What went wrong while the page loaded in a browser: console errors and requests that failed or answered 4xx/5xx. */
  pageErrors?: { console: string[]; failedRequests: { url: string; status: number | null }[] };
  /**
   * What is visible above the fold at desktop width: the largest type size
   * the person's full name and first name are set in (null when not there),
   * and every link and button, with whether it is drawn as a button (filled
   * or outlined) rather than as plain text.
   */
  firstScreen?: { fullNamePx: number | null; firstNamePx: number | null; actions: { text: string; href: string; button: boolean }[] };
  /**
   * The page's words as a visitor sees them. `text`: on screen at desktop
   * width, top to bottom. `phoneOnly`: on screen at phone width alone.
   * `aside`: a click or a swipe away (the next slide, a folded panel).
   * `hidden`: in the page's code but on neither screen (text for screen
   * readers, a line a script shows to some visitors only).
   */
  words?: { text: string; phoneOnly: string[]; aside: string[]; hidden: string[] };
};

/** Another site of the same person (a second domain): read for its text, links and first screen, not scored on its own. */
export type ExtraSite = { url: string; capture?: Pick<SiteCapture, "desktopTop" | "renderedHtml"> };

export type PhotoInput = {
  image: ImageRef;
  /** Where people meet this picture: "GitHub avatar", "site hero", "share card". */
  shownOn: string[];
  /** The person handed us this one as their real photo. */
  uploaded?: boolean;
  /**
   * Found on the person's site by the browser capture (pictures.mjs), from
   * layout alone: it may not be a picture of a person at all. The photo stage
   * keeps it only when the model sees one person in it.
   */
  found?: boolean;
  /** The size of the site's own file, when `image` is the picture as the page draws it (its filter, its crop) and so has another size. */
  fileSize?: { width: number; height: number };
};

export type LinkedInInput = {
  profileUrl?: string;
  /** Text of LinkedIn's "Save to PDF", or pasted profile text. */
  text?: string;
  /** Files from LinkedIn's "Get a copy of your data" export, as text. */
  export?: { profile?: string; positions?: string; skills?: string; education?: string };
  /** Phone screenshots of the profile (top card, About, Featured...). */
  screenshots?: ImageRef[];
};

export type ResumeInput = {
  /** The file's bytes (a PDF, or plain text). Only our own code reads it: the model is given the text. */
  pdf?: Uint8Array;
  /** The text already read out of the file, when it was: used as it is. */
  text?: string;
  /** A resume was uploaded that no text could be read from, so there is something to say about it even without `text`. */
  uploaded?: boolean;
  targetRoles?: string[];
};

/** A top-ranked person in the same field, for "what peers do instead". */
export type PeerInput = {
  name: string;
  url: string;
  rank?: number;
  tier?: string;
  /** Their first screen. */
  desktopTop?: ImageRef;
  githubLogin?: string;
};

export type AuditInput = {
  subject: { name?: string; goal?: Goal; field?: string; oneLine?: string };
  site?: { url: string; capture?: SiteCapture; also?: ExtraSite[] };
  github?: { login: string; screenshots?: ImageRef[] };
  photos?: PhotoInput[];
  linkedin?: LinkedInInput;
  resume?: ResumeInput;
  peers?: PeerInput[];
};

// ---------------------------------------------------------------- stages

/** The audit runs one stage at a time; each can be its own request or job. */
export type StageId = SurfaceId | "critic";

/** A finding before the critic and the score have seen it. */
export type FindingDraft = Omit<Finding, "expectedGain" | "overallGain"> & {
  /** Other findings about the same thing that this one stands for (merge.mjs), for the second pass to work in. Not part of the result. */
  absorbed?: Pick<Finding, "id" | "title" | "fix" | "copyText">[];
};

/** One whole text a stage read, without contact details. `where` names it for the person: "your site", "README of engine". */
export type ReadText = {
  where: string;
  text: string;
  /** In the page's code but on no screen: true for what a script or a style hides (a closed panel, a line only some visitors get). */
  hidden?: boolean;
};

/** A link code asked for, and what came back: "ok", "blocked" (a bot wall: unsure) or "broken". Status null is no answer. */
export type TriedLink = { url: string; status: number | null; verdict: string };

/** What one surface's stage leaves behind. */
export type SurfaceDraft = {
  id: SurfaceId;
  status: "read" | "failed";
  source: string;
  summary: string;
  checks: Check[];
  findings: FindingDraft[];
  /** Facts the "together" pass compares across surfaces (names, employers, one-liners, links). */
  facts: Record<string, unknown>;
  /** Text the model was shown, which quotes are checked against. */
  corpus: string[];
  /** Ids of the images the model was shown. */
  imageIds: string[];
  caveats: string[];
  /** Everything the stage read, whole, and the links it tried: for code to look things up in, never sent to the model as it is (reading.mjs). */
  reading?: { texts: ReadText[]; links: TriedLink[] };
  potentialScore?: number | null;
  advice?: string[];
  error?: string;
};

/**
 * Everything the audit knows so far. Plain JSON: store it between stages
 * (a database row, a Workflow step result) and hand it back to runStage.
 */
export type AuditState = {
  version: number;
  startedAt: string;
  done: StageId[];
  surfaces: Partial<Record<SurfaceId, SurfaceDraft>>;
  /** What the critic stage decided; null until it has run. `ran` false means it failed and every finding was kept unreviewed. */
  critic: {
    ran: boolean;
    headline: string;
    decisions: {
      id: string;
      decision: "keep" | "rewrite" | "remove";
      reason: AuditResult["critic"]["removed"][number]["reason"];
      note: string;
      rewrite: { title: string; whyItMatters: string; fix: string; copyText: string | null } | null;
    }[];
    caveats: string[];
    /** Links the findings name that no stage had tried, tried before the second pass read them. */
    links?: TriedLink[];
  } | null;
  steps: ProgressStep[];
  calls: AiCallLog[];
};

/** A safe fetch for addresses a stranger gave us (lib/safefetch.ts safeFetch has this shape). */
export type SiteFetcher = (url: string, init: { method?: string; timeoutMs: number }) => Promise<{ res: Response; finalUrl: string } | null>;

/** One structured question for the model (ai.mjs). */
export type JudgeRequest = {
  stage: string;
  system: string;
  /** Text and images, in the order the model should read them. Never a document: its text would not be cleaned of contact details. */
  parts: ({ type: "text"; text: string } | { type: "image"; image: ImageRef })[];
  /** JSON Schema of the answer (schema.mjs). */
  schema: Record<string, unknown>;
  /** Dollars this audit may still spend: a question is only asked when the most it can cost fits (run.mjs sets it). */
  roomUsd?: number;
  /** An account's audit: asked before, and told after, every single request (job.mjs sets it). */
  spend?: SpendGate;
};

/** The permission a request needs (budget.mjs spendGate; "switched_off" is job.mjs's). */
export type SpendGate = {
  hold: (usd: number, options?: { spare?: boolean }) => Promise<"held" | "audit_limit" | "day_limit" | "ended" | "switched_off">;
  settle: (held: number, usd: number) => Promise<void>;
};

export type AuditAi = {
  model: string;
  /** Asks, validates the answer against the schema, and logs the call. Throws PresenceAiError. */
  judge: (req: JudgeRequest) => Promise<unknown>;
  /** Every call so far. */
  calls: AiCallLog[];
};

export type AuditDeps = {
  ai: AuditAi;
  /** For addresses the person gave us. On the Worker: lib/grader/quick.ts publicFetcher. */
  fetcher: SiteFetcher;
  /** For api.github.com. */
  fetchImpl?: typeof fetch;
  githubToken?: string;
  now?: () => Date;
  onProgress?: (step: ProgressStep) => void;
  /** Where a failed stage's real error goes (default: one JSON line on the console). Never given any of the person's text. */
  log?: (event: string, data: Record<string, unknown>) => void;
};
