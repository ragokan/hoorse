// The settings sheet's Instructions and Tools & reach tabs.
import { View } from "nsh";
import type { HostStore } from "../../../core";
import { cx, FormField, Select, sizingClass, Switch, TextField, UiText } from "../../../ui";
import { PersonAvatar } from "../../people/avatar";
import { trustmePeople } from "../../people/store";
import { trustmeAgents } from "../store";
import type { AgentSettings } from "./types";
import type { SettingsDraft } from "./draft";

export function InstructionsTab(props: { settings: AgentSettings; draft: SettingsDraft; disabled: boolean }) {
  return (
    <View class="gap-3" testID="trustme-settings-instructions">
      <UiText size="sm" color="foreground-muted">
        {props.settings.instructionsSource === "file" ? "These are the agent's AGENTS.md." : "These are the agent's own instructions."} The agent can read them but never change them. They apply from its next turn.
      </UiText>
      <TextField
        multiline
        testID="trustme-settings-instructions-text"
        accessibilityLabel="Instructions"
        value={props.draft.instructions()}
        onChange={(text) => props.draft.instructions.set(text)}
        placeholder="What should this agent do, and how?"
        style={{ minHeight: 260 }}
        disabled={props.disabled}
      />
    </View>
  );
}

function ToggleRow(props: { label: string; hint: string; checked: boolean; onChange: (checked: boolean) => void; testID: string }) {
  return (
    <View class={cx("flex-row items-center justify-between gap-3", sizingClass("min-h", { touch: 44, pointer: 36 }))} testID={props.testID}>
      <View class="min-w-0 flex-1 gap-0.5">
        <UiText size="base" weight="medium">
          {props.label}
        </UiText>
        <If when={props.hint}>
          <UiText size="sm" color="foreground-muted">
            {props.hint}
          </UiText>
        </If>
      </View>
      <Switch checked={props.checked} onChange={props.onChange} accessibilityLabel={props.label} testID={`${props.testID}-switch`} />
    </View>
  );
}

/** Gmail, Calendar (and whose account automations use), the web, pictures, the browser, and which agents this one may message. */
export function ToolsTab(props: { host: HostStore; settings: AgentSettings; draft: SettingsDraft }) {
  const peopleStore = trustmePeople(props.host);
  const agents = trustmeAgents(props.host);
  const people = () => peopleStore.data()?.people ?? [];
  const others = () => (agents.data() ?? []).filter((agent) => agent.directory !== props.settings.directory);
  const toggleAgent = (directory: string) => {
    const now = props.draft.messageAgents();
    props.draft.messageAgents.set(now.includes(directory) ? now.filter((item) => item !== directory) : [...now, directory]);
  };
  return (
    <View class="gap-4" testID="trustme-settings-tools">
      <ToggleRow label="Gmail" hint="Read and draft mail. Sending always asks first." checked={props.draft.gmail()} onChange={(value) => props.draft.gmail.set(value)} testID="trustme-settings-gmail" />
      <ToggleRow label="Calendar" hint="Read events and add new ones (adding asks first)." checked={props.draft.calendar()} onChange={(value) => props.draft.calendar.set(value)} testID="trustme-settings-calendar" />
      <If when={props.draft.gmail() || props.draft.calendar()}>
        <FormField label="Google account for automations" hint="Turns an automation starts use this person's Google account; a turn someone starts uses theirs.">
          <Select
            options={[{ value: "", label: "Nobody" }, ...people().map((person) => ({ value: person.id, label: person.name, leading: <PersonAvatar name={person.name} avatar={person.avatar} size={16} /> }))]}
            value={props.draft.googlePerson()}
            onChange={(id) => props.draft.googlePerson.set(id)}
            accessibilityLabel="Google account for automations"
            title="Google account"
            size="md"
            testID="trustme-settings-google-person"
          />
        </FormField>
      </If>
      <ToggleRow
        label="Web"
        hint="Search the web and read pages."
        checked={props.draft.web()}
        onChange={(value) => props.draft.web.set(value)}
        testID="trustme-settings-web"
      />
      <ToggleRow
        label="Images"
        hint="Make pictures from a description."
        checked={props.draft.images()}
        onChange={(value) => props.draft.images.set(value)}
        testID="trustme-settings-images"
      />
      <ToggleRow
        label="Browser"
        hint="Uses the signed-in browser. It only works in turns started by the person whose browser it is."
        checked={props.draft.browser()}
        onChange={(value) => props.draft.browser.set(value)}
        testID="trustme-settings-browser"
      />
      <View class="gap-1" testID="trustme-settings-message">
        <UiText size="base" weight="medium">
          May message
        </UiText>
        <UiText size="sm" color="foreground-muted">
          The other agents this one can send messages to.
        </UiText>
        <If when={others().length > 0} else={<UiText size="sm" color="foreground-muted">You have no other agents.</UiText>}>
          <Each of={others()} key={(agent) => agent.directory}>
            {(agent) => (
              <ToggleRow
                label={agent().name}
                hint=""
                checked={props.draft.messageAgents().includes(agent().directory)}
                onChange={() => toggleAgent(agent().directory)}
                testID={`trustme-settings-message-${agent().directory.replace(/\/+$/, "").split("/").pop()}`}
              />
            )}
          </Each>
        </If>
      </View>
    </View>
  );
}
/** What a person it is shared with sees: the settings as text, nothing to change. */
export function ReadOnlySettings(props: { host: HostStore; settings: AgentSettings }) {
  const peopleStore = trustmePeople(props.host);
  const person = (id: string | undefined) => people().find((candidate) => candidate.id === id)?.name;
  const people = () => peopleStore.data()?.people ?? [];
  const on = (value: boolean) => (value ? "On" : "Off");
  const rows = () => [
    ["Model", props.settings.model.replace("#", " · ")],
    ["Gmail", on(props.settings.google.gmail)],
    ["Calendar", on(props.settings.google.calendar)],
    ["Web", on(props.settings.web)],
    ["Images", on(props.settings.images)],
    ["Browser", on(props.settings.browser)],
    ...(props.settings.google.person ? [["Automations use the Google account of", person(props.settings.google.person) ?? "Someone"]] : []),
  ];
  return (
    <View class="gap-4" testID="trustme-settings-readonly">
      <UiText size="base" weight="medium" testID="trustme-settings-owned-by">
        {"Owned by " + (person(props.settings.owner) ?? "someone else")}
      </UiText>
      <UiText size="sm" color="foreground-muted">
        You can chat with this agent. Only its owner can change its settings, instructions, tools and sharing.
      </UiText>
      <Each of={rows()} key={(row) => row[0]!}>
        {(row) => (
          <View class="flex-row justify-between gap-3">
            <UiText size="base" color="foreground-muted" class="min-w-0 shrink">
              {row()[0]}
            </UiText>
            <UiText size="base" class="min-w-0 shrink" numberOfLines={1}>
              {row()[1]}
            </UiText>
          </View>
        )}
      </Each>
      <FormField label="Instructions">
        <TextField multiline readonly testID="trustme-settings-instructions-text" accessibilityLabel="Instructions" value={props.settings.instructions} style={{ minHeight: 160 }} />
      </FormField>
    </View>
  );
}
