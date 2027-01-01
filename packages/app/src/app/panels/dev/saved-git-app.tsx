// Reads the saved side panels (loadSidePanels) from seeded storage for the session scope, saves
// them once and prints what the session panel holds: active tab, closable tab ids
// and the shown tab order. For src/app/panels/git-tab-saved.test.tsx.
import { mount, signal, Text, View } from "nsh";
import { loadSidePanels, orderedTabIds, setSidePanelWidth, sidePanel } from "../side-panel-store";

const scope = { hostId: "local", folder: "/work/a", sessionId: "ses_s" };
const loaded = signal(false);
void loadSidePanels()
  .then(() => {
    setSidePanelWidth(500);
  })
  .then(() => loaded.set(true));

mount(() => (
  <View class="p-4">
    <Text testID="saved-git-read">
      {loaded()
        ? `${sidePanel(scope).activeTabId}|${sidePanel(scope).tabs.map((t) => t.id).join(",") || "-"}|${orderedTabIds(sidePanel(scope)).join(",")}`
        : "loading"}
    </Text>
  </View>
));
