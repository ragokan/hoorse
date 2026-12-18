// Unit tests of the sidebar's pure logic (logic.ts). The settled-activity
// rule and the Dock badge's count are the Core's (src/core/model/status.test.ts).
//   nsh test src/features/sidebar/logic.test.ts
import { expect, test } from "nsh/test";
import type { SessionNode, SidebarStatusGroup } from "../../core";
import {
  buildSidebarEntries,
  collapsedGroupPreview,
  getSidebarRowBackdrop,
  sessionRowKey,
  isActiveRoot,
  projectInitial,
  resolveSessionTarget,
  resolveSidebarNavLayout,
  type SessionSelection,
  selectMetaRowItems,
  selectSidebarGroupVisibility,
  sidebarSessionTargets,
  sidebarShortcutNumber,
  statusGroupAccessibilityLabel,
} from "./logic";
import { branchOf } from "../../core/model/git";

function node(id: string, children: SessionNode[] = [], serverId = "local"): SessionNode {
  return {
    serverId,
    session: { id, projectID: "p", title: id, time: { created: 0, updated: 0 }, location: { directory: "/d" } } as SessionNode["session"],
    children,
  };
}

test("a group shows seven rows, active roots past them, and hoists the selected row", () => {
  const nodes = Array.from({ length: 10 }, (_, i) => node(`s${i}`));
  const collapsed = selectSidebarGroupVisibility({ nodes, expanded: false, selection: null, activeRoots: new Set() });
  expect(collapsed.visibleNodes.map((n) => n.session.id)).toEqual(["s0", "s1", "s2", "s3", "s4", "s5", "s6"]);
  expect(collapsed.canToggle).toBe(true);
  const active = selectSidebarGroupVisibility({ nodes, expanded: false, selection: null, activeRoots: new Set([nodes[8]!]) });
  expect(active.visibleNodes.map((n) => n.session.id)).toContain("s8");
  const selected = selectSidebarGroupVisibility({
    nodes,
    expanded: false,
    selection: { serverId: "local", sessionID: "s9" },
    activeRoots: new Set(),
  });
  expect(selected.leadingNodes.map((n) => n.session.id)).toEqual(["s9"]);
  const expanded = selectSidebarGroupVisibility({ nodes, expanded: true, selection: null, activeRoots: new Set() });
  expect(expanded.visibleNodes).toHaveLength(10);
  expect(expanded.leadingNodes).toHaveLength(0);
  const short = selectSidebarGroupVisibility({ nodes: nodes.slice(0, 3), expanded: false, selection: null, activeRoots: new Set() });
  expect(short.canToggle).toBe(false);
});

test("active roots: every bucket but done and unknown; idle only where Mark as done exists", () => {
  expect(isActiveRoot("running", false)).toBe(true);
  expect(isActiveRoot("needs_input", false)).toBe(true);
  expect(isActiveRoot("idle", false)).toBe(false);
  expect(isActiveRoot("idle", true)).toBe(true);
  expect(isActiveRoot("done", true)).toBe(false);
  expect(isActiveRoot("unknown", true)).toBe(false);
});

test("meta items: host, project, branch, each only when it has a value", () => {
  expect(selectMetaRowItems({ currentBranch: "main", projectName: "Aurora", hasHostBadge: true })).toEqual([
    { kind: "host" },
    { kind: "project", name: "Aurora" },
    { kind: "branch", name: "main" },
  ]);
  expect(selectMetaRowItems({ currentBranch: "", projectName: "Aurora", hasHostBadge: false })).toEqual([
    { kind: "project", name: "Aurora" },
  ]);
});

test("project badge initials", () => {
  expect(projectInitial("aurora")).toBe("A");
  expect(projectInitial("code/harbor-api")).toBe("H");
  expect(projectInitial("/")).toBe("/");
});

test("a window shorter than 600 shows the nav as a strip", () => {
  expect(resolveSidebarNavLayout(599)).toBe("strip");
  expect(resolveSidebarNavLayout(600)).toBe("rows");
});

test("session targets follow the display order of top-level rows and skip collapsed groups", () => {
  const a = node("a", [node("a1")]);
  const b = node("b");
  const c = node("c");
  const preview = (nodes: SessionNode[]) => ({ leadingNodes: [], visibleNodes: nodes, canToggle: false });
  const targets = sidebarSessionTargets({
    groups: [
      { collapsed: false, preview: preview([a, b]) },
      { collapsed: true, preview: preview([c]) },
    ],
  });
  // A subagent has no row of its own: a's child is not a target.
  expect(targets.map((t) => t.sessionID)).toEqual(["a", "b"]);
  expect(resolveSessionTarget(targets, { index: 1 }, null)?.sessionID).toBe("b");
  expect(resolveSessionTarget(targets, { delta: 1 }, { serverId: "local", sessionID: "b" })?.sessionID).toBe("a");
  expect(resolveSessionTarget(targets, { delta: -1 }, null)?.sessionID).toBe("b");
  expect(sidebarShortcutNumber(targets, "local", "b")).toBe(2);
});

test("a collapsed group's label says how many sessions it holds; an open one is its name alone", () => {
  expect(statusGroupAccessibilityLabel("Done", true, 23)).toBe("Done group, 23 sessions");
  expect(statusGroupAccessibilityLabel("Done", true, 1)).toBe("Done group, 1 session");
  expect(statusGroupAccessibilityLabel("Done", false, 23)).toBe("Done group");
  expect(statusGroupAccessibilityLabel("Pinned", true, 2)).toBe("Pinned group, 2 sessions");
});

test("branch answers: the current branch of a 2.5.1 `/api/vcs` answer", () => {
  expect(branchOf({ data: { branch: { current: "main" } } })).toBe("main");
  // The bare and string-branch shapes are not 2.5.1; both read as no branch.
  expect(branchOf({ branch: "main" })).toBe("");
  expect(branchOf(null)).toBe("");
});

// ---- virtualized list lines (displayIndex) -------------------------

const preview = (visibleNodes: SessionNode[], canToggle = false, expanded = false, leadingNodes: SessionNode[] = []) => ({
  leadingNodes,
  visibleNodes,
  canToggle,
  expanded,
});

test("a collapsed Done group keeps only the row holding the selection in view; no other group keeps one", () => {
  const rows = [node("d1"), node("d2"), node("d3")];
  const done: SidebarStatusGroup = { key: "done", label: "Done", nodes: rows };
  const idle: SidebarStatusGroup = { key: "idle", label: "Idle", nodes: rows };
  const lines = (group: SidebarStatusGroup, selection: SessionSelection | null) =>
    buildSidebarEntries([{ group, collapsed: true, preview: collapsedGroupPreview({ group, selection }) }]).map(
      (entry) => entry.key,
    );
  // The selected row, and only it, under the header (the count is the header's, not the rows').
  expect(lines(done, { serverId: "local", sessionID: "d2" })).toEqual(["status:done", sessionRowKey(rows[1]!)]);
  // Another chat, the same chat on another host, or no selection: the header alone.
  expect(lines(done, { serverId: "local", sessionID: "d9" })).toEqual(["status:done"]);
  expect(lines(done, { serverId: "remote", sessionID: "d2" })).toEqual(["status:done"]);
  expect(lines(done, null)).toEqual(["status:done"]);
  // Only Done keeps a row: another collapsed group shows its header alone.
  expect(lines(idle, { serverId: "local", sessionID: "d2" })).toEqual(["status:idle"]);
  // Open, the group lists its own preview, every row.
  const open = buildSidebarEntries([{ group: done, collapsed: false, preview: preview(rows) }]);
  expect(open.map((entry) => entry.key)).toEqual(["status:done", ...rows.map((row) => sessionRowKey(row))]);
});

test("status lines: header keyed by bucket, the previewed rows, Show more; collapsed is a header", () => {
  const child = node("c1");
  const parent = node("p1", [child]);
  const lead = node("lead");
  const idle: SidebarStatusGroup = { key: "idle", label: "Idle", nodes: [parent, node("s2"), lead] };
  const done: SidebarStatusGroup = { key: "done", label: "Done", nodes: [node("s3")] };
  const entries = buildSidebarEntries([
    { group: idle, collapsed: false, preview: preview([parent, node("s2")], true, false, [lead]) },
    { group: done, collapsed: true, preview: preview([node("s3")]) },
  ]);
  expect(entries.map((entry) => entry.key)).toEqual([
    "status:idle",
    sessionRowKey(lead),
    sessionRowKey(parent),
    sessionRowKey(node("s2")),
    "more:status:idle",
    "status:done",
  ]);
  // No child rows: a parent's subagents list nowhere in the sidebar.
  expect(entries.some((entry) => entry.key === sessionRowKey(child))).toBe(false);
  const more = entries.find((entry) => entry.kind === "more");
  expect(more?.kind === "more" && more.testID).toBe("sidebar-status-more-idle");
  expect(entries.map((entry) => entry.block)).toEqual([...Array(5).fill("status:idle"), "status:done"]);
});

test("the pinned group is a status group: its header collapses the rows; none fold into Show more", () => {
  const pinned = [node("p1"), node("p2")];
  const group: SidebarStatusGroup = { key: "pinned", label: "Pinned", nodes: pinned };
  const shown = { ...preview(pinned), expanded: true };
  const open = buildSidebarEntries([{ group, collapsed: false, preview: shown }]);
  expect(open.map((entry) => entry.key)).toEqual(["status:pinned", sessionRowKey(pinned[0]!), sessionRowKey(pinned[1]!)]);
  const folded = buildSidebarEntries([{ group, collapsed: true, preview: shown }]);
  expect(folded.map((entry) => entry.key)).toEqual(["status:pinned"]);
  expect(folded[0]!.kind === "status" && folded[0]!.collapsed).toBe(true);
});

test("a selected row sits on the selected surface, a hovered one on the hover surface", () => {
  expect(getSidebarRowBackdrop({ selected: true, isHovered: true })).toBe("surface-sidebar-selected");
  expect(getSidebarRowBackdrop({ isHovered: true })).toBe("surface-sidebar-hover");
  expect(getSidebarRowBackdrop({})).toBe("surface-sidebar");
});
