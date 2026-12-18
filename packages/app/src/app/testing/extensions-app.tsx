// The fixture app plus probes for the shell's feature hooks: the modifier keys, the overlay layer, a
// side panel tab kind with a close guard. For src/app/extensions.test.tsx.
import { mount, Text, View } from "nsh";
import { createFixtureCore } from "../../core/fixtures";
import { confirmDialog } from "../../ui";
import { modifierKeys, shortcutBadgesVisible } from "../input/modifiers";
import { registerOverlay } from "../layout/slots";
import { activeSidePanelScope } from "../panels/active";
import { openInSidePanel } from "../panels/side-panel-store";
import { registerPanelTabKind } from "../panels/tab-kinds";
import { HoorseApp } from "../root";

registerOverlay(() => <Text testID="overlay-a">overlay a</Text>);
registerOverlay(() => <Text testID="overlay-b">overlay b</Text>);

registerPanelTabKind<{ kind: "probe"; name: string }>({
  kind: "probe",
  title: (target) => target.name,
  icon: () => "file",
  persist: false,
  render: (props) => <Text testID="probe-tab-body">{props.target().name}</Text>,
  beforeClose: () =>
    confirmDialog({ title: "Close probe?", confirmLabel: "Close probe", cancelLabel: "Keep probe" }),
});

function openProbe() {
  const scope = activeSidePanelScope();
  if (!scope) return;
  openInSidePanel({ scope, target: { kind: "probe", name: "Probe" } });
}

function Probes() {
  const mods = () => {
    const m = modifierKeys();
    return `meta:${m.meta} shift:${m.shift} alt:${m.alt} ctrl:${m.ctrl}`;
  };
  return (
    <View class="absolute bottom-2 right-2 gap-1">
      <Text testID="mods">{mods()}</Text>
      <Text>{shortcutBadgesVisible() ? "badges:on" : "badges:off"}</Text>
      <View testID="open-probe" role="button" onPress={openProbe}>
        <Text>open probe</Text>
      </View>
    </View>
  );
}

mount(() => (
  <HoorseApp core={createFixtureCore()}>
    <Probes />
  </HoorseApp>
));