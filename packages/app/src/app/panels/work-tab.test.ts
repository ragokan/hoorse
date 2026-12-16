// The fixed Work tab in the side-panel store: shown after Files and Git and before closable tabs for a
// session scope with content, hidden for a folder scope, falling back to Files when it leaves while
// selected, and saved panels that name Work still load.
//   nsh test src/app/panels/work-tab.test.ts
import { expect, test } from "nsh/test";
import {
  closeSidePanelTabs,
  fixedTabIdFor,
  fixedTabsShown,
  FILES_TAB_ID,
  GIT_TAB_ID,
  isFixedTabId,
  openInSidePanel,
  orderedTabIds,
  purgeSidePanel,
  selectRelativeSidePanelTab,
  selectSidePanelTab,
  setFixedTabShown,
  sidePanel,
  WORK_TAB_ID,
  type SidePanelScope,
} from "./side-panel-store";

const scope = (folder: string, sessionId: string | null): SidePanelScope => ({ hostId: "local", folder, sessionId });

test("fixedTabIdFor and isFixedTabId know Work; Work comes after Files and Git and before closable tabs", () => {
  const s = scope("/work/ordering", "ses_a");
  expect(fixedTabIdFor({ kind: "work" })).toBe(WORK_TAB_ID);
  expect(fixedTabIdFor({ kind: "files" })).toBe(FILES_TAB_ID);
  expect(fixedTabIdFor({ kind: "file", path: "a.ts" })).toBeNull();
  expect(isFixedTabId(WORK_TAB_ID)).toBe(true);
  expect(isFixedTabId(FILES_TAB_ID)).toBe(true);
  expect(isFixedTabId(GIT_TAB_ID)).toBe(true);
  expect(isFixedTabId("tab_x")).toBe(false);
  const tab = openInSidePanel({ scope: s, target: { kind: "file", path: "src/a.ts" } });
  expect(sidePanel(s).tabs.map((t) => t.id)).toEqual([tab]);
  expect(orderedTabIds(sidePanel(s), fixedTabsShown(s))).toEqual([FILES_TAB_ID, GIT_TAB_ID, tab]);
  setFixedTabShown(s, WORK_TAB_ID, true);
  expect(fixedTabsShown(s).has(WORK_TAB_ID)).toBe(true);
  expect(orderedTabIds(sidePanel(s), fixedTabsShown(s))).toEqual([FILES_TAB_ID, GIT_TAB_ID, WORK_TAB_ID, tab]);
  // Work is fixed: never in the closable list, never closable.
  selectSidePanelTab(s, WORK_TAB_ID);
  expect(sidePanel(s).activeTabId).toBe(WORK_TAB_ID);
  closeSidePanelTabs(s, [WORK_TAB_ID]);
  expect(sidePanel(s).tabs.map((t) => t.id)).toEqual([tab]);
  expect(sidePanel(s).activeTabId).toBe(WORK_TAB_ID);
});

test("a folder scope has no Work tab even when asked to show it", () => {
  const s = scope("/work/folder", null);
  expect(fixedTabIdFor({ kind: "work" })).toBe(WORK_TAB_ID);
  setFixedTabShown(s, WORK_TAB_ID, true);
  expect(fixedTabsShown(s).has(WORK_TAB_ID)).toBe(false);
  expect(orderedTabIds(sidePanel(s), fixedTabsShown(s))).toEqual([FILES_TAB_ID, GIT_TAB_ID]);
});

test("Work is per scope and can be selected only while shown", () => {
  const a = scope("/work/per-scope", "ses_a");
  const b = scope("/work/per-scope", "ses_b");
  selectSidePanelTab(a, WORK_TAB_ID);
  expect(sidePanel(a).activeTabId).toBe(FILES_TAB_ID);
  setFixedTabShown(a, WORK_TAB_ID, true);
  expect(fixedTabsShown(b).has(WORK_TAB_ID)).toBe(false);
  selectSidePanelTab(a, WORK_TAB_ID);
  expect(sidePanel(a).activeTabId).toBe(WORK_TAB_ID);
  expect(sidePanel(b).activeTabId).toBe(FILES_TAB_ID);
});

test("Work disappearing while selected falls back to Files", () => {
  const s = scope("/work/fallback", "ses_a");
  setFixedTabShown(s, WORK_TAB_ID, true);
  selectSidePanelTab(s, WORK_TAB_ID);
  expect(sidePanel(s).activeTabId).toBe(WORK_TAB_ID);
  setFixedTabShown(s, WORK_TAB_ID, false);
  expect(sidePanel(s).activeTabId).toBe(FILES_TAB_ID);
  expect(orderedTabIds(sidePanel(s), fixedTabsShown(s))).toEqual([FILES_TAB_ID, GIT_TAB_ID]);
});

test("relative navigation goes through Git and Work only while Work is shown", () => {
  const s = scope("/work/relative", "ses_a");
  const t1 = openInSidePanel({ scope: s, target: { kind: "file", path: "src/1.ts" } });
  const t2 = openInSidePanel({ scope: s, target: { kind: "file", path: "src/2.ts" } });
  selectSidePanelTab(s, FILES_TAB_ID);
  selectRelativeSidePanelTab(s, 1);
  expect(sidePanel(s).activeTabId).toBe(GIT_TAB_ID);
  selectRelativeSidePanelTab(s, 1);
  expect(sidePanel(s).activeTabId).toBe(t1);
  setFixedTabShown(s, WORK_TAB_ID, true);
  selectSidePanelTab(s, FILES_TAB_ID);
  selectRelativeSidePanelTab(s, 1);
  expect(sidePanel(s).activeTabId).toBe(GIT_TAB_ID);
  selectRelativeSidePanelTab(s, 1);
  expect(sidePanel(s).activeTabId).toBe(WORK_TAB_ID);
  selectRelativeSidePanelTab(s, 1);
  expect(sidePanel(s).activeTabId).toBe(t1);
  selectRelativeSidePanelTab(s, 1);
  expect(sidePanel(s).activeTabId).toBe(t2);
  selectRelativeSidePanelTab(s, 1);
  expect(sidePanel(s).activeTabId).toBe(FILES_TAB_ID);
});

test("closing a tab next to Work hands over along the shown order", () => {
  const s = scope("/work/close", "ses_a");
  setFixedTabShown(s, WORK_TAB_ID, true);
  const t1 = openInSidePanel({ scope: s, target: { kind: "file", path: "src/1.ts" } });
  selectSidePanelTab(s, t1);
  closeSidePanelTabs(s, [t1]);
  expect(sidePanel(s).activeTabId).toBe(WORK_TAB_ID);
  expect(sidePanel(s).tabs).toEqual([]);
});

test("opening the Work target selects the Work tab while it is shown, else Files", () => {
  const s = scope("/work/open", "ses_a");
  expect(openInSidePanel({ scope: s, target: { kind: "work" }, reveal: false })).toBe(FILES_TAB_ID);
  expect(sidePanel(s).activeTabId).toBe(FILES_TAB_ID);
  setFixedTabShown(s, WORK_TAB_ID, true);
  expect(openInSidePanel({ scope: s, target: { kind: "work" }, reveal: false })).toBe(WORK_TAB_ID);
  expect(sidePanel(s).activeTabId).toBe(WORK_TAB_ID);
});

test("purging a scope forgets whether its Work tab was shown", () => {
  const s = scope("/work/purge", "ses_a");
  setFixedTabShown(s, WORK_TAB_ID, true);
  expect(fixedTabsShown(s).has(WORK_TAB_ID)).toBe(true);
  purgeSidePanel(s);
  expect(fixedTabsShown(s).has(WORK_TAB_ID)).toBe(false);
  expect(orderedTabIds(sidePanel(s), fixedTabsShown(s))).toEqual([FILES_TAB_ID, GIT_TAB_ID]);
});
