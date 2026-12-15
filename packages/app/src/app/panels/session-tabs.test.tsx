// openSessionInSidePanel (agent-tracks.tsx openHiddenSubagent, use-parent-agent.ts open): a session tab in
// the route folder's panel, the tab already showing it, or the session's route where the panel can't.
//   nsh test src/app/panels/session-tabs.test.ts
import { Text } from "nsh";
import { expect, test } from "nsh/test";
import { resetNavigation, route } from "../navigation/router";
import { openSessionInSidePanel, SESSION_TAB_KIND } from "./session-tabs";
import { closeSidePanelTabs, openInSidePanel, sidePanel, type SidePanelScope } from "./side-panel-store";
import { registerPanelTabKind } from "./tab-kinds";

const SCOPE: SidePanelScope = { hostId: "local", folder: "/work/app", sessionId: null };
const FOLDER_ROUTE = { kind: "folder", hostId: "local", folder: SCOPE.folder } as const;

function reset() {
  closeSidePanelTabs(SCOPE, sidePanel(SCOPE).tabs.map((t) => t.id));
  resetNavigation(FOLDER_ROUTE);
}

test("without a registered session kind it opens the session's route", () => {
  reset();
  openSessionInSidePanel({ hostId: "local", sessionId: "ses_child" });
  expect(route()).toEqual({ kind: "session", hostId: "local", sessionId: "ses_child" });
  expect(sidePanel(SCOPE).tabs).toEqual([]);
});

test("with the kind it adds a session tab, shows the panel, and reuses the tab next time", () => {
  const off = registerPanelTabKind({ kind: SESSION_TAB_KIND, title: () => "Session", render: () => <Text>s</Text> });
  reset();
  openSessionInSidePanel({ hostId: "local", sessionId: "ses_child" });
  expect(route()).toEqual(FOLDER_ROUTE);
  const panel = sidePanel(SCOPE);
  expect(panel.tabs.map((t) => t.target)).toEqual([{ kind: SESSION_TAB_KIND, hostId: "local", sessionID: "ses_child" }]);
  expect(panel.activeTabId).toBe(panel.tabs[0]!.id);
  expect(panel.open).toBe(true);
  openInSidePanel({ scope: SCOPE, target: { kind: "files" } });
  openSessionInSidePanel({ hostId: "local", sessionId: "ses_child" });
  expect(sidePanel(SCOPE).tabs.length).toBe(1);
  expect(sidePanel(SCOPE).activeTabId).toBe(panel.tabs[0]!.id);
  // Another host's session has no place in this folder's panel: its route opens.
  openSessionInSidePanel({ hostId: "buildbox", sessionId: "ses_far" });
  expect(route()).toEqual({ kind: "session", hostId: "buildbox", sessionId: "ses_far" });
  off();
});

test("a side chat's tab showing the session is reused", () => {
  const off = registerPanelTabKind({ kind: SESSION_TAB_KIND, title: () => "Session", render: () => <Text>s</Text> });
  reset();
  const side = openInSidePanel({ scope: SCOPE, target: { kind: "side-chat", hostId: "local", sessionID: "ses_fork", ownerSessionID: "ses_1" } });
  openInSidePanel({ scope: SCOPE, target: { kind: "files" } });
  openSessionInSidePanel({ hostId: "local", sessionId: "ses_fork" });
  expect(sidePanel(SCOPE).tabs.length).toBe(1);
  expect(sidePanel(SCOPE).activeTabId).toBe(side);
  off();
});