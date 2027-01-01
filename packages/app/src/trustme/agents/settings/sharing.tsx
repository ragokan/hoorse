// The sharing controls (`trustme.agent.share`): the owner decides, per person, who else may see and edit the agent;
// everyone else with access reads who owns it. Used by the share dialog and the settings sheet.
import { cleanup, signal, View } from "nsh";
import type { HostStore } from "../../../core";
import { cx, sizingClass, Switch, UiText } from "../../../ui";
import { PersonAvatar } from "../../people/avatar";
import { trustmePeople } from "../../people/store";
import { trustmeAgents } from "../store";
import type { AgentSettingsView } from "@hoorse/protocol/trustme/views";

/** Owner: a switch per person. Anyone else with access: who owns it and who it is shared with, read only. */
export function SharingSection(props: { host: HostStore; settings: AgentSettingsView }) {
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
        await trustmeAgents(props.host).share({ directory: props.settings.directory, sharedWith: [...next] });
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
          Only you and the people you turn on can see this helper. Unsharing hides its chats from them; they come back when you share it again.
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