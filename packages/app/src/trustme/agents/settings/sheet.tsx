// The agent settings sheet: General, Instructions, Tools and Sharing for one agent (a desktop dialog, a bottom sheet on
// the phone). `openAgentSettings(host, directory)` opens it from the agent header; the daemon decides who may edit
// (the owner and the people it is shared with) and who may share or archive (the owner).
import { cleanup, signal, View } from "nsh";
import { isCompact } from "../../../app";
import type { HostStore } from "../../../core";
import { Button, confirmDialog, FormDialog, UiText } from "../../../ui";
import { trustmePeople } from "../../people/store";
import { trustmeAgents } from "../store";
import { createDraft, type SettingsDraft } from "./draft";
import { GeneralTab } from "./general";
import { loadSettings } from "./load";
import { archiveAgent, refreshAgents, writeAgentSettings } from "./rpc";
import { Segments } from "./segments";
import { SharingSection } from "./sharing";
import { InstructionsTab, ReadOnlySettings, ToolsTab } from "./tabs";
import type { AgentSettings } from "./types";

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

function SettingsDialog(props: { host: HostStore; directory: string; open: boolean; onClose: () => void; onDismiss: () => void }) {
  const peopleStore = trustmePeople(props.host);
  cleanup(peopleStore.retain());
  const agents = trustmeAgents(props.host);
  cleanup(agents.retain());
  const loaded = loadSettings(props.host, props.directory);
  cleanup(loaded.dispose);
  const title = () => loaded.settings()?.name ?? agents.find(props.directory)?.name ?? "Agent";
  return (
    <If
      when={loaded.settings()}
      else={
        <FormDialog
          open={props.open}
          onClose={props.onClose}
          onDismiss={props.onDismiss}
          title={title() + " · Settings"}
          snapPoints={["90%"]}
          maxWidth={560}
          cancel={false}
          submit={{ label: "Close", onPress: props.onClose, testID: "trustme-settings-close" }}
          testID="trustme-settings-dialog"
        >
          <UiText size="sm" color={loaded.error() ? "destructive-text" : "foreground-muted"} testID="trustme-settings-status">
            {loaded.error() ?? "Loading..."}
          </UiText>
        </FormDialog>
      }
    >
      {(settings) => (
        <If
          when={settings().canEdit}
          else={<ReadOnlySheet host={props.host} settings={settings()} open={props.open} onClose={props.onClose} onDismiss={props.onDismiss} />}
        >
          <SettingsForm host={props.host} directory={props.directory} settings={settings()} open={props.open} onClose={props.onClose} onDismiss={props.onDismiss} />
        </If>
      )}
    </If>
  );
}

function ReadOnlySheet(props: { host: HostStore; settings: AgentSettings; open: boolean; onClose: () => void; onDismiss: () => void }) {
  return (
    <FormDialog
      open={props.open}
      onClose={props.onClose}
      onDismiss={props.onDismiss}
      title={props.settings.name + " · Settings"}
      maxWidth={560}
      snapPoints={["90%"]}
      cancel={false}
      submit={{ label: "Close", onPress: props.onClose, testID: "trustme-settings-close" }}
      testID="trustme-settings-dialog"
    >
      <ReadOnlySettings host={props.host} settings={props.settings} />
    </FormDialog>
  );
}

function SettingsForm(props: { host: HostStore; directory: string; settings: AgentSettings; open: boolean; onClose: () => void; onDismiss: () => void }) {
  const draft: SettingsDraft = createDraft(props.settings);
  const agents = trustmeAgents(props.host);
  const tab = signal<Tab>("general");
  const saving = signal(false);
  const error = signal<string | null>(null);
  const save = () => {
    if (saving() || !draft.dirty() || !draft.valid()) return;
    saving.set(true);
    error.set(null);
    void (async () => {
      try {
        await writeAgentSettings(props.host.api, { directory: props.directory, ...draft.changes() });
        await refreshAgents(props.host);
        props.onClose();
      } catch (failure) {
        error.set(failure instanceof Error && failure.message ? failure.message : "Could not save the settings.");
      } finally {
        saving.set(false);
      }
    })();
  };
  const archive = () => {
    void (async () => {
      const confirmed = await confirmDialog({
        title: "Archive " + props.settings.name + "?",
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
        error.set(failure instanceof Error && failure.message ? failure.message : "Could not archive the agent.");
      }
    })();
  };
  const source = () => ({ name: draft.name() || props.settings.name, current: agents.find(props.directory)?.icon, appearance: props.settings.appearance });
  return (
    <FormDialog
      open={props.open}
      onClose={props.onClose}
      onDismiss={props.onDismiss}
      title={props.settings.name + " · Settings"}
      maxWidth={560}
      snapPoints={["90%"]}
      pending={saving()}
      error={error()}
      errorTestID="trustme-settings-error"
      cancel={{ testID: "trustme-settings-cancel" }}
      submit={{ label: "Save", onPress: save, disabled: !draft.dirty() || !draft.valid(), testID: "trustme-settings-save" }}
      testID="trustme-settings-dialog"
    >
      <Segments
        label="Settings sections"
        value={tab()}
        onChange={(next) => tab.set(next)}
        options={[
          { value: "general", label: "General", testID: "trustme-settings-tab-general" },
          { value: "instructions", label: "Instructions", testID: "trustme-settings-tab-instructions" },
          { value: "tools", label: "Tools", testID: "trustme-settings-tab-tools" },
          { value: "sharing", label: "Sharing", testID: "trustme-settings-tab-sharing" },
        ]}
        testID="trustme-settings-tabs"
      />
      <View class="gap-4">
        <If when={tab() === "general"}>
          <GeneralTab
            host={props.host}
            directory={props.directory}
            source={source()}
            name={draft.name}
            onName={(value) => draft.name.set(value)}
            picture={draft.picture}
            onPicture={(value) => draft.picture.set(value)}
            model={{ modelId: draft.modelId, variant: draft.variant, onModel: (id) => draft.modelId.set(id), onVariant: (value) => draft.variant.set(value) }}
            disabled={saving()}
          />
        </If>
        <If when={tab() === "instructions"}>
          <InstructionsTab settings={props.settings} draft={draft} disabled={saving()} />
        </If>
        <If when={tab() === "tools"}>
          <ToolsTab host={props.host} settings={props.settings} draft={draft} />
        </If>
        <If when={tab() === "sharing"}>
          <SharingSection host={props.host} settings={props.settings} />
          <If when={props.settings.canArchive}>
            <View class="gap-2" testID="trustme-settings-archive">
              <UiText size="base" weight="medium">
                Archive
              </UiText>
              <UiText size="sm" color="foreground-muted">
                Hides this agent from everyone. Nothing is deleted.
              </UiText>
              <Button variant="destructive" size={isCompact() ? "md" : "sm"} onPress={archive} testID="trustme-settings-archive-button">
                Archive agent
              </Button>
            </View>
          </If>
        </If>
      </View>
    </FormDialog>
  );
}