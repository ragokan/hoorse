// The Board's shared shapes: every board.* RPC's input and answer, and the sources the plugin stores. Pure and
// dependency-free like work/shared.ts, so the plugin, Hoorse's protocol package and the app import one copy
// (`hoorse-oc-plugin/board`, re-exported as `@hoorse/protocol/board`). Plan: ~/.local/state/hoorse/board/PLAN.md §1.3
import type {
  ChecksSummary,
  GhStatus,
  LinkKind,
  LinkStateName,
  MergeState,
  ProjectStatus,
  ReviewState,
} from "../work/shared.js";
export type { GhStatus };

export const BOARD = {
  pollMs: 60_000,
  cacheMs: 55_000,
  navPollMs: 300_000,
  searchFirst: 50,
  projectPage: 100,
  projectMaxItems: 1000,
  columnFirst: 50,
  commentsLast: 30,
  bodyMaxBytes: 64 * 1024,
  checksFirst: 100,
  maxFolders: 64,
} as const;

/** A GitHub issue or pull request as the Board shows it. `ref` is canonical `owner/repo#123`. */
export interface BoardItem {
  ref: string;
  kind: LinkKind;
  number: number;
  repo: string;
  title: string;
  url: string;
  state: LinkStateName;
  author?: string;
  assignees: string[];
  labels: string[];
  comments: number;
  /** Epoch ms. */ updated: number;
  /** mergedAt for a merged PR, else closedAt. */ closed?: number;
  checks?: ChecksSummary;
  review?: ReviewState;
  merge?: MergeState;
  added?: number;
  removed?: number;
  /** Pending review requests: user logins and team slugs, at most 5. */ requested?: string[];
  /** The viewer's latest review on this PR. */ viewerReview?: "approved" | "changes" | "commented";
  /** Unresolved review threads on a PR. */ unresolved?: number;
  /** PR: the issues it closes (refs, ≤3). */ closes?: string[];
  /** Issue: the PRs that close it (≤3), with their summaries. */ closedBy?: BoardPrRef[];
  project?: ProjectStatus;
}
export interface BoardPrRef {
  ref: string;
  state: LinkStateName;
  checks?: ChecksSummary;
  review?: ReviewState;
  author?: string;
}

export type MineGroup = "needs" | "waiting" | "approved" | "shipped";
export type MineReason =
  | "review-requested"
  | "changes-requested"
  | "checks-failing"
  | "unresolved"
  | "ready"
  | "assigned" // needs
  | "checks-running"
  | "draft"
  | "waits-on"
  | "in-review" // waiting
  | "approved-by-you" // approved
  | "merged"
  | "done"; // shipped
export interface MineEntry {
  item: BoardItem;
  group: MineGroup;
  reason: MineReason;
  /** waits-on: the ref of the open PR that closes this issue. */ waitsOn?: string;
  /** shipped: a merged PR nested under the shipped issue it closes. */ parent?: string;
}
export interface BoardMineRequest {
  /** The device's local midnight, epoch ms ("Shipped today"). */ since: number;
}
export interface BoardMineResponse {
  gh: GhStatus;
  login: string | null;
  fetched: number;
  stale: boolean;
  entries: MineEntry[];
  /** Distinct repositories among entries. */ repos: number;
  error?: string;
}

export interface BoardColumn {
  /** Status option id; null = "No Status". */ option: string | null;
  name: string;
  color?: string;
  count: number;
  mine: number;
}
export interface BoardDraft {
  kind: "draft";
  title: string;
  updated: number;
  assignees: string[];
}
export interface BoardProjectItem {
  /** ProjectV2Item id. */ id: string;
  option: string | null;
  item: BoardItem | BoardDraft;
}
export interface BoardProjectInfo {
  id: string;
  owner: string;
  number: number;
  title: string;
  url: string;
  /** The Status field's id; null when the project has none (then one "No Status" column). */ statusField:
    | string
    | null;
  /** ProjectV2.viewerCanUpdate. */ canWrite: boolean;
}
export interface BoardProjectRequest {
  /** "owner/projects/N". */ project: string;
  /** A column (option id, or "" for No Status) returned whole, up to projectMaxItems. */ expand?: string;
}
export interface BoardProjectResponse {
  gh: GhStatus;
  login: string | null;
  fetched: number;
  stale: boolean;
  scope: "ok" | "missing";
  project: BoardProjectInfo | null;
  columns: BoardColumn[];
  /** Per column the newest `columnFirst` by updated (all of `expand`). */ items: BoardProjectItem[];
  total: number;
  truncated: boolean;
  error?: string;
}

export interface BoardComment {
  author: string;
  bot: boolean;
  body: string;
  created: number;
  url: string;
}
export interface BoardCheck {
  name: string;
  state: "pass" | "fail" | "pending" | "skipped";
  seconds?: number;
  url?: string;
}
export interface BoardReview {
  author: string;
  bot: boolean;
  state: "approved" | "changes" | "commented" | "dismissed";
  submitted: number;
}
export interface BoardItemProject {
  projectId: string;
  itemId: string;
  title: string;
  url: string;
  statusField: string | null;
  option: string | null;
  options: { id: string; name: string; color?: string }[];
  canWrite: boolean;
}
export interface BoardPull {
  item: BoardItem;
  head?: string;
  base?: string;
  files?: number;
  checkRuns: BoardCheck[];
  reviews: BoardReview[];
}
export interface BoardItemDetail extends BoardItem {
  /** GraphQL node id (writes). */ id: string;
  body: string;
  bodyClipped: boolean;
  /** The newest `commentsLast` comments, oldest first. */ thread: BoardComment[];
  projects: BoardItemProject[];
  subscription: "subscribed" | "unsubscribed" | "ignored" | null;
  canSubscribe: boolean;
  /** viewerCanUpdate: Assign to me needs it. */ canUpdate: boolean;
  /** A PR's own detail; for an issue, its first open (else newest) closing PR's. */ pull?: BoardPull;
}
export interface BoardItemRequest {
  ref: string;
}
export interface BoardItemResponse {
  gh: GhStatus;
  login: string | null;
  fetched: number;
  item: BoardItemDetail | null;
  error?: string;
}

export interface BoardFoldersRequest {
  folders: string[];
}
export interface BoardFoldersResponse {
  gh: GhStatus;
  /** folder → lower-cased owner/repo list, work tree first, then nested checkouts. */ repos: Record<
    string,
    string[]
  >;
}

/** The Board's sources, stored on the host (plugin storage `board/sources/v1`), so every device sees the same Board. */
export interface BoardSources {
  v: 1;
  rev: number;
  /** The one GitHub project the Project view shows, "owner/projects/N"; null when none is saved. */ project:
    | string
    | null;
  mine: { assigned: boolean; authored: boolean; reviews: boolean };
}
export type BoardSourcesInput = Pick<BoardSources, "project" | "mine">;
export const DEFAULT_BOARD_SOURCES: BoardSources = {
  v: 1,
  rev: 0,
  project: null,
  mine: { assigned: true, authored: true, reviews: true },
};
/** `board.sources.get`'s and `board.sources.set`'s answer. */
export interface BoardSourcesResponse extends BoardSources {
  /**
   * With no saved `project`: the project the viewer's open assigned or authored items are on most often ("owner/projects/N"),
   * which the Project view shows and the Sources sheet marks "suggested" until it's saved. Null when a project is saved, or
   * none is found.
   */
  suggested: string | null;
}
/** `board.sources.set`'s input: refused `stale_rev` when `rev` isn't the stored one. */
export interface BoardSourcesSetRequest {
  sources: BoardSourcesInput;
  rev: number;
}

export interface BoardStatusSet {
  projectId: string;
  itemId: string;
  fieldId: string;
  optionId: string;
}
export interface BoardAssign {
  ref: string;
}
export interface BoardSubscribe {
  ref: string;
  on: boolean;
}
export interface BoardLink {
  sessionID: string;
  ref: string;
  kind: LinkKind;
  title: string;
}
export interface BoardWriteResult {
  ok: true;
}
