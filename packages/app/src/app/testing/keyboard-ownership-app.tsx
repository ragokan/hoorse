// The fixture app plus probes for overlay key ownership (a modal claim, its allowed actions), the
// multi OverlaySlot and a focus region whose Cmd+A works only while the focus is inside it (History's
// list). For src/app/keyboard-ownership.test.tsx.
import { mount, signal, Text, View, type ViewRef } from "nsh";
import { createFixtureCore } from "../../core/fixtures";
import { Button, Dialog } from "../../ui";
import { registerAction } from "../actions/registry";
import { createFocusRegion, FocusRegionView } from "../input/focus-region";
import { overlayOwnsKey } from "../input/overlay-keys";
import { OverlaySlot } from "../layout/slots";
import { route } from "../navigation/router";
import { HoorseApp } from "../root";

const modalOpen = signal(false);
const allowSettings = signal(false);
const regionShown = signal(false);
const selectAlls = signal(0);
const region = createFocusRegion();
let elsewhere: ViewRef | null = null;

OverlaySlot.register(() => <Text testID="slot-a">slot a</Text>);
OverlaySlot.register(() => <Text testID="slot-b">slot b</Text>);

// History's Select all: bound only while the focus is inside the list.
registerAction({ id: "history.select-all", when: () => region.owns(), run: () => selectAlls.set(selectAlls() + 1) });

function ModalProbe() {
  return (
    <Dialog
      open={modalOpen()}
      overlayClaim={{ modal: true, allowedActions: allowSettings() ? ["settings.toggle"] : [] }}
      onClose={() => modalOpen.set(false)}
      title="Modal probe"
    >
      <Text>Modal body</Text>
    </Dialog>
  );
}

function Probes() {
  return (
    <View class="absolute bottom-2 left-2 gap-1 bg-surface1 p-2">
      <Text testID="ownership-state">
        {`route:${route().kind} modal:${modalOpen()} owns-escape:${overlayOwnsKey("escape")} owns-mod-n:${overlayOwnsKey("mod+n")} region:${region.owns()} select-all:${selectAlls()}`}
      </Text>
      <Button testID="open-modal" onPress={() => { allowSettings.set(false); modalOpen.set(true); }}>Modal</Button>
      <Button testID="open-modal-allowing" onPress={() => { allowSettings.set(true); modalOpen.set(true); }}>Modal allowing Settings</Button>
      <Button testID="show-region" onPress={() => regionShown.set(true)}>Show region</Button>
      <Button testID="focus-region" onPress={() => region.focus()}>Focus region</Button>
      <Button testID="focus-elsewhere" onPress={() => elsewhere?.focus()}>Focus elsewhere</Button>
      <View focusable ref={(node: ViewRef) => (elsewhere = node)} class="h-4 w-4" />
      <If when={regionShown()}>
        <FocusRegionView region={region} focusOnMount class="h-8 w-40 bg-surface2">
          <Text>Rows</Text>
        </FocusRegionView>
      </If>
      <ModalProbe />
    </View>
  );
}

mount(() => (
  <HoorseApp core={createFixtureCore()}>
    <Probes />
  </HoorseApp>
));
