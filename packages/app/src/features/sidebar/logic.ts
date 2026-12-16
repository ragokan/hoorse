// Pure sidebar logic.
// No UI and no signals: everything here is a function of its arguments, tested in logic.test.ts.
// The settled-activity rule and the Dock badge's count are the Core's:
// `HostStore.settledActivities`, `withDescendants`, `dockBadgeCount`.
import type { SessionNode, SidebarStatusGroup, StatusBucket } from "../../core";
import { branchOf } from "../../core/model/git";

/** A row's identity across hosts: `JSON.stringify([serverId, sessionID])` (the app's expanded keys). */
export function sessionRowKey(node: Pick<SessionNode, "serverId"> & { session: { id: string } }): string {
  return JSON.stringify([node.serverId, node.session.id]);
}

// ---- Sidebar workspace title -----------------------------------------------------------------

export function resolveSidebarSessionAccessibilityLabel(input: {
  title: string;
  leadingProjectName: string | null;
  hostLabel: string | null;
  statusLabel: string;
}): string {
  return [input.leadingProjectName, input.title, input.hostLabel, input.statusLabel]
    .filter((label): label is string => Boolean(label))
    .join(", ");
}

// ---- Sidebar group visibility ------------------------------------------------------------------

/** A group shows this many rows before "Show more". */
export const SIDEBAR_GROUP_LIMIT = 7;

/** The session the route shows (`parseHostSessionRoute`). */
export interface SessionSelection {
  serverId: string;
  sessionID: string;
}

function containsSelection(node: SessionNode, selection: SessionSelection): boolean {
  return (
    (node.serverId === selection.serverId && node.session.id === selection.sessionID) ||
    node.children.some((child) => containsSelection(child, selection))
  );
}

export interface SidebarGroupVisibility {
  leadingNodes: SessionNode[];
  visibleNodes: SessionNode[];
  canToggle: boolean;
}

export function selectSidebarGroupVisibility(input: {
  nodes: readonly SessionNode[];
  expanded: boolean;
  selection: SessionSelection | null;
  activeRoots: ReadonlySet<SessionNode>;
}): SidebarGroupVisibility {
  const visibleNodes: SessionNode[] = [];
  let leadingNodes: SessionNode[] = [];
  let canToggle = false;
  input.nodes.forEach((node, index) => {
    if (index < SIDEBAR_GROUP_LIMIT || input.activeRoots.has(node)) visibleNodes.push(node);
    else if (leadingNodes.length === 0 && input.selection && containsSelection(node, input.selection))
      leadingNodes = [node];
    else canToggle = true;
  });
  if (input.expanded || !canToggle) return { leadingNodes: [], visibleNodes: [...input.nodes], canToggle };
  return { leadingNodes, visibleNodes, canToggle };
}

/** A group's preview plus whether the user expanded it. */
export interface SidebarGroupPreview extends SidebarGroupVisibility {
  expanded: boolean;
}

/**
 * Roots that always show in a collapsed group:
 * every bucket but done and unknown, and idle only where the host supports Mark as done.
 */
export function isActiveRoot(bucket: StatusBucket, doneSupported: boolean): boolean {
  if (bucket === "done" || bucket === "unknown") return false;
  if (bucket === "idle") return doneSupported;
  return true;
}

/**
 * A collapsed group's preview. Only the Done group keeps a row in view: the root row holding the selection, so the
 * user sees where they are; the header's count still counts the whole group. Other collapsed groups show no row.
 */
export function collapsedGroupPreview(input: {
  group: SidebarStatusGroup;
  selection: SessionSelection | null;
}): SidebarGroupPreview {
  const { group, selection } = input;
  const holder =
    group.key === "done" && selection ? group.nodes.find((node) => containsSelection(node, selection)) : undefined;
  return { leadingNodes: holder ? [holder] : [], visibleNodes: [], canToggle: false, expanded: false };
}

// ---- Workspace meta row items --

export type MetaRowItem = { kind: "host" } | { kind: "project" | "branch"; name: string };

export function selectMetaRowItems(input: {
  currentBranch: string | null;
  projectName: string | null;
  hasHostBadge: boolean;
}): MetaRowItem[] {
  const items: MetaRowItem[] = [];
  if (input.hasHostBadge) items.push({ kind: "host" });
  if (input.projectName) items.push({ kind: "project", name: input.projectName });
  if (input.currentBranch) items.push({ kind: "branch", name: input.currentBranch });
  return items;
}

// ---- hosts/appearance.ts (host badges: the Core's `hostBadges`) ---------------------------------

/**
 * `showHostLabels`: the Host row item is on and the rows span more than one
 * host (every project's host and every session's, children included).
 */
export function representedHostCount(projectHosts: readonly string[], nodes: readonly SessionNode[]): number {
  const hosts = new Set(projectHosts);
  const visit = (entries: readonly SessionNode[]) => {
    for (const node of entries) {
      hosts.add(node.serverId);
      visit(node.children);
    }
  };
  visit(nodes);
  return hosts.size;
}

// ---- project display name ----------------------------------------------------------------------

/** The initial a generated project icon shows: the last path segment's first letter. */
export function projectInitial(displayName: string): string {
  const trimmed = displayName.trim();
  const segments = trimmed.split("/").filter(Boolean);
  return (segments[segments.length - 1] || trimmed).charAt(0).toUpperCase();
}

// ---- sidebar layout ----------------------------------------------------------------------------

/** A window shorter than this cannot stack the nav rows above a usable session list. */
const SHORT_WINDOW_HEIGHT = 600;

export function resolveSidebarNavLayout(windowHeight: number): "rows" | "strip" {
  return windowHeight < SHORT_WINDOW_HEIGHT ? "strip" : "rows";
}

// ---- sidebar navigation ------------------------------------------------------------------------

/**
 * The rows Cmd+1…9 and Cmd+[ / ] walk, in sidebar order: each shown group's previewed rows (top-level
 * sessions only). Collapsed groups contribute nothing.
 */
export function sidebarSessionTargets(input: {
  groups: readonly { collapsed: boolean; preview: SidebarGroupVisibility }[];
}): SessionSelection[] {
  const ordered: SessionSelection[] = [];
  for (const group of input.groups) {
    if (group.collapsed) continue;
    for (const node of [...group.preview.leadingNodes, ...group.preview.visibleNodes])
      ordered.push({ serverId: node.serverId, sessionID: node.session.id });
  }
  return ordered;
}

/** The target `index` (0-based) for `session.navigate.index`, or a relative step from the current. */
export function resolveSessionTarget(
  targets: readonly SessionSelection[],
  move: { index: number } | { delta: number },
  current: SessionSelection | null,
): SessionSelection | null {
  let index: number;
  if ("index" in move) index = move.index;
  else {
    const at = current
      ? targets.findIndex((t) => t.serverId === current.serverId && t.sessionID === current.sessionID)
      : -1;
    if (at < 0) index = move.delta > 0 ? 0 : targets.length - 1;
    else index = (at + move.delta + targets.length) % targets.length;
  }
  return targets[index] ?? null;
}

/** A row's 1-based shortcut number (Cmd+1…9), or null past nine (`useSidebarShortcutNumber`). */
export function sidebarShortcutNumber(targets: readonly SessionSelection[], serverId: string, sessionID: string) {
  const index = targets.findIndex((t) => t.serverId === serverId && t.sessionID === sessionID);
  return index >= 0 && index < 9 ? index + 1 : null;
}

/**
 * A status group header's screen-reader label: a collapsed group also says how many sessions it holds
 * (`Done group, 23 sessions`); an open one is just its name (`Done group`).
 */
export function statusGroupAccessibilityLabel(label: string, collapsed: boolean, count: number): string {
  if (!collapsed) return `${label} group`;
  return `${label} group, ${count} ${count === 1 ? "session" : "sessions"}`;
}

// ---- Sidebar row backdrop ----------------------------------------------------------------------

export type SidebarSurfaceBackdrop = "surface-sidebar" | "surface-sidebar-hover" | "surface-sidebar-selected" | "surface2";

export function getSidebarRowBackdrop(input: { selected?: boolean; isHovered?: boolean }): SidebarSurfaceBackdrop {
  if (input.selected) return "surface-sidebar-selected";
  if (input.isHovered) return "surface-sidebar-hover";
  return "surface-sidebar";
}

// ---- Session metadata -------------------------------------------------------------------------

/** The current branch out of a `/api/vcs` answer (2.5.1: `{ location, data: { branch: { current } } }`). */
export function vcsCurrentBranch(answer: unknown): string {
  return branchOf(answer);
}

// ---- Row window (displayIndex) ----------------------------------------------------------------

/**
 * One line of the virtualized session list. The web row window indexes the same lines
 * (`displayIndex`): a status group's header, its previewed rows and "Show more" / "Show less" (no gap line: the
 * next header's own 12 pt top is the mockup's break). A collapsed group has its header and only the row it keeps in
 * view (`collapsedGroupPreview`). `block` names the group a line belongs to (`status:<bucket>`).
 */
export type SidebarEntry =
  | { kind: "status"; key: string; block: string; group: SidebarStatusGroup; collapsed: boolean }
  | { kind: "session"; key: string; block: string; node: SessionNode }
  | { kind: "more"; key: string; block: string; expanded: boolean; testID: string };

/** A status group as the list shows it: collapsed to its header, or its previewed rows. */
export interface SidebarEntryGroup {
  group: SidebarStatusGroup;
  collapsed: boolean;
  preview: SidebarGroupPreview;
}

/** The groups' lines in display order. */
export function buildSidebarEntries(groups: readonly SidebarEntryGroup[]): SidebarEntry[] {
  const entries: SidebarEntry[] = [];
  for (const { group, collapsed, preview } of groups) {
    const block = `status:${group.key}`;
    entries.push({ kind: "status", key: block, block, group, collapsed });
    // A collapsed group lists only the row it keeps in view (its preview's leading row), and no "Show more".
    const rows = collapsed ? preview.leadingNodes : [...preview.leadingNodes, ...preview.visibleNodes];
    for (const node of rows) entries.push({ kind: "session", key: sessionRowKey(node), block, node });
    if (!collapsed && preview.canToggle)
      entries.push({ kind: "more", key: `more:${block}`, block, expanded: preview.expanded, testID: `sidebar-status-more-${group.key}` });
  }
  return entries;
}
