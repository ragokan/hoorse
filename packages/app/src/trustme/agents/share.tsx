// Sharing (`trustme.agent.share`): the owner decides, per person, who else may see and edit the agent; everyone else
// reads who owns it. Used by the share dialog (the sidebar's share buttons call `openShare`) and the settings sheet.
// Rendered once in the overlay layer, with the settings sheet and the new-agent dialog (registerShareOverlay).
import { cleanup, signal, View } from "nsh";
import { registerOverlay } from "../../app";
import type { HostStore } from "../../core";
import { Button, cx, Dialog, sizingClass, Switch, UiText } from "../../ui";
import { PersonAvatar } from "../people/avatar";
import { trustmePeople } from "../people/store";
import { TrustmeNewAgentHost } from "./new-agent/dialog";
import { loadSettings } from "./settings/load";
import { refreshAgents, shareWith } from "./settings/rpc";
import { TrustmeSettingsHost } from "./settings/sheet";
import type { AgentSettings } from "./settings/types";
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
  const name = () => loaded.settings()?.name ?? agents.find(props.directory)?.name ?? "Agent";
  return (
    <Dialog
      open={props.open}
      onClose={props.onClose}
      onDismiss={props.onDismiss}
      title={"Sharing · " + name()}
      subtitle="Who can see and edit this agent"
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

/** Owner: a switch per person. Anyone else with access: who owns it and who it is shared with, read only. */
export function SharingSection(props: { host: HostStore; settings: AgentSettings }) {
  const peopleStore = trustmePeople(props.host);
  cleanup(peopleStore.retain());
  const shared = signal<readonly string[]>(props.settings.sharedWith);
  const error = signal<string | null>(null);
  const busy = signal(false);
  const people = () => peopleStore.data()?.people ?? [];
  const nameOf = (id: string) => people().find((person) => person.id === id)?.name ?? "Someone";
  const toggle = (id: string) => {
    if (busy()) return;
    const before = shared();
    const next = before.includes(id) ? before.filter((current) => current !== id) : [...before, id];
    shared.set(next);
    busy.set(true);
    error.set(null);
    void (async () => {
      try {
        await shareWith(props.host.api, props.settings.directory, [...next]);
        await refreshAgents(props.host);
      } catch (failure) {
        shared.set(before);
        error.set(failure instanceof Error && failure.message ? failure.message : "Could not save sharing.");
      } finally {
        busy.set(false);
      }
    })();
  };
  const owner = () => people().find((person) => person.id === props.settings.owner);
  return (
    <View class="gap-3" testID="trustme-sharing">
      <If
        when={props.settings.canShare}
        else={
          <View class="gap-2">
            <UiText size="base" weight="medium" testID="trustme-sharing-owned-by">
              {"Owned by " + nameOf(props.settings.owner)}
            </UiText>
            <UiText size="sm" color="foreground-muted">
              {shared().length > 0 ? "Shared with " + shared().map(nameOf).join(", ") + ". Only the owner can change who it is shared with." : "Only the owner can change who it is shared with."}
            </UiText>
          </View>
        }
      >
        <UiText size="sm" color="foreground-muted">
          Only you and the people you turn on can see this agent. Unsharing hides its chats from them; they come back when you share it again.
        </UiText>
        <View class="gap-1">
          <If when={owner()}>
            {(person) => (
              <View class={cx("flex-row items-center gap-2 px-2", sizingClass("min-h", { touch: 44, pointer: 36 }))} testID="trustme-share-owner">
                <PersonAvatar name={person().name} avatar={person().avatar} size={26} />
                <UiText size="base" class="min-w-0 flex-1" numberOfLines={1}>
                  {person().name + " (you)"}
                </UiText>
                <UiText size="sm" color="foreground-muted">
                  Owner
                </UiText>
              </View>
            )}
          </If>
          <Each of={people().filter((person) => person.id !== props.settings.owner)} key={(person) => person.id}>
            {(person) => (
              <View
                testID={"trustme-share-person-" + person().id}
                class={cx("flex-row items-center gap-2 px-2", sizingClass("min-h", { touch: 44, pointer: 36 }))}
              >
                <PersonAvatar name={person().name} avatar={person().avatar} size={26} />
                <UiText size="base" weight="book" class="min-w-0 flex-1" numberOfLines={1}>
                  {person().name}
                </UiText>
                <Switch checked={shared().includes(person().id)} onChange={() => toggle(person().id)} accessibilityLabel={person().name} testID={"trustme-share-switch-" + person().id} />
              </View>
            )}
          </Each>
        </View>
      </If>
      <If when={error()}>
        {(message) => (
          <UiText size="sm" color="destructive-text" testID="trustme-share-error">
            {message()}
          </UiText>
        )}
      </If>
    </View>
  );
}