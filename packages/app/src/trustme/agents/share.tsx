// The sharing sheet (`trustme.agent.share`): a Private switch and the people who may see a private agent.
// Rendered once in the overlay layer; the sidebar's share buttons open it with `openShare`.
import { cleanup, signal, View } from "nsh";
import { registerOverlay } from "../../app";
import type { HostStore } from "../../core";
import {
  Button,
  cx,
  Dialog,
  Icon,
  Pressable,
  sizingClass,
  Switch,
  UiText,
} from "../../ui";
import { PersonAvatar } from "../people/avatar";
import { trustmePeople } from "../people/store";
import type { PersonView } from "../people/types";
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
        <ShareDialog
          host={value().host}
          directory={value().directory}
          open={open()}
          onClose={closeShare}
          onDismiss={() => clearShare(value().id)}
        />
      )}
    </Each>
  );
}

export function registerShareOverlay(): () => void {
  return registerOverlay(() => <TrustmeShareHost />);
}

function ShareDialog(props: {
  host: HostStore;
  directory: string;
  open: boolean;
  onClose: () => void;
  onDismiss: () => void;
}) {
  const agents = trustmeAgents(props.host);
  cleanup(agents.retain());
  const peopleStore = trustmePeople(props.host);
  cleanup(peopleStore.retain());
  const initial = agents.find(props.directory);
  const draftPrivate = signal(initial?.private ?? false);
  const draftShared = signal<readonly string[]>(initial?.sharedWith ?? []);
  const saving = signal(false);
  const error = signal<string | null>(null);
  const agent = () => agents.find(props.directory) ?? initial;
  const name = () => agent()?.name ?? "Agent";
  const payload = () => peopleStore.data();
  const people = () => payload()?.people ?? [];
  const me = () => payload()?.me;
  const selected = (id: string) => draftShared().includes(id);
  const togglePerson = (id: string) => {
    draftShared.set(selected(id) ? draftShared().filter((current) => current !== id) : [...draftShared(), id]);
  };
  const save = () => {
    if (saving()) return;
    saving.set(true);
    error.set(null);
    void (async () => {
      try {
        const known = people()
          .map((person) => person.id)
          .filter(selected);
        const unknown = draftShared().filter((id) => !people().some((person) => person.id === id));
        await agents.share({
          directory: props.directory,
          private: draftPrivate(),
          sharedWith: [...known, ...unknown],
        });
        props.onClose();
      } catch (failure) {
        error.set(failure instanceof Error && failure.message ? failure.message : "Could not save sharing.");
      } finally {
        saving.set(false);
      }
    })();
  };
  return (
    <Dialog
      open={props.open}
      onClose={() => {
        if (!saving()) props.onClose();
      }}
      onDismiss={props.onDismiss}
      dismissible={!saving()}
      title={"Sharing · " + name()}
      subtitle="Who can see this agent"
      testID="trustme-share-dialog"
      footerAlign="stack"
      footer={
        <View class="flex-row gap-3">
          <Button class="flex-1" variant="secondary" disabled={saving()} testID="trustme-share-cancel" onPress={props.onClose}>
            Cancel
          </Button>
          <Button class="flex-1" disabled={saving()} testID="trustme-share-save" onPress={save}>
            {saving() ? "Saving..." : "Save"}
          </Button>
        </View>
      }
    >
      <View class="gap-4">
        <View class="flex-row items-center justify-between gap-3">
          <View class="min-w-0 flex-1 gap-0.5">
            <UiText size="base" weight="medium">
              Private
            </UiText>
            <UiText size="sm" color="foreground-muted">
              {draftPrivate() ? "Only the people you choose can see this agent." : "Everyone in the household can see this agent."}
            </UiText>
          </View>
          <Switch
            checked={draftPrivate()}
            onChange={(checked) => draftPrivate.set(checked)}
            accessibilityLabel="Private"
            testID="trustme-share-private"
          />
        </View>
        <View class="gap-1">
          <UiText size="sm" weight="medium" color="foreground-secondary">
            People
          </UiText>
          <If when={people().length > 0} else={<UiText size="sm" color="foreground-muted" testID="trustme-share-no-people">No people yet.</UiText>}>
            <Each of={people()} key={(person) => person.id}>
              {(person) => (
                <SharePersonRow
                  person={person()}
                  me={person().id === me()}
                  checked={selected(person().id)}
                  onToggle={() => togglePerson(person().id)}
                />
              )}
            </Each>
          </If>
        </View>
        <If when={error()}>
          {(message) => (
            <UiText size="sm" color="destructive-text" testID="trustme-share-error">
              {message()}
            </UiText>
          )}
        </If>
      </View>
    </Dialog>
  );
}

function SharePersonRow(props: { person: PersonView; me: boolean; checked: boolean; onToggle: () => void }) {
  return (
    <Pressable
      role="checkbox"
      accessibilityLabel={props.person.name}
      accessibilityState={{ checked: props.checked }}
      testID={"trustme-share-person-" + props.person.id}
      class={cx(
        "flex-row items-center gap-2 rounded-(--radius-control) px-2 active:bg-surface2 hover:bg-surface2",
        sizingClass("min-h", { touch: 44, pointer: 36 }),
      )}
      onPress={() => props.onToggle()}
    >
      <PersonAvatar name={props.person.name} avatar={props.person.avatar} size={26} />
      <UiText size="base" weight="book" class="min-w-0 flex-1" numberOfLines={1}>
        {props.person.name + (props.me ? " (you)" : "")}
      </UiText>
      <View class={cx("size-5 items-center justify-center rounded-(--radius-small) border", props.checked ? "border-accent bg-accent" : "border-border")}>
        <If when={props.checked}>
          <Icon name="check" size={14} color="accent-foreground" />
        </If>
      </View>
    </Pressable>
  );
}
