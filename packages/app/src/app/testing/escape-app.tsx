// The integrated app (dev/FixtureApp.tsx: every feature on the fixture Core, SystemServices) plus
// probes in the overlay layer: a ui Menu, Popover and Dialog, a `confirmDialog`, a screen-style
// Escape binding of its own, and a button that registers an action (the shell re-binds its keys).
// For src/app/escape.test.tsx: Escape closes overlays before a shell shortcut takes it.
import { keymap, mount, signal, Text, View } from "nsh";
import { createFixtureCore } from "../../core/fixtures";
import { registerFeatures, SystemServices } from "../../features";
import { Button, confirmDialog, Dialog, Menu, MenuItem, Popover } from "../../ui";
import { registerAction } from "../actions/registry";
import { registerOverlay } from "../layout/slots";
import { route } from "../navigation/router";
import { HoorseApp } from "../root";

const core = createFixtureCore();
registerFeatures(core);

const dialogOpen = signal(false);
const menuOpen = signal(false);
const popoverOpen = signal(false);
const confirm = signal("none");
const ownEscapes = signal(0);
let unbindOwn: (() => void) | null = null;
let bumps = 0;

registerOverlay(() => (
  <View class="absolute bottom-2 right-2 gap-1 bg-surface1 p-2">
    <Text testID="escape-state">
      {`route:${route().kind} dialog:${dialogOpen()} menu:${menuOpen()} popover:${popoverOpen()} confirm:${confirm()} own:${ownEscapes()}`}
    </Text>
    <Button testID="open-dialog" onPress={() => dialogOpen.set(true)}>
      Open dialog
    </Button>
    <Menu
      trigger={<Button testID="open-menu">Open menu</Button>}
      open={menuOpen()}
      onOpenChange={(open) => menuOpen.set(open)}
    >
      <MenuItem label="Probe item" onSelect={() => {}} />
    </Menu>
    <Popover
      trigger={<Button testID="open-popover">Open popover</Button>}
      open={popoverOpen()}
      onOpenChange={(open) => popoverOpen.set(open)}
      class="p-3"
    >
      <Text>Popover body</Text>
    </Popover>
    <Button
      testID="open-confirm"
      onPress={() => {
        confirm.set("open");
        void confirmDialog({ title: "Probe confirm" }).then((ok) => confirm.set(String(ok)));
      }}
    >
      Confirm
    </Button>
    <Button
      testID="own-escape"
      onPress={() => {
        if (unbindOwn) {
          unbindOwn();
          unbindOwn = null;
        } else unbindOwn = keymap.bind("escape", () => ownEscapes.set(ownEscapes() + 1), { when: "notEditing" });
      }}
    >
      Own Escape
    </Button>
    <Button testID="bump" onPress={() => registerAction({ id: `probe.bump-${bumps++}`, shortcut: null, run: () => {} })}>
      Register an action
    </Button>
    <Dialog open={dialogOpen()} onClose={() => dialogOpen.set(false)} title="Probe dialog">
      <Text>Dialog body</Text>
    </Dialog>
  </View>
));

mount(() => (
  <HoorseApp core={core}>
    <SystemServices />
  </HoorseApp>
));