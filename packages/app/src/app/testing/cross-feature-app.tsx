// The fixture app plus probes for the cross-feature commands (Reveal in Files, Add to chat). For src/app/cross-feature.test.tsx.
import { mount, signal, Text, View } from "nsh";
import { createFixtureCore } from "../../core/fixtures";
import { activeSidePanelScope } from "../panels/active";
import { openInSidePanel, sidePanel } from "../panels/side-panel-store";
import { registerPanelTabKind } from "../panels/tab-kinds";
import { addFileToChat, addToChatCommand, canAddToChat, revealInFilesCommand, revealInFilesTab } from "../feature-commands";
import { HoorseApp } from "../root";

registerPanelTabKind<{ kind: "probe"; name: string }>({
  kind: "probe",
  title: (target) => target.name,
  icon: () => "file",
  render: () => <Text testID="probe-count">probe</Text>,
});

const reveals = signal<string[]>([]);
revealInFilesCommand.handle((request) => {
  reveals.set([...reveals(), `${request.path} expand:${request.expand}`]);
});
const chats = signal<string[]>([]);
const results = signal("");

function button(id: string, label: string, onPress: () => void) {
  return (
    <View testID={id} role="button" onPress={onPress}>
      <Text>{label}</Text>
    </View>
  );
}

function Probes() {
  const scope = () => activeSidePanelScope();
  return (
    <View class="absolute bottom-2 left-2 gap-1">
      <Text>{`active:${scope() ? sidePanel(scope()!).activeTabId : "-"}`}</Text>
      <Text>{`reveals:${reveals().join("|")}`}</Text>
      <Text>{`chats:${chats().join("|")}`}</Text>
      <Text>{`can-add:${scope() ? canAddToChat(scope()!) : "-"}`}</Text>
      <Text>{`results:${results()}`}</Text>
      {button("open-probe", "open probe", () => {
        const s = scope();
        if (s) openInSidePanel({ scope: s, target: { kind: "probe", name: "Probe" } });
      })}
      {button("reveal", "reveal", () => {
        const s = scope();
        if (!s) return;
        const inside = revealInFilesTab(s, `${s.folder}/src/a.ts`, { expand: true });
        const outside = revealInFilesTab(s, "/etc/hosts");
        results.set(`reveal inside:${inside} outside:${outside}`);
      })}
      {button("install-chat", "install chat", () => {
        addToChatCommand.handle((request) => {
          const sel = request.selection.kind === "line_range" ? `${request.selection.startLine}-${request.selection.endLine}` : "whole";
          chats.set([...chats(), `${request.session.hostId}/${request.session.sessionId} ${request.path} ${sel} in:${request.folder === scope()?.folder}`]);
        });
      })}
      {button("add-to-chat", "add to chat", () => {
        const s = scope();
        if (!s) return;
        const whole = addFileToChat(s, "src/a.ts");
        const lines = addFileToChat(s, `${s.folder}/src/b.ts`, { selection: { kind: "line_range", startLine: 3, endLine: 9 } });
        const outside = addFileToChat(s, "../other.ts");
        results.set(`chat whole:${whole} lines:${lines} outside:${outside}`);
      })}
    </View>
  );
}

mount(() => (
  <HoorseApp core={createFixtureCore()}>
    <Probes />
  </HoorseApp>
));