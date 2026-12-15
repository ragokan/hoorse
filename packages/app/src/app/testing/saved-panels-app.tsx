// Reads the saved side panels (loadSidePanels) from the storage a test seeds, and shows what it read:
// the panels of two folders on the local host (tab ids / active tab / open) and the column's width.
// For src/app/panels/saved-panels.test.tsx.
import { mount, signal, Text, View } from "nsh";
import { loadSidePanels, shownSidePanelWidth, sidePanel } from "../panels/side-panel-store";

const loaded = signal(false);
void loadSidePanels().then(() => loaded.set(true));

function describe(folder: string, sessionId: string | null = null): string {
  const panel = sidePanel({ hostId: "local", folder, sessionId });
  return `${panel.tabs.map((tab) => tab.id).join(",") || "-"}/${panel.activeTabId}/${panel.open}`;
}

mount(() => (
  <View class="p-4">
    <Text>
      {loaded() ? `a:${describe("/work/a")} b:${describe("/work/b")} width:${shownSidePanelWidth(0)}` : "loading"}
    </Text>
    {/* A session's own panel in folder a. */}
    <Text>{loaded() ? `s:${describe("/work/a", "ses_s")}` : "loading"}</Text>
  </View>
));