// The agent settings sheet: General, Instructions, Tools and Sharing for one agent (a desktop dialog, a bottom sheet on
// the phone). `openAgentSettings(host, directory)` opens it from the agent header; the daemon decides who may edit
// (the owner and the people it is shared with) and who may share, archive or delete (the owner).
import { cleanup, effect, signal, untracked, View } from "nsh";
import { isCompact, navigate } from "../../../app";
import type { HostStore } from "../../../core";
import { Button, confirmDialog, FormDialog, UiText } from "../../../ui";
import { trustmePeople } from "../../people/store";
import { trustmeAgents } from "../store";
import { createDraft, type SettingsDraft } from "./draft";
import { GeneralTab } from "./general";
import { loadSettings } from "./load";
import { archiveAgent, deleteAgent, refreshAgents, writeAgentSettings } from "./rpc";
import { Segments } from "./segments";
import { SharingSection } from "./sharing";
import { InstructionsTab, ReadOnlySettings, ToolsTab } from "./tabs";
import type { AgentSettingsView } from "@hoorse/protocol/trustme/views";
import { chatsOnAnother, moveChats } from "./chat-model";
import { joinModel } from "./model-options";

type Tab = "general" | "instructions" | "tools" | "sharing";

interface SettingsTarget {
  id: number;
  host: HostStore;
  directory: string;
}
let nextId = 1;
const target = signal<SettingsTarget | null>(null);
const open = signal(false);

/**
 * Opens the settings sheet of one agent (the agent header's Settings button).
 * @public
 */
export function openAgentSettings(host: HostStore, directory: string): void {
  target.set({ id: nextId++, host, directory });
  open.set(true);
}

export function TrustmeSettingsHost() {
  return (
    <Each of={target() ? [target()!] : []} key={(value) => String(value.id)}>
      {(value) => (
        <SettingsDialog
          host={value().host}
          directory={value().directory}
          open={open()}
          onClose={() => open.set(false)}
          onDismiss={() => {
            if (target()?.id === value().id) target.set(null);
          }}
        />
      )}
    </Each>
  );
}

/**
 * One dialog for every state (loading, read only, editable): swapping dialogs would unmount the first one, and a
 * dialog that has gone reports its dismissal, which clears the target.
 */
function SettingsDialog(props: { host: HostStore; directory: string; open: boolean; onClose: () => void; onDismiss: () => void }) {
  cleanup(trustmePeople(props.host).retain());
  const agents = trustmeAgents(props.host);
  cleanup(agents.retain());
  const loaded = loadSettings(props.host, props.directory);
  cleanup(loaded.dispose);
  const draft = signal<SettingsDraft | null>(null);
  effect(() => {
    const settings = loaded.settings();
    if (settings && untracked(draft) === null) draft.set(createDraft(settings));
  });
  const tab = signal<Tab>("general");
  const saving = signal(false);
  const error = signal<string | null>(null);
  const editable = () => loaded.settings()?.canEdit === true;
  const fail = (failure: unknown, fallback: string) => error.set(failure instanceof Error && failure.message ? failure.message : fallback);
  const wantedModel = (current: SettingsDraft) => joinModel(current.modelId(), current.variant() || undefined);
  /** The open chats that Save moves to the model the sheet shows. */
  const strays = () => (draft() && editable() ? chatsOnAnother(props.host, props.directory, wantedModel(draft()!)) : []);
  const dirty = () => draft()?.valid() === true && (draft()!.dirty() || strays().length > 0);
  const save = () => {
    const current = draft();
    if (!current || saving() || !dirty()) return;
    saving.set(true);
    error.set(null);
    void (async () => {
      try {
        if (current.dirty()) {
          await writeAgentSettings(props.host.api, { directory: props.directory, ...current.changes() });
          await refreshAgents(props.host);
        }
        await moveChats(props.host, untracked(strays), wantedModel(current));
        props.onClose();
      } catch (failure) {
        fail(failure, "Could not save the settings.");
      } finally {
        saving.set(false);
      }
    })();
  };
  const archive = (name: string) => {
    void (async () => {
      const confirmed = await confirmDialog({
        title: "Archive " + name + "?",
        message: "It disappears for everyone, but its files and chats are kept. You can restore it from Settings, Archived.",
        confirmLabel: "Archive",
        destructive: true,
      });
      if (!confirmed) return;
      try {
        await archiveAgent(props.host.api, props.directory, true);
        await refreshAgents(props.host);
        props.onClose();
      } catch (failure) {
        fail(failure, "Could not archive the helper.");
      }
    })();
  };
  const remove = (name: string) => {
    void (async () => {
      const confirmed = await confirmDialog({
        title: "Delete " + name + "?",
        message: name + ", its chats and its memories are deleted for everyone it's shared with. Running chats stop first.",
        confirmLabel: "Delete",
        destructive: true,
      });
      if (!confirmed) return;
      saving.set(true);
      error.set(null);
      try {
        await deleteAgent(props.host.api, props.directory);
        await refreshAgents(props.host);
        props.onClose();
        // The sheet opens from the agent's own screen, whose chats are gone now.
        navigate({ kind: "dashboard" }, { replace: true });
      } catch (failure) {
        fail(failure, "Could not delete the helper.");
      } finally {
        saving.set(false);
      }
    })();
  };
  const title = () => (loaded.settings()?.name ?? agents.find(props.directory)?.name ?? "Helper") + " · Settings";
  return (
    <FormDialog
      open={props.open}
      onClose={props.onClose}
      onDismiss={props.onDismiss}
      title={title()}
      maxWidth={560}
      snapPoints={["90%"]}
      pending={saving()}
      error={error()}
      errorTestID="trustme-settings-error"
      cancel={editable() ? { testID: "trustme-settings-cancel" } : false}
      submit={
        editable()
          ? { label: "Save", onPress: save, disabled: !dirty(), testID: "trustme-settings-save" }
          : { label: "Close", onPress: props.onClose, testID: "trustme-settings-close" }
      }
      testID="trustme-settings-dialog"
    >
      <If when={draft()?.dirty() === false && strays().length > 0}>
        <UiText size="sm" color="foreground-muted" testID="trustme-settings-strays">
          Not every chat uses this helper’s model and thinking level yet. Save moves them.
        </UiText>
      </If>
      <If
        when={loaded.settings()}
        else={
          <UiText size="sm" color={loaded.error() ? "destructive-text" : "foreground-muted"} testID="trustme-settings-status">
            {loaded.error() ?? "Loading..."}
          </UiText>
        }
      >
        {(settings) => (
          <If when={settings().canEdit ? draft() : null} else={<ReadOnlySettings host={props.host} settings={settings()} />}>
            {(current) => (
              <EditBody
                host={props.host}
                directory={props.directory}
                settings={settings()}
                draft={current()}
                tab={tab()}
                onTab={(next) => tab.set(next)}
                disabled={saving()}
                onArchive={() => archive(settings().name)}
                onDelete={() => remove(settings().name)}
              />
            )}
          </If>
        )}
      </If>
    </FormDialog>
  );
}

function EditBody(props: {
  host: HostStore;
  directory: string;
  settings: AgentSettingsView;
  draft: SettingsDraft;
  tab: Tab;
  onTab: (tab: Tab) => void;
  disabled: boolean;
  onArchive: () => void;
  onDelete: () => void;
}) {
  const agents = trustmeAgents(props.host);
  const draft = props.draft;
  const source = () => ({ name: draft.name() || props.settings.name, current: agents.find(props.directory)?.icon, appearance: props.settings.appearance });
  return (
    <View class="gap-4">
      <Segments
        label="Settings sections"
        value={props.tab}
        onChange={props.onTab}
        options={[
          { value: "general", label: "General", testID: "trustme-settings-tab-general" },
          { value: "instructions", label: "Instructions", testID: "trustme-settings-tab-instructions" },
          { value: "tools", label: "Tools", testID: "trustme-settings-tab-tools" },
          { value: "sharing", label: "Sharing", testID: "trustme-settings-tab-sharing" },
        ]}
        testID="trustme-settings-tabs"
      />
      <If when={props.tab === "general"}>
        <GeneralTab
          host={props.host}
          directory={props.directory}
          source={source()}
          name={draft.name}
          onName={(value) => draft.name.set(value)}
          picture={draft.picture}
          onPicture={(value) => draft.picture.set(value)}
          model={{ modelId: draft.modelId, variant: draft.variant, onModel: (id) => draft.modelId.set(id), onVariant: (value) => draft.variant.set(value) }}
          disabled={props.disabled}
        />
      </If>
      <If when={props.tab === "instructions"}>
        <InstructionsTab settings={props.settings} draft={draft} disabled={props.disabled} />
      </If>
      <If when={props.tab === "tools"}>
        <ToolsTab host={props.host} settings={props.settings} draft={draft} />
      </If>
      <If when={props.tab === "sharing"}>
        <SharingSection host={props.host} settings={props.settings} />
        <If when={props.settings.canArchive}>
          <View class="gap-2" testID="trustme-settings-archive">
            <UiText size="base" weight="medium">
              Archive
            </UiText>
            <UiText size="sm" color="foreground-muted">
              Hides this helper from everyone. Nothing is deleted.
            </UiText>
            <Button variant="destructive" size={isCompact() ? "md" : "sm"} onPress={props.onArchive} testID="trustme-settings-archive-button">
              Archive helper
            </Button>
          </View>
        </If>
        <If when={props.settings.canDelete}>
          <View class="gap-2" testID="trustme-settings-delete">
            <UiText size="base" weight="medium">
              Delete
            </UiText>
            <UiText size="sm" color="foreground-muted">
              Deletes this helper for everyone, with its chats and memories.
            </UiText>
            <Button variant="destructive" size={isCompact() ? "md" : "sm"} disabled={props.disabled} onPress={props.onDelete} testID="trustme-settings-delete-button">
              Delete helper
            </Button>
          </View>
        </If>
      </If>
    </View>
  );
}
