// A minimal host for src/app/modal-dialog.test.tsx: a ui Dialog and a Lightbox over probes naming
// whether a modal overlay is open and whether a shell shortcut (mod+b) is allowed under one.
import { computed, host, mount, signal, Text, View } from "nsh";
import { modalOverlayOpen, overlayAllowsShortcut } from "../input/overlay-keys";
import { Button, confirmDialog, ConfirmDialogHost, Dialog, Lightbox } from "../../ui";
import { navigate, resetNavigation } from "../navigation/router";

const dialogOpen = signal(false);
const image = signal(false);
const answer = signal<boolean | null>(null);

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
      <Button testID="ask-confirmation" onPress={() => void confirmDialog({ title: "Page action" }).then((value) => answer.set(value))}>
        Ask
      </Button>
      <Text>{`answer:${answer()}`}</Text>
      <Dialog open={dialogOpen()} onClose={() => dialogOpen.set(false)} title="Probe dialog">
        <Text>Dialog body</Text>
      </Dialog>
      <Lightbox source={image() ? { type: "uri", uri: "asset:/probe.png" } : null} onClose={() => image.set(false)} />
      <ConfirmDialogHost />
    </View>
  );
}

// Two questions at once: they show one at a time, in the order asked.
host.on("dev.modal.ask-two", () => {
  void confirmDialog({ title: "First question" });
  void confirmDialog({ title: "Second question" });
});
host.on("dev.modal.leave-page", () => navigate({ kind: "session", hostId: "local", sessionId: "ses_two" }));

mount(() => <Probes />);
