// Pure row layout for the TUI sidebar's Work section: rows in, strings out. Every row fits
// ROW_WIDTH columns, truncating with "…" by display width so a row never wraps.
import {
  checksLabel,
  shortRef,
  trimSharedPrefix,
  type BranchPr,
  type CheckoutState,
  type LinkState,
  type WorkLink,
  type WorkNeed,
  type WorkRecord,
  type WorkStateResponse,
  WORKTREE_COLLAPSED,
  worktreeMarks,
  worktreesLabel,
} from "../work/shared";

/**
 * The inner width a Work row can use, in columns. The sidebar box is 42 wide with paddingLeft 2 and
 * paddingRight 2, and the slot content box adds paddingRight 1, leaving 37; a scrollbar track may
 * take one more, so rows are laid out to 36.
 */
export const ROW_WIDTH = 36;

/** A colour role; the sidebar maps it to a theme token. */
export type Tone = "primary" | "muted" | "warning" | "success" | "danger" | "dim";
export interface Segment {
  text: string;
  tone: Tone;
}
/** What a click on the row does. */
export type RowAction =
  | { kind: "need"; sessionID: string; needID: string; own: boolean }
  | { kind: "session"; sessionID: string }
  | { kind: "url"; url: string };
export interface Row {
  key: string;
  segments: Segment[];
  action?: RowAction;
}
export interface Section {
  id: "needs" | "links" | "repo";
  title: string;
  rows: Row[];
}
/** A Needs you row before layout: a `needs_user` item or a native item. */
export interface NeedEntry {
  key: string;
  /** The text after the dot; the caller adds "Permission · ", "Question · " or "Error · ". */
  title: string;
  created: number;
  action: RowAction;
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Columns a string takes on screen; East Asian wide characters and emoji count two. */
export function displayWidth(text: string): number {
  return Bun.stringWidth(text);
}

/** Truncates `text` to `width` columns, ending in "…" when anything was cut. */
export function truncate(text: string, width: number): string {
  if (width <= 0) return "";
  if (displayWidth(text) <= width) return text;
  let out = "";
  let used = 0;
  const room = width - 1;
  for (const { segment } of graphemes.segment(text)) {
    const w = displayWidth(segment);
    if (used + w > room) break;
    out += segment;
    used += w;
  }
  return out + "…";
}

/** `now`, `2m`, `12m`, `3h`, `2d`: the age a Needs you row shows at its right. */
export function ageText(created: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - created) / 1000));
  if (seconds < 60) return "now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

function fits(segments: Segment[]): boolean {
  return segments.reduce((sum, segment) => sum + displayWidth(segment.text), 0) <= ROW_WIDTH;
}
/** Pads between a left and a right column, at least one space; the left is truncated to fit. */
function justified(left: Segment[], right: Segment[], width = ROW_WIDTH): Segment[] {
  if (!right.length) return left;
  const rightWidth = right.reduce((sum, segment) => sum + displayWidth(segment.text), 0);
  const leftWidth = left.reduce((sum, segment) => sum + displayWidth(segment.text), 0);
  const gap = Math.max(1, width - rightWidth - leftWidth);
  return [...left, { text: " ".repeat(gap), tone: "muted" }, ...right];
}

function checkTone(state: "pass" | "fail" | "pending", stale: boolean): Tone {
  if (stale) return "dim";
  if (state === "pass") return "success";
  if (state === "fail") return "danger";
  return "muted";
}
function linkStateOf(state: WorkStateResponse | null, ref: string): LinkState | undefined {
  return state?.links[ref];
}
function linkStatus(
  link: WorkLink,
  state: LinkState | undefined,
  children: readonly WorkLink[],
  all: WorkStateResponse | null,
): Segment[] {
  if (link.kind === "issue" && children.length > 0) {
    const merged = children.filter((child) => all?.links[child.ref]?.state === "merged").length;
    return [{ text: `${merged}/${children.length}`, tone: "muted" }];
  }
  if (!state) return [];
  const word = (text: string): Segment[] => [{ text, tone: state.stale ? "dim" : "muted" }];
  if (state.state === "merged") return word("Merged");
  if (state.state === "closed") return word("Closed");
  const label = checksLabel(state.checks);
  if (label && state.checks) {
    const tone = checkTone(state.checks.state, state.stale);
    const glyph = state.checks.state === "pending" ? "◌" : "●";
    return [
      { text: `${glyph} `, tone },
      { text: label, tone: state.stale ? "dim" : "muted" },
    ];
  }
  if (state.state === "draft") return word("Draft");
  return [];
}

/** Orders links as a tree: each parent immediately followed by the links nested under it. */
export function orderLinks(links: readonly WorkLink[]): { link: WorkLink; parent?: WorkLink }[] {
  const byRef = new Map(links.map((link) => [link.ref.toLowerCase(), link]));
  const children = new Map<string, WorkLink[]>();
  const roots: WorkLink[] = [];
  for (const link of links) {
    const parent = link.parent ? byRef.get(link.parent.toLowerCase()) : undefined;
    if (!parent || parent === link) {
      roots.push(link);
      continue;
    }
    const list = children.get(parent.ref) ?? [];
    list.push(link);
    children.set(parent.ref, list);
  }
  const out: { link: WorkLink; parent?: WorkLink }[] = [];
  const seen = new Set<string>();
  const walk = (link: WorkLink, parent: WorkLink | undefined, depth: number) => {
    const key = link.ref.toLowerCase();
    if (seen.has(key) || depth > links.length) return;
    seen.add(key);
    out.push({ link, parent });
    for (const child of children.get(link.ref) ?? []) walk(child, link, depth + 1);
  };
  for (const root of roots) walk(root, undefined, 0);
  return out;
}

function linksSection(record: WorkRecord | null, state: WorkStateResponse | null): Section | null {
  const links = record?.links ?? [];
  if (!links.length) return null;
  const rows: Row[] = [];
  for (const { link, parent } of orderLinks(links)) {
    const live = linkStateOf(state, link.ref);
    const title = live?.title ?? link.title;
    const parentState = parent ? linkStateOf(state, parent.ref) : undefined;
    const parentTitle = parent ? (parentState?.title ?? parent.title) : "";
    const shownTitle = parent ? trimSharedPrefix(parentTitle, title) : title;
    const number = shortRef(link.ref, parent?.ref ?? link.ref);
    const children = links.filter(
      (other) => other.parent?.toLowerCase() === link.ref.toLowerCase() && other !== link,
    );
    const left: Segment[] = [
      ...(parent ? [{ text: "  ", tone: "muted" as Tone }] : []),
      { text: number, tone: "muted" },
      { text: " ", tone: "muted" },
      { text: shownTitle, tone: "primary" },
    ];
    const right = linkStatus(link, live, children, state);
    rows.push(linkRow(link.ref, left, right, live?.url));
  }
  return { id: "links", title: "Links", rows };
}

function linkRow(ref: string, left: Segment[], right: Segment[], url: string | undefined): Row {
  let segments = right.length ? justified(left, right) : left;
  if (!fits(segments)) {
    // Truncate the title so the prefix and status keep their columns.
    const fixed = left.slice(0, -1);
    const before = fixed.reduce((sum, segment) => sum + displayWidth(segment.text), 0);
    const rightWidth = right.reduce((sum, segment) => sum + displayWidth(segment.text), 0);
    const room = Math.max(1, ROW_WIDTH - before - (right.length ? rightWidth + 1 : 0));
    const shortened: Segment[] = [
      ...fixed,
      { text: truncate(shownTitleOf(left), room), tone: "primary" },
    ];
    segments = right.length ? justified(shortened, right) : shortened;
  }
  return {
    key: `link:${ref}`,
    segments,
    ...(url ? { action: { kind: "url", url } as RowAction } : {}),
  };
}

function shownTitleOf(left: readonly Segment[]): string {
  return left.at(-1)?.text ?? "";
}

/** Needs you rows: the session's `needs_user` items and native pending items, oldest first. */
export function needsSection(entries: readonly NeedEntry[], now: number): Section | null {
  if (!entries.length) return null;
  const ordered = entries.toSorted((a, b) => a.created - b.created);
  const rows: Row[] = ordered.map((entry) => {
    const right: Segment[] = [{ text: ageText(entry.created, now), tone: "muted" }];
    const ageWidth = displayWidth(right[0]!.text);
    const titleRoom = ROW_WIDTH - 2 - ageWidth - 1;
    return {
      key: `need:${entry.key}`,
      segments: justified(
        [
          { text: "● ", tone: "warning" },
          { text: truncate(entry.title, titleRoom), tone: "primary" },
        ],
        right,
      ),
      action: entry.action,
    };
  });
  return { id: "needs", title: "Needs you", rows };
}

/** The needs_user items of a record as NeedEntry rows for this session. */
export function needEntries(
  sessionID: string,
  needs: readonly WorkNeed[],
  native: readonly NeedEntry[] = [],
): NeedEntry[] {
  return [
    ...needs.map((need) => ({
      key: need.id,
      title: need.title,
      created: need.created,
      action: { kind: "need", sessionID, needID: need.id, own: true } as RowAction,
    })),
    ...native,
  ];
}

function branchText(checkout: Pick<CheckoutState, "branch">): string {
  return checkout.branch ?? "detached";
}

function checkCounts(checkout: Pick<CheckoutState, "files" | "added" | "removed">): Segment[] {
  if (!checkout.files) return [];
  return [
    { text: `+${checkout.added}`, tone: "success" },
    { text: " ", tone: "muted" },
    { text: `−${checkout.removed}`, tone: "danger" },
  ];
}

function aheadBehind(checkout: Pick<CheckoutState, "ahead" | "behind">): string {
  const parts: string[] = [];
  if (checkout.ahead) parts.push(`↑${checkout.ahead}`);
  if (checkout.behind) parts.push(`↓${checkout.behind}`);
  return parts.join(" ");
}

function checkoutRow(checkout: CheckoutState, key: string): Row {
  // "name ↑2" left, "+18 −6" right; the arrow count only when there is one.
  const ups = aheadBehind(checkout);
  const counts = checkCounts(checkout);
  const countWidth = counts.reduce((n, s) => n + displayWidth(s.text), 0) + (counts.length ? 1 : 0);
  const nameRoom = Math.max(1, ROW_WIDTH - (ups ? ups.length + 1 : 0) - countWidth);
  const left: Segment[] = [{ text: truncate(checkout.name, nameRoom), tone: "primary" }];
  if (ups) left.push({ text: ` ${ups}`, tone: "muted" });
  const url = checkout.pr?.url;
  return {
    key,
    segments: counts.length ? justified(left, counts) : left,
    ...(url ? { action: { kind: "url", url } as RowAction } : {}),
  };
}

/** Under a checkout: "3 worktrees", the first few of them, and "N more". Nothing for an older plugin's data. */
function worktreeRows(checkout: CheckoutState, key: string, other: boolean): Row[] {
  if (!checkout.worktrees) return [];
  const rows: Row[] = [
    {
      key: `${key}:worktrees`,
      segments: [
        {
          text: truncate(`  ${worktreesLabel(checkout.worktrees, other)}`, ROW_WIDTH),
          tone: "muted",
        },
      ],
    },
  ];
  const list = checkout.worktreeList ?? [];
  for (const worktree of list.slice(0, WORKTREE_COLLAPSED)) {
    const marks = worktreeMarks(worktree);
    const room = Math.max(1, ROW_WIDTH - displayWidth(marks) - 1);
    rows.push({
      key: `${key}:worktrees:${worktree.path}`,
      segments: justified(
        [{ text: truncate(`  ${worktree.name}`, room), tone: "muted" }],
        marks ? [{ text: marks, tone: "muted" }] : [],
      ),
    });
  }
  const hidden = checkout.worktrees - Math.min(list.length, WORKTREE_COLLAPSED);
  if (hidden > 0)
    rows.push({
      key: `${key}:worktrees:more`,
      segments: [{ text: `  ${hidden} more`, tone: "muted" }],
    });
  return rows;
}

function prRow(pr: BranchPr, key: string, title: string | undefined): Row {
  // "#681 title ● 9/9": the number and title muted, the checks glyph coloured, the count muted.
  const label = checksLabel(pr.checks);
  const right: Segment[] = [];
  if (label && pr.checks) {
    const tone: Tone = checkTone(pr.checks.state, false);
    right.push({ text: pr.checks.state === "pending" ? "◌ " : "● ", tone });
    right.push({ text: label, tone: "muted" });
  } else if (pr.state !== "open" && pr.state !== "draft") {
    right.push({ text: pr.state === "merged" ? "Merged" : "Closed", tone: "muted" });
  }
  const head = `#${pr.number} `;
  const room =
    ROW_WIDTH -
    displayWidth(head) -
    (right.length ? 1 + right.reduce((n, s) => n + displayWidth(s.text), 0) : 0);
  const left: Segment[] = [
    { text: head, tone: "muted" },
    { text: truncate(title ?? "", Math.max(1, room)), tone: "muted" },
  ];
  return {
    key,
    segments: right.length ? justified(left, right) : left,
    action: { kind: "url", url: pr.url },
  };
}

function repoSection(state: WorkStateResponse | null): Section | null {
  const repo = state?.repo;
  if (!repo) return null;
  if (repo.kind === "tree") {
    const checkout = repo.checkout;
    const rows: Row[] = [];
    const ups = aheadBehind(checkout);
    rows.push({
      key: "repo:branch",
      segments: justified(
        [
          {
            text: truncate(branchText(checkout), ROW_WIDTH - (ups ? ups.length + 1 : 0)),
            tone: "primary",
          },
        ],
        ups ? [{ text: ups, tone: "muted" }] : [],
      ),
    });
    const counts = checkCounts(checkout);
    const changes: Segment[] =
      checkout.files > 0
        ? [
            {
              text: `${checkout.files} uncommitted ${checkout.files === 1 ? "file" : "files"}`,
              tone: "primary",
            },
          ]
        : [{ text: "No uncommitted changes", tone: "muted" }];
    rows.push({
      key: "repo:changes",
      segments: counts.length ? justified(changes, counts) : changes,
    });
    if (checkout.pr === null) {
      rows.push({ key: "repo:pr", segments: [{ text: "No pull request yet", tone: "muted" }] });
    } else if (checkout.pr) {
      // The PR's own title; an older answer without one falls back to the linked ref's live title.
      rows.push(
        prRow(checkout.pr, "repo:pr", checkout.pr.title ?? state?.links[checkout.pr.ref]?.title),
      );
    }
    if (checkout.last) {
      rows.push({
        key: "repo:commit",
        segments: justified(
          [
            { text: checkout.last.sha, tone: "muted" },
            { text: " ", tone: "muted" },
            {
              text: truncate(
                checkout.last.subject.replace(/\s+/g, " ").trim(),
                ROW_WIDTH - displayWidth(checkout.last.sha) - 1,
              ),
              tone: "primary",
            },
          ],
          [],
        ),
      });
    }
    rows.push(...worktreeRows(checkout, "repo", true));
    return { id: "repo", title: "Repository", rows };
  }
  const rows: Row[] = repo.shown.flatMap((checkout) => [
    checkoutRow(checkout, `repo:${checkout.path}`),
    ...worktreeRows(checkout, `repo:${checkout.path}`, false),
  ]);
  if (repo.others.length > 0) {
    rows.push({
      key: "repo:more",
      segments: [{ text: `${repo.others.length} more`, tone: "muted" }],
    });
  }
  if (!rows.length) return null;
  return { id: "repo", title: `Repositories in ${repo.root}`, rows };
}

export interface WorkSectionsInput {
  sessionID: string;
  record: WorkRecord | null;
  state: WorkStateResponse | null;
  native?: readonly NeedEntry[];
  now: number;
}

/**
 * The Work part of the sidebar: Needs you, Links, Repository (when present). State is null before
 * the first work.state answer; the stored titles and no status show until it arrives.
 */
export function workSections(input: WorkSectionsInput): Section[] {
  const needs = needsSection(
    needEntries(input.sessionID, input.record?.needs ?? [], input.native),
    input.now,
  );
  const links = linksSection(input.record, input.state);
  const repo = repoSection(input.state);
  return [needs, links, repo].filter((section): section is Section => section != null);
}

/** The plain text a section draws; the sidebar rebuilds nodes only when this changes. */
export function sectionText(section: Section): string[] {
  return [
    section.title,
    ...section.rows.map((row) => row.segments.map((segment) => segment.text).join("")),
  ];
}
