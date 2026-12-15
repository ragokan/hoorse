// Reads the saved side panels with Work shown or hidden for /work/a's session (storage
// "@hoorse:dev/saved-work-shown": "1" shows Work before the load, "early" hides it before the load,
// "late" hides it after the load, as a session's summary settling after panels load) and prints the
// session's active tab and open flag. For src/app/panels/work-tab-saved.test.tsx.
import { mount, signal, Storage, Text, View } from "nsh";
import { loadSidePanels, setFixedTabShown, sidePanel, WORK_TAB_ID } from "../side-panel-store";

const scope = { hostId: "local", folder: "/work/a", sessionId: "ses_s" };
const loaded = signal(false);
void Storage.getItem("@hoorse:dev/saved-work-shown")
  .catch(() => null)
  .then(async (raw) => {
    const mode = raw ?? "early";
    if (mode === "1") setFixedTabShown(scope, WORK_TAB_ID, true);
    if (mode === "early") setFixedTabShown(scope, WORK_TAB_ID, false);
    await loadSidePanels();
    if (mode === "late") setFixedTabShown(scope, WORK_TAB_ID, false);
  })
  .then(() => loaded.set(true));

mount(() => (
  <View class="p-4">
    <Text testID="saved-work-read">
      {loaded() ? `${sidePanel(scope).activeTabId}/${sidePanel(scope).open}/${sidePanel(scope).tabs.map((t) => t.id).join(",") || "-"}` : "loading"}
    </Text>
  </View>
));
