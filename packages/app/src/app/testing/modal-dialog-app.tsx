// A minimal host for src/app/modal-dialog.test.tsx: a ui Dialog and a Lightbox over probes naming
// whether a modal overlay is open and whether a shell shortcut (mod+b) is allowed under one.
import { computed, mount, signal, Text, View } from "nsh";
import { modalOverlayOpen, overlayAllowsShortcut } from "../input/overlay-keys";
import { Button, Dialog, Lightbox } from "../../ui";
import { resetNavigation } from "../navigation/router";

const dialogOpen = signal(false);
const image = signal(false);

resetNavigation({ kind: "session", hostId: "local", sessionId: "ses_one" });

function Probes() {
  const modal = computed(() => modalOverlayOpen());
  const allowed = computed(() => overlayAllowsShortcut("sidebar.toggle.both", "mod+b"));
  return (
    <View class="flex-1 items-center justify-center gap-2">
      <Text testID="modal-state">{`modal:${modal()} mod-b-allowed:${allowed()}`}</Text>
      <Button testID="open-dialog" onPress={() => dialogOpen.set(true)}>
        Open dialog
      </Button>
      <Button testID="open-lightbox" onPress={() => image.set(true)}>
        Open lightbox
      </Button>
      <Dialog open={dialogOpen()} onClose={() => dialogOpen.set(false)} title="Probe dialog">
        <Text>Dialog body</Text>
      </Dialog>
      <Lightbox source={image() ? { type: "uri", uri: "asset:/probe.png" } : null} onClose={() => image.set(false)} />
    </View>
  );
}

mount(() => <Probes />);
