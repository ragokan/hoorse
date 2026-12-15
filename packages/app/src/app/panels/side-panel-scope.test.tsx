// Per-session side panel state (folder-tabs/model.ts buildFolderTabPersistenceKey, the exact
// {serverId, folderId, sessionID} scope): two sessions in one folder have separate file tabs,
// preview tab, active tab and open flag, and a folder screen's panel (sessionId null) is its own.
//   nsh test src/app/panels/side-panel-scope.test.tsx
import { expect, test } from "nsh/test";
import {
  closeSidePanelTabs,
  openInSidePanel,
  selectSidePanelTab,
  setSidePanelOpen,
  sidePanel,
  type SidePanelScope,
} from "./side-panel-store";

const A: SidePanelScope = { hostId: "local", folder: "/work/app", sessionId: "ses_a" };
const B: SidePanelScope = { hostId: "local", folder: "/work/app", sessionId: "ses_b" };
const FOLDER: SidePanelScope = { hostId: "local", folder: "/work/app", sessionId: null };

test("sessions in one folder keep separate panels: tabs, selection, preview and open state", () => {
  // A's panel: a file tab, shown in preview, column open.
  const tabA = openInSidePanel({ scope: A, target: { kind: "file", path: "src/a.ts" }, preview: true });
  expect(sidePanel(A).tabs.map((t) => t.id)).toEqual([tabA]);
  expect(sidePanel(A).activeTabId).toBe(tabA);
  expect(sidePanel(A).previewTabId).toBe(tabA);
  expect(sidePanel(A).open).toBe(true);
  // B and the folder screen see none of it.
  expect(sidePanel(B).tabs).toEqual([]);
  expect(sidePanel(B).activeTabId).toBe("files");
  expect(sidePanel(B).previewTabId).toBeNull();
  expect(sidePanel(B).open).toBe(false);
  expect(sidePanel(FOLDER).tabs).toEqual([]);
  expect(sidePanel(FOLDER).open).toBe(false);

  // B opens its own file (not A's preview tab) and closes its column: A is untouched.
  const tabB = openInSidePanel({ scope: B, target: { kind: "file", path: "src/b.ts" }, preview: true });
  expect(tabB).not.toBe(tabA);
  expect(sidePanel(B).tabs.map((t) => t.target.path)).toEqual(["src/b.ts"]);
  setSidePanelOpen(B, false);
  selectSidePanelTab(B, "files");
  expect(sidePanel(A).activeTabId).toBe(tabA);
  expect(sidePanel(A).open).toBe(true);

  // Closing A's tab leaves B's tab and the folder panel alone.
  closeSidePanelTabs(A, [tabA]);
  expect(sidePanel(A).tabs).toEqual([]);
  expect(sidePanel(B).tabs.map((t) => t.id)).toEqual([tabB]);
});
