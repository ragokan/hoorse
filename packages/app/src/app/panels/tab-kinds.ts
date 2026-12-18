// The side panel's tab kinds: what a tab shows for a target (`{ kind: "file", path }`, a side
// chat…). Features register their kinds; the shell's side panel column renders the active tab
// through its kind.
import { signal, type JSX } from "nsh";
import type { ActivityState } from "../../core";
import type { IconName } from "../../ui";
import type { JsonValue, PanelTarget, SidePanelScope } from "./side-panel-store";

export interface PanelTabProps<T extends PanelTarget = PanelTarget> {
  scope: SidePanelScope;
  tabId: string;
  /** Reactive: a retargeted tab keeps its id and gets the new target. */
  target: () => T;
  /** Reactive: the tab is the one showing. */
  active: () => boolean;
  /** Reactive: the tab's own state, unvalidated (`sidePanelTabState`; `defineTabState` parses it). */
  state: () => JsonValue | undefined;
  /** Stores the tab's own state (`setSidePanelTabState`). */
  setState: (next: JsonValue | undefined) => void;
}

export interface PanelTabKind<T extends PanelTarget = PanelTarget> {
  /** The `target.kind` it renders. */
  kind: string;
  /** The tab's label. */
  title: (target: T) => string;
  /** The tab's glyph (14 pt, `PanelTabIcon`). */
  icon?: (target: T) => IconName;
  /** The tab's tooltip (default its title). */
  tooltip?: (target: T) => string;
  /** Two targets with the same key are the same resource: opening it again selects that tab. Default: the target's JSON. */
  resourceKey?: (target: T) => string;
  /** Kept across launches (default true). */
  persist?: boolean;
  /**
   * The tab's unread mark (reactive): a side chat's reply that
   * finished while it wasn't looked at, a /btw answer not yet read. The row never marks the active tab.
   */
  unread?: (target: T) => boolean;
  /**
   * The tab's activity (reactive; `statusBucket`, sessionActivityState): a session or side chat tab's
   * status mark on its glyph (StatusIcon). Null or absent: none.
   */
  status?: (target: T) => ActivityState | null;
  /**
   * A tab the user types in (a side chat): opening it (`openInSidePanel`) gives the side
   * panel the folder's focus, so its keys (⌘F) go to it.
   */
  focusOnOpen?: boolean;
  /**
   * Runs when the user closes a tab of this kind (its close button, ⌘W): resolve false to keep the
   * tab. A rejection keeps the tab and shows its message. `closeSidePanelTabs` does not run it.
   */
  beforeClose?: (input: { scope: SidePanelScope; tabId: string; target: T }) => boolean | Promise<boolean>;
  render: (props: PanelTabProps<T>) => JSX.Element;
}

interface Entry {
  token: number;
  kind: PanelTabKind;
}

const kinds = signal<ReadonlyMap<string, readonly Entry[]>>(new Map());
let nextToken = 1;

/** Adds a tab kind; returns a function that removes it (an earlier registration of the kind comes back). */
export function registerPanelTabKind<T extends PanelTarget>(kind: PanelTabKind<T>): () => void {
  const token = nextToken++;
  const next = new Map(kinds());
  next.set(kind.kind, [...(next.get(kind.kind) ?? []), { token, kind: kind as unknown as PanelTabKind }]);
  kinds.set(next);
  return () => {
    const current = new Map(kinds());
    const list = (current.get(kind.kind) ?? []).filter((e) => e.token !== token);
    if (list.length) current.set(kind.kind, list);
    else current.delete(kind.kind);
    kinds.set(current);
  };
}

/** The registered kind for `kind`, reactive. */
export function panelTabKind(kind: string): PanelTabKind | undefined {
  const list = kinds().get(kind);
  return list ? list[list.length - 1]!.kind : undefined;
}

export function resourceKeyOf(target: PanelTarget): string {
  const kind = panelTabKind(target.kind);
  return kind?.resourceKey ? `${target.kind}:${kind.resourceKey(target)}` : JSON.stringify(target);
}

/**
 * The fixed tabs' presentation until a feature registers their kinds.
 */
const BUILT_IN: Record<string, { label: string; icon: IconName; tooltip: string }> = {
  files: { label: "Files", icon: "files", tooltip: "Browse workspace files" },
  changes: { label: "Git", icon: "git-branch", tooltip: "Changes, commits and branches" },
  work: { label: "Work", icon: "work", tooltip: "Work" },
};

export function tabTitle(target: PanelTarget): string {
  return panelTabKind(target.kind)?.title(target) ?? BUILT_IN[target.kind]?.label ?? target.kind;
}

export function tabIcon(target: PanelTarget): IconName | undefined {
  const kind = panelTabKind(target.kind);
  return kind ? kind.icon?.(target) : BUILT_IN[target.kind]?.icon;
}

/** The tab's unread mark (its kind's `unread`), reactive. The row shows it on inactive tabs only. */
export function tabUnread(target: PanelTarget): boolean {
  return panelTabKind(target.kind)?.unread?.(target) ?? false;
}

/** The tab's activity for its glyph's status mark (its kind's `status`), reactive. */
export function tabStatus(target: PanelTarget): ActivityState | null {
  return panelTabKind(target.kind)?.status?.(target) ?? null;
}

export function tabTooltip(target: PanelTarget): string {
  const kind = panelTabKind(target.kind);
  return kind?.tooltip?.(target) ?? (kind ? kind.title(target) : (BUILT_IN[target.kind]?.tooltip ?? target.kind));
}