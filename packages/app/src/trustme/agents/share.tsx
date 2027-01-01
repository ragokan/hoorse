// Sharing (`trustme.agent.share`): the owner decides, per person, who else may see and edit the agent; everyone else
// reads who owns it. Used by the share dialog (the sidebar's share buttons call `openShare`) and the settings sheet.
// Rendered once in the overlay layer, with the settings sheet and the new-agent dialog (registerShareOverlay).
import { cleanup, signal } from "nsh";
import { registerOverlay } from "../../app";
import type { HostStore } from "../../core";
import { Button, Dialog, UiText } from "../../ui";
import { TrustmeNewAgentHost } from "./new-agent/dialog";
import { loadSettings } from "./settings/load";
import { SharingSection } from "./settings/sharing";
import { TrustmeSettingsHost } from "./settings/sheet";
import { trustmeAgents } from "./store";

interface ShareTarget {
  id: number;
  host: HostStore;
  directory: string;
}
let nextId = 1;
const target = signal<ShareTarget | null>(null);
const open = signal(false);

export function openShare(host: HostStore, agent: { directory: string }): void {
  target.set({ id: nextId++, host, directory: agent.directory });
  open.set(true);
}

function closeShare(): void {
  open.set(false);
}

function clearShare(id: number): void {
  if (target()?.id === id) target.set(null);
}

export function TrustmeShareHost() {
  return (
    <Each of={target() ? [target()!] : []} key={(value) => String(value.id)}>
      {(value) => (
        <ShareDialog host={value().host} directory={value().directory} open={open()} onClose={closeShare} onDismiss={() => clearShare(value().id)} />
      )}
    </Each>
  );
}

/** The overlay layer's Trustme sheets: sharing, agent settings and the new agent dialog. */
export function registerShareOverlay(): () => void {
  return registerOverlay(() => (
    <>
      <TrustmeShareHost />
      <TrustmeSettingsHost />
      <TrustmeNewAgentHost />
    </>
  ));
}

function ShareDialog(props: { host: HostStore; directory: string; open: boolean; onClose: () => void; onDismiss: () => void }) {
  const agents = trustmeAgents(props.host);
  cleanup(agents.retain());
  const loaded = loadSettings(props.host, props.directory);
  cleanup(loaded.dispose);
  const name = () => loaded.settings()?.name ?? agents.find(props.directory)?.name ?? "Helper";
  return (
    <Dialog
      open={props.open}
      onClose={props.onClose}
      onDismiss={props.onDismiss}
      title={"Sharing · " + name()}
      subtitle="Who can see and change this helper"
      testID="trustme-share-dialog"
      footerAlign="stack"
      footer={
        <Button variant="secondary" testID="trustme-share-done" onPress={props.onClose}>
          Done
        </Button>
      }
    >
      <If
        when={loaded.settings()}
        else={
          <UiText size="sm" color={loaded.error() ? "destructive-text" : "foreground-muted"} testID="trustme-share-status">
            {loaded.error() ?? "Loading..."}
          </UiText>
        }
      >
        {(settings) => <SharingSection host={props.host} settings={settings()} />}
      </If>
    </Dialog>
  );
}
