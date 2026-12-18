// The Work card's shared shapes: the session record the plugin writes, `work.state`'s answer and the
// strings every client draws. Pure and dependency-free so the plugin, its TUI part, Hoorse's protocol
// package and the app all import one copy (`hoorse-oc-plugin/work`, re-exported as
// `@hoorse/protocol/work`). Contract: ~/.local/state/hoorse/work-card/INTERFACES.md

/** The session metadata key that holds the record. Separate from `opencode-improved` so an older plugin keeps it. */
export const WORK_KEY = "opencode-improved.work";

export const WORK_LIMITS = {
  links: 50,
  needs: 20,
  resolved: 50,
  title: 120,
  detail: 1000,
} as const;

/** The nested-repository scan `work.state` and the daemon's `git.repos` both use. */
export const REPO_SCAN = {
  maxDepth: 2,
  maxRepos: 64,
  /** Upper bound on the directories a scan reads, so a huge folder costs no more than this. */
  maxVisited: 2000,
  /** Folders skipped by name; any name starting with "." is skipped too. */
  skip: ["node_modules"],
  discoveryCacheMs: 5 * 60_000,
  statusCacheMs: 15_000,
} as const;

/** How long `work.state` serves a link or pull request from its cache. */
export const LINK_CACHE_MS = 60_000;

// ---- watches ----

/** What a watch reports on. A pull request takes all five; an issue only `comment` and `close`. */
export const WATCH_EVENTS = ["checks", "review", "comment", "merge", "close"] as const;
export type WatchEvent = (typeof WATCH_EVENTS)[number];

export const ISSUE_WATCH_EVENTS: readonly WatchEvent[] = ["comment", "close"];

/** The events a link of this kind can watch. */
export function watchEventsFor(kind: LinkKind): readonly WatchEvent[] {
  return kind === "issue" ? ISSUE_WATCH_EVENTS : WATCH_EVENTS;
}

export const WATCH = {
  /** How often the poller reads every watched ref of the process. */
  pollMs: 60_000,
  /** At most one message per watched ref in this window; events inside it are held and sent as one. */
  minGapMs: 5 * 60_000,
  /** Watched refs one session can hold, and all sessions of a host (one plugin storage) can hold together. */
  perSession: 10,
  total: 100,
  /** `metadata.source` of the message a watch sends into a session. */
  source: "opencode-improved.watch",
} as const;

// ---- the record ----

export type LinkKind = "issue" | "pr";

export interface WorkLink {
  /** Always fully qualified and canonical: `owner/repo#123`. */
  ref: string;
  kind: LinkKind;
  /** The ref of the link this one nests under. */
  parent?: string;
  /** The title at link time; shown when live state is missing. */
  title: string;
  /** Epoch ms. */
  added: number;
  /** The `edit_work_items` call that added it. */
  messageID?: string;
  callID?: string;
  /** The agent that linked it (`Build`). */
  agent?: string;
  /** Events the plugin watches this ref for and reports into the session; absent or empty when unwatched. */
  watch?: WatchEvent[];
}

export interface WorkNeed {
  /** `need_` + a random suffix. */
  id: string;
  title: string;
  detail?: string;
  /** The `needs_user` call: where Hoorse scrolls to. */
  messageID: string;
  callID: string;
  /** Epoch ms. */
  created: number;
  /** The agent that raised it. */
  agent?: string;
}

/** Who resolved a need: the user (the app's or the TUI's dismiss or answer) or the agent (`needs_user_done`). */
export type NeedResolver = "user" | "agent";

/** A need that left `needs`, and who resolved it, so every device can say so. */
export interface WorkResolved {
  id: string;
  by: NeedResolver;
}

export interface WorkRecord {
  v: 1;
  sessionID: string;
  rev: number;
  links: WorkLink[];
  needs: WorkNeed[];
  /**
   * The newest WORK_LIMITS.resolved needs that were resolved, oldest first. Absent until one is, and
   * from a plugin that predates it: an older reader ignores it, and a record an older plugin rewrites drops it.
   */
  resolved?: WorkResolved[];
}

/** The ops the plugin's writer applies. Only `needs.resolve` is admitted over `annotations.apply`. */
export type WorkOp =
  /** `link.watch` absent leaves an existing link's watch as it is; `[]` clears it. */
  | { op: "work.link"; link: Omit<WorkLink, "added"> }
  | { op: "work.unlink"; ref: string }
  /** Sets a linked ref's exact watch set; the poller clears it with `[]` when the ref merges or closes. */
  | { op: "work.watch"; ref: string; watch: WatchEvent[] }
  | { op: "needs.add"; need: Omit<WorkNeed, "created"> }
  /** `by` absent is the agent's resolve; the `annotations.apply` handler sets `"user"`. */
  | { op: "needs.resolve"; id: string; by?: NeedResolver };

export const EMPTY_WORK = Object.freeze({ links: [], needs: [] }) as {
  readonly links: readonly WorkLink[];
  readonly needs: readonly WorkNeed[];
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
const str = (value: unknown): value is string => typeof value === "string" && value.length > 0;

/** The valid, unique events of a stored watch, in WATCH_EVENTS order; undefined when none remain. */
function watchOf(value: unknown, kind: LinkKind): WatchEvent[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const allowed = watchEventsFor(kind);
  const events = WATCH_EVENTS.filter((event) => allowed.includes(event) && value.includes(event));
  return events.length ? events : undefined;
}

function link(value: unknown): WorkLink | undefined {
  if (!isObject(value) || !str(value.ref) || !str(value.title)) return undefined;
  if (value.kind !== "issue" && value.kind !== "pr") return undefined;
  if (typeof value.added !== "number") return undefined;
  const watch = watchOf(value.watch, value.kind);
  return {
    ref: value.ref,
    kind: value.kind,
    title: value.title,
    added: value.added,
    ...(str(value.parent) ? { parent: value.parent } : {}),
    ...(str(value.messageID) ? { messageID: value.messageID } : {}),
    ...(str(value.callID) ? { callID: value.callID } : {}),
    ...(str(value.agent) ? { agent: value.agent } : {}),
    ...(watch ? { watch } : {}),
  };
}

function need(value: unknown): WorkNeed | undefined {
  if (!isObject(value) || !str(value.id) || !str(value.title)) return undefined;
  if (!str(value.messageID) || !str(value.callID) || typeof value.created !== "number")
    return undefined;
  return {
    id: value.id,
    title: value.title,
    messageID: value.messageID,
    callID: value.callID,
    created: value.created,
    ...(str(value.detail) ? { detail: value.detail } : {}),
    ...(str(value.agent) ? { agent: value.agent } : {}),
  };
}

function resolvedEntry(value: unknown): WorkResolved | undefined {
  if (!isObject(value) || !str(value.id)) return undefined;
  if (value.by !== "user" && value.by !== "agent") return undefined;
  return { id: value.id, by: value.by };
}

/**
 * The session's own record, or null. A record copied from a parent or a fork names another owner
 * and reads as none. Entries that don't parse are dropped one by one, so one bad entry hides only itself.
 */
export function readWork(session: {
  id: string;
  metadata?: Readonly<Record<string, unknown>> | null;
}): WorkRecord | null {
  const value = session.metadata?.[WORK_KEY];
  if (!isObject(value) || value.v !== 1 || value.sessionID !== session.id) return null;
  const rev = value.rev;
  if (typeof rev !== "number" || !Number.isInteger(rev) || rev < 0) return null;
  const links = Array.isArray(value.links) ? value.links.flatMap((entry) => link(entry) ?? []) : [];
  const needs = Array.isArray(value.needs) ? value.needs.flatMap((entry) => need(entry) ?? []) : [];
  const resolved = Array.isArray(value.resolved)
    ? value.resolved.flatMap((entry) => resolvedEntry(entry) ?? []).slice(-WORK_LIMITS.resolved)
    : [];
  return {
    v: 1,
    sessionID: session.id,
    rev,
    links,
    needs,
    ...(resolved.length ? { resolved } : {}),
  };
}

// ---- live state (`work.state`) ----

export type GhStatus = "ok" | "missing" | "signed-out";
export type LinkStateName = "open" | "draft" | "merged" | "closed";
export type ChecksState = "pass" | "fail" | "pending";
export type ReviewState = "approved" | "changes" | "required" | "none";
export type MergeState =
  | "ready"
  | "checks"
  | "review"
  | "conflicts"
  | "behind"
  | "draft"
  | "unknown";

export interface ChecksSummary {
  passed: number;
  total: number;
  state: ChecksState;
  /** Names of failed checks, at most 3. */
  failed?: string[];
  /** How many checks failed (the names above are capped at 3); absent from an older plugin. */
  failing?: number;
}

/** A pull request or issue's place on a GitHub Projects (v2) board: the item's Status field. */
export interface ProjectStatus {
  /** The Status option, e.g. "Ready for review". */
  status: string;
  /** The board's title; absent when GitHub gave none. */
  title?: string;
  /** The option's colour name (GRAY … PURPLE); the Work card colours the Status with it. */
  color?: string;
}

export interface LinkState {
  title: string;
  state: LinkStateName;
  url: string;
  checks?: ChecksSummary;
  review?: ReviewState;
  merge?: MergeState;
  /** A pull request's base: the ref of another linked pull request when its branch is one, else the branch name. */
  base?: string;
  /** A pull request's head branch. */
  head?: string;
  /**
   * The Status of the item's first project board that has one. Absent when the item is on no board, the
   * board has no Status, or the token lacks `read:project` (`gh auth refresh -s read:project`).
   */
  project?: ProjectStatus;
  /** Epoch ms the value was read from GitHub. */
  fetched: number;
  /** The last read failed; the value is the previous one. */
  stale: boolean;
}

export interface BranchPr {
  ref: string;
  number: number;
  state: LinkStateName;
  url: string;
  /** The pull request's title, cut to WORK_LIMITS.title characters; absent when GitHub gave none. */
  title?: string;
  checks?: ChecksSummary;
}

/** Lines added and removed. */
export interface LineTotal {
  added: number;
  removed: number;
}

/** Worktrees a checkout lists at most; its `worktrees` count may be larger. */
export const WORKTREE_LIST_MAX = 16;
/** Worktrees a client shows before it folds the rest behind "N more". */
export const WORKTREE_COLLAPSED = 3;

/** One of a repository's other worktrees: where it is, its branch, and whether it has work. */
export interface LinkedWorktree {
  /** Absolute path. */
  path: string;
  /** The folder's name. */
  name: string;
  /** null while detached. */
  branch: string | null;
  /** Unpushed commits; 0 when it has no upstream or was not read. */
  ahead: number;
  /** Uncommitted files (tracked changes and untracked); 0 when clean or not read. */
  files: number;
  /**
   * The rest of a full row, for the worktrees with work of a checkout nested in a work tree (the first 8):
   * commits behind its upstream, the uncommitted lines, and the branch's pull request (null when it has none or is
   * detached, absent when unknown). Absent from the other worktrees and from an older plugin.
   */
  behind?: number;
  added?: number;
  removed?: number;
  /** Its branch's total change since the default branch, as the checkout's `total`. */
  total?: LineTotal;
  pr?: BranchPr | null;
}

/** A checkout listed under "N more": no changes, no unpushed commits, no linked repository. */
export interface OtherCheckout {
  path: string;
  name: string;
  rel: string;
  branch: string | null;
  /** Linked worktrees folded into this repository. Absent from an older plugin and when there are none. */
  worktrees?: number;
}

export interface CheckoutState {
  /** Absolute path. */
  path: string;
  /** The folder's name. */
  name: string;
  /** Path relative to the session's folder; "." for the folder itself. */
  rel: string;
  /** null while detached. */
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  /** Uncommitted files (tracked changes and untracked) and their line counts. */
  files: number;
  added: number;
  removed: number;
  /**
   * The branch's total change since its merge base with the default branch (commits, uncommitted
   * and untracked lines): the number the composer's diff pill shows. Absent when it equals the
   * uncommitted lines (no commits since the base), is empty, or the base is unknown, and from an
   * older plugin.
   */
  total?: LineTotal;
  /**
   * The pull request the session linked for this repository and branch; absent when it linked none
   * (older plugins send null, meaning the same). Nothing looks a branch's pull request up.
   */
  pr?: BranchPr | null;
  /** `owner/repo` of the origin remote when it is on GitHub. */
  remote?: string;
  /**
   * The repository's other worktrees (linked worktrees folded into it, or, for the session's own
   * worktree, its main working tree and siblings): how many. Absent from an older plugin and when there are none.
   */
  worktrees?: number;
  /** Up to WORKTREE_LIST_MAX of them: the ones with uncommitted files or unpushed commits first, then the most recently used. */
  worktreeList?: LinkedWorktree[];
}

export type RepoState =
  | { kind: "tree"; checkout: CheckoutState }
  | {
      kind: "checkouts";
      /** The session folder's name (the section's "in rendair"). */
      root: string;
      /** Checkouts that match a linked repository or have changes or unpushed commits, busiest first. */
      shown: CheckoutState[];
      /** The rest, drawn when "N more" unfolds. */
      others: OtherCheckout[];
    };

export interface WorkStateRequest {
  sessionID: string;
}

export interface WorkStateResponse {
  /** By `WorkLink.ref`. A ref gh couldn't read is absent. */
  links: Record<string, LinkState>;
  repo: RepoState | null;
  gh: GhStatus;
}

// ---- strings every client draws ----

/** "1 worktree" / "3 worktrees"; "3 other worktrees" for the session's own repository. */
export function worktreesLabel(count: number, other = false): string {
  return `${count} ${other ? "other " : ""}${count === 1 ? "worktree" : "worktrees"}`;
}

/** What a worktree has: "3 files · ↑2", "↑1" or "1 file"; empty when it has nothing. */
export function worktreeMarks(worktree: Pick<LinkedWorktree, "ahead" | "files">): string {
  const parts: string[] = [];
  if (worktree.files > 0)
    parts.push(`${worktree.files} ${worktree.files === 1 ? "file" : "files"}`);
  if (worktree.ahead > 0) parts.push(`↑${worktree.ahead}`);
  return parts.join(" · ");
}

export const REVIEW_LABEL: Record<ReviewState, string> = {
  approved: "Approved",
  changes: "Changes requested",
  required: "Review required",
  none: "Not requested",
};

export const MERGE_LABEL: Record<MergeState, string> = {
  ready: "Ready to merge",
  checks: "Blocked by a check",
  review: "Needs a review",
  conflicts: "Has conflicts",
  behind: "Behind the base",
  draft: "Draft",
  unknown: "Unknown",
};

export const GH_NOTE: Record<Exclude<GhStatus, "ok">, string> = {
  missing: "gh isn't installed on this host",
  "signed-out": "gh isn't signed in on this host",
};

/** `9/9`, or null while a link has no checks. */
export function checksLabel(checks: ChecksSummary | undefined): string | null {
  return checks && checks.total > 0 ? `${checks.passed}/${checks.total}` : null;
}

/** `#123` for a ref in the same repository as `relativeTo`, else `owner/repo#123`. */
export function shortRef(ref: string, relativeTo?: string): string {
  const at = ref.lastIndexOf("#");
  if (at < 0) return ref;
  const repo = ref.slice(0, at);
  const other = relativeTo?.slice(0, Math.max(0, relativeTo.lastIndexOf("#")));
  return other && repo.toLowerCase() === other.toLowerCase() ? ref.slice(at) : ref;
}

/** What is left of a title once references and punctuation go: empty when it names nothing. */
function hasWords(text: string): boolean {
  return (
    text
      .replace(/(?:[\w.-]+\/[\w.-]+)?#\d+/g, "")
      .replace(/[\s()[\]{}<>:;,.\-–—·|/\\"'`]+/g, "") !== ""
  );
}

/**
 * A nested link's title without the part it shares with its parent's: the parent's whole title (or
 * its leading words, at least two) and the separator after it. The title itself when nothing is shared,
 * nothing would be left, or only a reference is ("(#691)": a pull request titled after its issue).
 */
export function trimSharedPrefix(parentTitle: string, title: string): string {
  const parent = parentTitle.trim().split(/\s+/);
  const words = title.trim().split(/\s+/);
  let shared = 0;
  while (
    shared < parent.length &&
    shared < words.length &&
    parent[shared]!.toLowerCase() === words[shared]!.toLowerCase()
  )
    shared++;
  if (shared < Math.min(2, parent.length)) return title;
  const rest = words
    .slice(shared)
    .join(" ")
    .replace(/^[\s:\-–—·|/]+/, "");
  return hasWords(rest) ? rest[0]!.toUpperCase() + rest.slice(1) : title;
}

// The composer's `#` shortcut: `work.search` and `work.resolve`.
export * from "./search-shared.js";
