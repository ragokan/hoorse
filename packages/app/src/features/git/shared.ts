// Track C's shared helpers: repository display name and label, host-online gate, a revision counter
// and host-event subscription so every read refreshes after a mutation or a daemon event, and the
// small layout helpers every Track C surface uses. Every host.git.* call takes its directory from
// the contract's selectedRepoRoot, never the session folder.

import { context, effect, signal, untracked } from "nsh";
import type { GitFileChangeKind } from "@hoorse/protocol/git";
import type { HostStore } from "../../core";
import { appDataActive, sidePanelPresentation } from "../../app";
import { controlSizing, rowIconHitSlop, sizingClass } from "../../ui";
import type { Edges } from "nsh";
import { createCoalescer, type CoalesceTiming } from "./logic/coalesce";

/**
 * The Changes toolbar's measured width, provided by the tab (changes-body.tsx). Track C's sync
 * actions read it to switch Push/Pull to icon buttons in a narrow column (a phone sheet or a
 * narrow desktop side panel) so the repository and branch names keep their room on the same row.
 * Without a provider (Track C's standalone dev page) it reports a wide toolbar.
 */
export const GitToolbarWidth = context<() => number>(() => 9999);

/** Whether the host is reachable for a read or write. */
export function hostOnline(host: HostStore | undefined): boolean {
  return host?.readState() === "online";
}

/** Each file change's word (assistive tech, commit-diff headers) and the letter a diff header shows. */
const FILE_CHANGE: Record<GitFileChangeKind, readonly [label: string, letter: string]> = {
  added: ["Added", "A"],
  modified: ["Modified", "M"],
  deleted: ["Deleted", "D"],
  renamed: ["Renamed", "R"],
  copied: ["Copied", "C"],
  typechange: ["Type changed", "T"],
  unmerged: ["Unmerged", "U"],
  untracked: ["Untracked", "?"],
};

// A kind this app doesn't know (from a newer daemon) reads as undefined.
export function fileChangeLabel(status: GitFileChangeKind): string {
  return FILE_CHANGE[status]?.[0];
}

export function fileChangeLetter(status: GitFileChangeKind): string {
  return FILE_CHANGE[status]?.[1];
}

/** A size for shared Buttons: 44 pt on touch, 32 pt on a pointer. */
export function buttonSize(): "md" | "sm" {
  return controlSizing() === "touch" ? "md" : "sm";
}

/** A list row's minimum height: 44 pt on touch, 36 pt on a pointer. */
export const ROW_MIN_HEIGHT_CLASS = sizingClass("min-h", { touch: 44, pointer: 36 });

/**
 * The panel is the phone's bottom sheet (the side panel's `sheet` presentation): the tab packs its toolbar,
 * empty state and commit box tighter. A column, including the iPad's, keeps the sizes it has. Reactive.
 */
export function inSheet(): boolean {
  return sidePanelPresentation() === "sheet";
}

/** The toolbar's frames in the sheet: 32 pt boxes, a row at 40 pt instead of 52. */
export const SHEET_TOOL_SIZE = 32;

/**
 * Props for an icon button of the toolbar: in the sheet a 32 pt box whose press area still reaches 44 pt above
 * and below (the tab row's "+" does the same) and meets its neighbour's at half of `gap`. Elsewhere nothing.
 */
export function sheetToolProps(gap = 4): { style?: { width: number; height: number }; hitSlop?: Partial<Edges> } {
  if (!inSheet()) return {};
  return { style: { width: SHEET_TOOL_SIZE, height: SHEET_TOOL_SIZE }, hitSlop: rowIconHitSlop(SHEET_TOOL_SIZE, gap) };
}

/** The toolbar row's minimum height class: the list row's, or 32 pt in the sheet (`SHEET_ROW_SLOP` keeps the press area at 44). */
export function toolbarRowMinHeight(): string {
  return inSheet() ? "min-h-8" : ROW_MIN_HEIGHT_CLASS;
}

/** The vertical press slop of a sheet toolbar row: 32 + 6 + 6 = 44 pt. */
export const SHEET_ROW_SLOP: Partial<Edges> = { top: 6, bottom: 6 };

// ── Refresh bus ─────────────────────────────────────────────────────────────────────────────────
// The contract has no shared "changed" signal besides onRepoChanged (which only the tab hears for
// its own mutations). Track C mutations bump this counter and every Track C read's resource source
// includes it; host events (filesystem.changed, branch updates) bump a local tick too, so commits
// made elsewhere, stages from Track B and syncs update every surface in the tab.

const revision = signal(0);

/** Monotonic revision of git mutations seen by Track C. */
export function gitRevision(): number {
  return revision();
}

/** Bump after a Track C mutation so every read in the tab re-runs. */
export function bumpGitRevision(): void {
  revision.set(revision() + 1);
}

export interface GitReadContext {
  host: () => HostStore | undefined;
  selectedRepoRoot: () => string;
  active: () => boolean;
  /** The panel's own folder, which a session event names even when the repository's path is resolved. */
  scope?: { folder: string };
}

export interface GitSource {
  host: HostStore;
  root: string;
  key: number;
}

/**
 * A resource source for Track C reads: present only while the tab is active, the app is visible
 * (nothing is read while it is hidden; the source returns, and the read with it, on return), a
 * repository is selected and the host is online. The key changes on every mutation (revision) and host event,
 * so a resource keyed on it re-reads automatically. Reactive.
 */
export function gitSource(ctx: GitReadContext, tick: () => number): GitSource | null {
  const host = ctx.host();
  const root = ctx.selectedRepoRoot();
  if (!ctx.active() || !appDataActive() || !host || !root) return null;
  if (!hostOnline(host)) return null;
  return { host, root, key: tick() + gitRevision() };
}

const RUN_ENDED = new Set([
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
]);

/**
 * True for a tool that succeeded, or a run that ended, in the repository, a folder of it, a folder
 * holding it or the panel's folder. OpenCode 2.6 sends no event for a file an agent writes, so this
 * is when a reader looks again. A tool's event names its folder; a run's end only its session.
 */
export function agentWorkedIn(
  host: HostStore,
  event: { type: string; data?: unknown; location?: { directory?: string } },
  root: string,
  folder: string | undefined,
): boolean {
  if (event.type !== "session.tool.success" && !RUN_ENDED.has(event.type)) return false;
  const sessionID = (event.data as { sessionID?: string } | undefined)?.sessionID;
  const at = event.location?.directory ?? (sessionID ? host.session(sessionID)?.location?.directory : undefined);
  if (!at || !root) return false;
  return at === folder || at === root || at.startsWith(`${root}/`) || root.startsWith(`${at}/`);
}

/**
 * Hosts whose daemon reads the history with one `git log`: their commits answer carries `total`,
 * which arrived together with it. An older daemon runs three git processes a commit.
 */
const cheapHistory = new WeakSet<HostStore>();

export function noteHistoryAnswer(host: HostStore, answer: { total?: unknown }): void {
  if (answer.total !== undefined) cheapHistory.add(host);
}

/** False for a tool that succeeded on such an older daemon: its history is read again when the run ends. */
export function readsHistoryAfter(host: HostStore, eventType: string): boolean {
  return eventType !== "session.tool.success" || cheapHistory.has(host);
}

/** A reader of the working tree (status) waits this long for quiet after file writes, at most this long in a stream. */
export const WORKTREE_REFRESH: CoalesceTiming = { delayMs: 1_000, maxWaitMs: 5_000 };
/**
 * A reader of the commit history: a commit made outside the app shows no event of its own, so file
 * writes are the only hint, and a history read costs far more than a status read. Slower beat.
 */
export const HISTORY_REFRESH: CoalesceTiming = { delayMs: 5_000, maxWaitMs: 30_000 };

/**
 * Subscribe to the host's event stream for the selected repository while active and visible: a
 * branch update or a plugin update bumps a local tick at once, and a reconnect resumes/re-reads.
 * Holds a folder demand lease so the daemon keeps sending them. Returns a reactive tick; pass it to
 * `gitSource`. Call in the component body.
 *
 * File writes (`filesystem.changed`, a tool or a run that ended) come often while an agent works, so
 * they bump the tick only for a reader that asks for them (`writes`: how long to coalesce a burst),
 * and then once per burst. A branch tab or a commit diff asks for none.
 */
export function useGitEvents(ctx: GitReadContext, options: { writes?: CoalesceTiming; history?: boolean } = {}): () => number {
  const tick = signal(0);
  effect(() => {
    const host = ctx.host();
    const root = ctx.selectedRepoRoot();
    if (!host || !root || !ctx.active() || !appDataActive()) return;
    const release = host.lease({ folders: [root] });
    const bump = () => untracked(() => tick.set(tick() + 1));
    const writes = createCoalescer(bump, options.writes ?? WORKTREE_REFRESH);
    const unsubscribe = host.events.subscribe((frame) => {
      if (frame.type === "event") {
        const event = frame.event;
        if (options.writes && untracked(() => agentWorkedIn(host, event, root, ctx.scope?.folder))) {
          if (!options.history || readsHistoryAfter(host, event.type)) writes.poke();
          return;
        }
        const directory = (event as { location?: { directory?: string } }).location?.directory;
        if (directory && directory !== root) return;
        const type = event.type;
        if (type === "filesystem.changed") {
          if (options.writes) writes.poke();
          return;
        }
        if (type !== "vcs.branch.updated" && type !== "plugin.updated") return;
      } else if (frame.type !== "resumed" && frame.type !== "reset") {
        return;
      }
      bump();
    });
    return () => {
      unsubscribe();
      writes.cancel();
      release();
    };
  });
  return () => tick();
}

/** True when the resource's answer still belongs to the selected repository and the host is readable. */
export function matchesSource<T extends { source: GitSource }>(
  answer: T | undefined,
  ctx: { host: () => HostStore | undefined; selectedRepoRoot: () => string; active: () => boolean },
): T | null {
  if (!answer) return null;
  const host = ctx.host();
  const root = ctx.selectedRepoRoot();
  if (!ctx.active() || !root || !host || !hostOnline(host)) return null;
  return answer.source.host === host && answer.source.root === root ? answer : null;
}
