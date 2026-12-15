// The panel state after the sidebar-width migration marker is stored: a deliberate 320 stays.
//   nsh test src/app/layout/panel-state.migrated.test.ts
import { Storage } from "nsh";
import { expect, test } from "nsh/test";
import { STORAGE_KEYS } from "../storage";
import { loadPanelState, panelState } from "./panel-state";

test("a load with the marker keeps a stored 320", async () => {
  await Storage.setItem("@hoorse:app/panel-state-width", "1");
  await Storage.setItem(
    STORAGE_KEYS.panelState,
    JSON.stringify({ agentListOpen: true, focusModeEnabled: false, sidebarWidth: 320 }),
  );
  await loadPanelState();
  expect(panelState().sidebarWidth).toBe(320);
});
