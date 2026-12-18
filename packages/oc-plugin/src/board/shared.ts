// The Board's shared shapes: every board.* RPC's input and answer, and the sources the plugin stores. Pure and
// dependency-free like work/shared.ts, so the plugin, Hoorse's protocol package and the app import one copy
// (`hoorse-oc-plugin/board`, re-exported as `@hoorse/protocol/board`). Plans: ~/.local/state/hoorse/board/PLAN.md §1.3,
// PLAN-v2.md §1.3 (the v2 additions, all optional or new).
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
  /** At most this many owners limit the Board (the settings file's owners; `boardOwnerAllowed`). */
  ownersMax: 10,
  projectPage: 100,
  projectMaxItems: 1000,
  columnFirst: 50,
  commentsLast: 30,
  bodyMaxBytes: 64 * 1024,
  checksFirst: 100,
  maxFolders: 64,
  refsMax: 100,
  refsPerCall: 25,
  maxRepos: 8,
  pullsFirst: 50,
  reposPerCall: 3,
  avatarSize: 64,
  avatarsMax: 50,
  avatarMaxBytes: 64 * 1024,
  pullBodyMaxBytes: 4 * 1024,
  /** The background refresh (opt-in per host, §1.18): a pass this long after the last one ends, the first this long after start. */
  refreshMs: 300_000,
  refreshFirstMs: 30_000,
  /** A reading read this recently (by a view's poll or an earlier pass) is not read again. */
  refreshSkipMs: 240_000,
  /** A reading no device asked for this long is no longer refreshed. */
  refreshAskedMs: 7 * 86_400_000,
  /** The longest the refresh waits after a failure or a rate limit. */
  refreshBackoffMaxMs: 3_600_000,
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
  /** Pending review requests: user logins and teams as "org/team", at most 5. */ requested?: string[];
  /** The viewer's latest review on this PR. */ viewerReview?: "approved" | "changes" | "commented";
  /** Unresolved review threads on a PR. */ unresolved?: number;
  /** PR: the issues it closes (refs, ≤3). */ closes?: string[];
  /** Issue: the PRs that close it (≤3), with their summaries. */ closedBy?: BoardPrRef[];
  project?: ProjectStatus;
  /** Each reviewer's latest review (≤10), newest last: the Today rail's "reviewed #702". */ reviews?: BoardReview[];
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
  /** Only the items that pass (v2 plugins; the app sends it only after an answer carried `facets`). */ filter?: BoardFilter;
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
  /** Labels and assignees over the whole reading, unfiltered (v2 plugins; the app sends `filter` only after seeing it). */ facets?: BoardFacets;
  /** With a filter: the items that pass. Columns' count and mine, and `items`, then count only those. `total` stays unfiltered. */ matched?: number;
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
  /** The PR's description clipped at pullBodyMaxBytes, only on an issue's closing PR: the issue page's "From the PR". */ body?: string;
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

/**
 * Whether an item in `repo` ("owner/name", or a project's "owner/projects/N") shows on the Board: when no owners are
 * set, when there is no repository (a draft), or when the repository's owner (before the first "/", any case) is
 * listed. One rule for the plugin and the app.
 */
export function boardOwnerAllowed(
  owners: readonly string[] | undefined,
  repo: string | null | undefined,
): boolean {
  if (owners === undefined || owners.length === 0 || repo === null || repo === undefined)
    return true;
  const slash = repo.indexOf("/");
  const owner = (slash < 0 ? repo : repo.slice(0, slash)).toLowerCase();
  return owners.some((listed) => listed.toLowerCase() === owner);
}

/** The search qualifiers that limit a GitHub search to the owners: " user:a user:b", or "" when none are set. */
export function boardOwnerQualifier(owners: readonly string[] | undefined): string {
  return (owners ?? []).map((owner) => ` user:${owner}`).join("");
}

/** The Board's sources, stored on the host (plugin storage `board/sources/v1`), so every device sees the same Board. */
export interface BoardSources {
  v: 1;
  rev: number;
  /** The one GitHub project the Project view shows, "owner/projects/N"; null when none is saved. */ project:
    | string
    | null;
  mine: { assigned: boolean; authored: boolean; reviews: boolean };
  /**
   * The Pull requests view's repositories, at most maxRepos. Null: not chosen, derived. Absent in an older plugin's
   * answer. Stored under the same v: 1 key; an older plugin reads past it and drops it on its next write.
   */
  repos?: BoardRepoSource[] | null;
}
export type BoardSourcesInput = Pick<BoardSources, "project" | "mine"> & {
  /** Omitted: keep the stored value. */ repos?: BoardRepoSource[] | null;
};
export const DEFAULT_BOARD_SOURCES: BoardSources = {
  v: 1,
  rev: 0,
  project: null,
  mine: { assigned: true, authored: true, reviews: true },
  repos: null,
};
/** `board.sources.get`'s and `board.sources.set`'s answer. */
export interface BoardSourcesResponse extends BoardSources {
  /**
   * The GitHub owners (users or organizations) the host limits the Board to, lower-cased, from its settings file. Only
   * their items are read: `boardOwnerAllowed`. Absent when none are set, and from an older plugin.
   */
  owners?: string[];
  /**
   * With no saved `project`: the project the viewer's open assigned or authored items are on most often ("owner/projects/N"),
   * which the Project view shows and the Sources sheet marks "suggested" until it's saved. Null when a project is saved, or
   * none is found.
   */
  suggested: string | null;
  /** True while this host's plugin keeps the Board's readings fresh in the background (its `boardRefresh` option); absent otherwise. */
  refresh?: boolean;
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

// ---- v2 (PLAN-v2.md §1.3) ----

/** Search and the Label/Assignee filters: an item passes when it matches every part given. */
export interface BoardFilter {
  /** Words, case-insensitive; each must appear in the title, repository, `#number`, a label, the author or an assignee. A word "#123" matches the number only. */
  text?: string;
  /** Any of these label names (case-insensitive). */
  labels?: string[];
  /** Any of these logins (case-insensitive); "@none" matches an item with no assignee. */
  assignees?: string[];
}
export interface BoardFacet {
  value: string;
  count: number;
}
export interface BoardFacets {
  labels: BoardFacet[];
  assignees: BoardFacet[];
}

/** The assignee facet and filter value for an item with no assignee. */
export const NO_ASSIGNEE = "@none";

const lower = (values: readonly string[] | undefined): string[] =>
  (values ?? []).map((value) => value.toLowerCase());

/** The one matching rule, used by the plugin (Project) and the app (everything else). An empty part matches all. */
export function boardItemMatches(item: BoardItem | BoardDraft, filter: BoardFilter): boolean {
  const assignees = lower(item.assignees);
  const draft = item.kind === "draft";
  const labels = draft ? [] : lower(item.labels);
  const wanted = (values: readonly string[] | undefined) => lower(values).filter(Boolean);
  const wantLabels = wanted(filter.labels);
  if (wantLabels.length && !wantLabels.some((label) => labels.includes(label))) return false;
  const wantAssignees = wanted(filter.assignees);
  if (
    wantAssignees.length &&
    !wantAssignees.some((login) =>
      login === NO_ASSIGNEE ? assignees.length === 0 : assignees.includes(login),
    )
  )
    return false;
  const words = (filter.text ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const fields = draft
    ? [item.title.toLowerCase(), ...assignees]
    : [
        item.title.toLowerCase(),
        item.repo.toLowerCase(),
        `#${item.number}`,
        ...labels,
        ...(item.author ? [item.author.toLowerCase()] : []),
        ...assignees,
      ];
  return words.every((word) => {
    const number = /^#(\d+)$/.exec(word);
    if (number) return !draft && item.number === Number(number[1]);
    return fields.some((field) => field.includes(word));
  });
}

/** Labels and assignees with counts, count descending then name; assignees end with "@none" when any item has none. */
export function boardFacets(items: readonly (BoardItem | BoardDraft)[]): BoardFacets {
  const tally = (into: Map<string, BoardFacet>, value: string) => {
    const key = value.toLowerCase();
    const facet = into.get(key);
    if (facet) facet.count += 1;
    else into.set(key, { value, count: 1 });
  };
  const labels = new Map<string, BoardFacet>();
  const assignees = new Map<string, BoardFacet>();
  let unassigned = 0;
  for (const item of items) {
    // Each value once per item, whatever its spelling.
    if (item.kind !== "draft")
      for (const label of new Map(item.labels.map((l) => [l.toLowerCase(), l])).values())
        tally(labels, label);
    if (!item.assignees.length) unassigned += 1;
    for (const login of new Map(item.assignees.map((a) => [a.toLowerCase(), a])).values())
      tally(assignees, login);
  }
  const name = (facet: BoardFacet) => facet.value.toLowerCase();
  const order = (facets: Map<string, BoardFacet>) =>
    [...facets.values()].sort((a, b) => b.count - a.count || name(a).localeCompare(name(b), "en"));
  return {
    labels: order(labels),
    assignees: [
      ...order(assignees),
      ...(unassigned ? [{ value: NO_ASSIGNEE, count: unassigned }] : []),
    ],
  };
}

export interface BoardItemsRequest {
  /** Canonical refs, at most refsMax. */ refs: string[];
}
export interface BoardItemsResponse {
  gh: GhStatus;
  login: string | null;
  fetched: number;
  stale: boolean;
  /** Lower-cased ref → the item, or null when GitHub has none (deleted, transferred away, no access). A ref the read couldn't reach is absent. */
  items: Record<string, BoardItem | null>;
  error?: string;
}

/** How far a pull request is from merging; first rule wins: draft → changes → failing → approved → review. */
export type PullStage = "draft" | "changes" | "failing" | "approved" | "review";
export interface BoardRepoSource {
  /** "owner/name". */ repo: string;
  /** all: every open PR; mine: your open PRs. */ prs: "all" | "mine";
}
export interface BoardPipelinePull {
  item: BoardItem;
  stage: PullStage;
  /** A pending review request names the viewer's login (team requests are not resolved). */ requestedFromYou: boolean;
  /** The newest review per reviewer (≤5): "Approved by mira", "3d without a review". */ reviews: BoardReview[];
}
export interface BoardPullRepo {
  repo: string;
  prs: "all" | "mine";
  /** Open PRs in scope on GitHub (totalCount for all, issueCount for mine). */ open: number;
  /** The viewer's among the pulls read. */ mine: number;
  truncated: boolean;
  pulls: BoardPipelinePull[];
  /** This repository's read failed (not found, no access, a 502); the others still answer. */ error?: string;
}
export type BoardPullsRequest = Record<string, never>;
export interface BoardPullsResponse {
  gh: GhStatus;
  login: string | null;
  fetched: number;
  stale: boolean;
  /** True when sources.repos is null and these repositories were derived (PLAN-v2 §1.6). */ derived: boolean;
  repos: BoardPullRepo[];
  error?: string;
}

export interface BoardAvatarsRequest {
  /** GitHub user logins, at most avatarsMax. Bots and teams are drawn without an image and never asked. */ logins: string[];
}
export interface BoardAvatar {
  /** image/png, image/jpeg, image/gif or image/webp. */ mime: string;
  /** Base64 of the avatarSize px image, at most avatarMaxBytes before encoding. */ data: string;
}
export interface BoardAvatarsResponse {
  gh: GhStatus;
  /** Lower-cased login → its image, or null (no such user, no image, too large). A login the read couldn't reach is absent: ask again later. */
  avatars: Record<string, BoardAvatar | null>;
}
