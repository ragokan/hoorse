// Track C's shared helpers: repository display name and label, host-online gate, a revision counter
// and host-event subscription so every read refreshes after a mutation or a daemon event, and the
// small layout helpers every Track C surface uses. Every host.git.* call takes its directory from
// the contract's selectedRepoRoot, never the session folder.

import { context, effect, signal, untracked } from "nsh";
import type { GitFileChangeKind } from "@hoorse/protocol/git";
import type { HostStore } from "../../core";
import { controlSizing, sizingClass } from "../../ui";

/**
 * The Changes toolbar's measured width, provided by the tab (changes-body.tsx). Track C's sync
 * actions read it to switch Push/Pull to icon buttons in a narrow column (a phone sheet or a
 * narrow desktop side panel) so the repository and branch names keep their room on the same row.
 * Without a provider (Track C's standalone dev page) it reports a wide toolbar.
 */
export const GitToolbarWidth = context<() => number>(() => 9999);

/** The last path segment of a repository root, e.g. "aurora" for /Users/demo/code/aurora. */
export function repoName(repoRoot: string): string {
  const trimmed = repoRoot.replace(/\/+$/, "");
  const parts = trimmed.split("/").filter(Boolean);
  return parts.length ? parts[parts.length - 1]! : repoRoot;
}

/** Whether the host is reachable for a read or write. */
export function hostOnline(host: HostStore | undefined): boolean {
  return host?.readState() === "online";
}

/** A short, plain error text for thrown values (a daemon RPC refusal or a transport failure). */
export function errorText(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  if (typeof error === "string") return error;
  return "Something went wrong.";
}

/** The word a file's status shows to assistive tech and in a commit-diff header. */
export function fileChangeLabel(status: GitFileChangeKind): string {
  switch (status) {
    case "added":
      return "Added";
    case "modified":
      return "Modified";
    case "deleted":
      return "Deleted";
    case "renamed":
      return "Renamed";
    case "copied":
      return "Copied";
    case "typechange":
      return "Type changed";
    case "unmerged":
      return "Unmerged";
    case "untracked":
      return "Untracked";
  }
}

/** The letter a diff header shows for a file's change. */
export function fileChangeLetter(status: GitFileChangeKind): string {
  switch (status) {
    case "added":
      return "A";
    case "modified":
      return "M";
    case "deleted":
      return "D";
    case "renamed":
      return "R";
    case "copied":
      return "C";
    case "typechange":
      return "T";
    case "unmerged":
      return "U";
    case "untracked":
      return "?";
  }
}

/** A size for shared Buttons: 44 pt on touch, 32 pt on a pointer. */
export function buttonSize(): "md" | "sm" {
  return controlSizing() === "touch" ? "md" : "sm";
}

/** A list row's minimum height: 44 pt on touch, 36 pt on a pointer. */
export const ROW_MIN_HEIGHT_CLASS = sizingClass("min-h", { touch: 44, pointer: 36 });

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
}

export interface GitSource {
  host: HostStore;
  root: string;
  key: number;
}

/**
 * A resource source for Track C reads: present only while the tab is active, a repository is
 * selected and the host is online. The key changes on every mutation (revision) and host event,
 * so a resource keyed on it re-reads automatically. Reactive.
 */
export function gitSource(ctx: GitReadContext, tick: () => number): GitSource | null {
  const host = ctx.host();
  const root = ctx.selectedRepoRoot();
  if (!ctx.active() || !host || !root) return null;
  if (!hostOnline(host)) return null;
  return { host, root, key: tick() + gitRevision() };
}

/**
 * Subscribe to the host's event stream for the selected repository while active: a filesystem
 * change in this repository, a branch update or a plugin update bumps a local tick, and a
 * reconnect resumes/re-reads. Holds a folder demand lease so the daemon keeps sending them.
 * Returns a reactive tick; pass it to `gitSource`. Call in the component body.
 */
export function useGitEvents(ctx: GitReadContext): () => number {
  const tick = signal(0);
  effect(() => {
    const host = ctx.host();
    const root = ctx.selectedRepoRoot();
    if (!host || !root || !ctx.active()) return;
    const release = host.lease({ folders: [root] });
    const unsubscribe = host.events.subscribe((frame) => {
      if (frame.type === "event") {
        const event = frame.event;
        const directory = (event as { location?: { directory?: string } }).location?.directory;
        if (directory && directory !== root) return;
        const type = event.type;
        if (type !== "filesystem.changed" && type !== "vcs.branch.updated" && type !== "plugin.updated") return;
      } else if (frame.type !== "resumed" && frame.type !== "reset") {
        return;
      }
      untracked(() => tick.set(tick() + 1));
    });
    return () => {
      unsubscribe();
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
