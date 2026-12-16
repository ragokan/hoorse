// The fixed Git tab in the side-panel store: right after Files, before Work and the closable
// tabs, always shown (folder and session scopes), not closable, and opened by the Changes target
// without adding a duplicate closable tab.
//   nsh test src/app/panels/git-tab.test.ts
import { expect, test } from "nsh/test";
import {
  closeSidePanelTabs,
  fixedTabIdFor,
  fixedTabsShown,
  FILES_TAB_ID,
  isFixedTabId,
  openInSidePanel,
  orderedTabIds,
  selectRelativeSidePanelTab,
  selectSidePanelTab,
  setFixedTabShown,
  sidePanel,
  WORK_TAB_ID,
  type SidePanelScope,
} from "./side-panel-store";

const GIT = "git";

const scope = (folder: string, sessionId: string | null): SidePanelScope => ({ hostId: "local", folder, sessionId });

test("Git is a fixed tab right after Files, before Work and the closable tabs", () => {
  const s = scope("/work/git-ordering", "ses_a");
  expect(fixedTabIdFor({ kind: "changes" })).toBe(GIT);
  expect(isFixedTabId(GIT)).toBe(true);
  expect(isFixedTabId(FILES_TAB_ID)).toBe(true);
  expect(isFixedTabId(WORK_TAB_ID)).toBe(true);
  expect(orderedTabIds(sidePanel(s), fixedTabsShown(s))).toEqual([FILES_TAB_ID, GIT]);
  const tab = openInSidePanel({ scope: s, target: { kind: "file", path: "src/a.ts" } });
  expect(orderedTabIds(sidePanel(s), fixedTabsShown(s))).toEqual([FILES_TAB_ID, GIT, tab]);
  setFixedTabShown(s, WORK_TAB_ID, true);
  expect(orderedTabIds(sidePanel(s), fixedTabsShown(s))).toEqual([FILES_TAB_ID, GIT, WORK_TAB_ID, tab]);
  // A folder screen has Git too, even without Work.
  const folder = scope("/work/git-folder", null);
  expect(orderedTabIds(sidePanel(folder), fixedTabsShown(folder))).toEqual([FILES_TAB_ID, GIT]);
});

test("Git cannot be closed and keeps the selection when a close is attempted", () => {
  const s = scope("/work/git-close", "ses_a");
  const tab = openInSidePanel({ scope: s, target: { kind: "file", path: "src/a.ts" } });
  selectSidePanelTab(s, GIT);
  expect(sidePanel(s).activeTabId).toBe(GIT);
  closeSidePanelTabs(s, [GIT]);
  expect(sidePanel(s).tabs.map((t) => t.id)).toEqual([tab]);
  expect(sidePanel(s).activeTabId).toBe(GIT);
  selectSidePanelTab(s, tab);
  closeSidePanelTabs(s, [tab]);
  // Closing the last closable tab hands over to Git, the neighbour before Files.
  expect(sidePanel(s).activeTabId).toBe(GIT);
  expect(sidePanel(s).tabs).toEqual([]);
});

test("opening the Changes target focuses the fixed Git tab and never adds a duplicate", () => {
  const s = scope("/work/git-open", "ses_a");
  expect(openInSidePanel({ scope: s, target: { kind: "changes" }, reveal: false })).toBe(GIT);
  expect(openInSidePanel({ scope: s, target: { kind: "changes", repoRoot: "/work/git-open" }, reveal: false })).toBe(GIT);
  expect(sidePanel(s).activeTabId).toBe(GIT);
  expect(sidePanel(s).tabs).toEqual([]);
  selectSidePanelTab(s, FILES_TAB_ID);
  expect(sidePanel(s).activeTabId).toBe(FILES_TAB_ID);
  openInSidePanel({ scope: s, target: { kind: "changes" }, reveal: false });
  expect(sidePanel(s).activeTabId).toBe(GIT);
  expect(sidePanel(s).tabs).toEqual([]);
});

test("relative navigation goes Files, Git, Work, then the closable tabs", () => {
  const s = scope("/work/git-relative", "ses_a");
  const t1 = openInSidePanel({ scope: s, target: { kind: "file", path: "src/1.ts" } });
  selectSidePanelTab(s, FILES_TAB_ID);
  selectRelativeSidePanelTab(s, 1);
  expect(sidePanel(s).activeTabId).toBe(GIT);
  selectRelativeSidePanelTab(s, 1);
  expect(sidePanel(s).activeTabId).toBe(t1);
  selectRelativeSidePanelTab(s, 1);
  expect(sidePanel(s).activeTabId).toBe(FILES_TAB_ID);
  setFixedTabShown(s, WORK_TAB_ID, true);
  selectSidePanelTab(s, FILES_TAB_ID);
  selectRelativeSidePanelTab(s, 1);
  expect(sidePanel(s).activeTabId).toBe(GIT);
  selectRelativeSidePanelTab(s, 1);
  expect(sidePanel(s).activeTabId).toBe(WORK_TAB_ID);
  selectRelativeSidePanelTab(s, 1);
  expect(sidePanel(s).activeTabId).toBe(t1);
});
