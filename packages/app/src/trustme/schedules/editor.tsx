// The schedule editor: create one, or edit an existing one (changed in place). The prompt goes to the agent's main
// conversation; the trigger comes from the repeat choice and its times (draft.ts).
import { PRESS_SLOP } from "../dashboard/card";
import { signal, View } from "nsh";
import { errorMessage, type HostStore } from "../../core";
import type { AutomationInfo } from "../../core/ext";
import { Button, FormField, SegmentedControl, Select, TextField, UiText } from "../../ui";
import type { AgentView } from "../agents/types";
import { trustmeAgents } from "../agents/store";
import { emptyForm, formFromTrigger, triggerFromForm, type EveryUnit, type Repeat, type ScheduleForm } from "./draft";
import { createSchedule, updateSchedule } from "./rpc";

const REPEATS = [
  { value: "daily" as const, label: "Daily", testID: "trustme-schedule-repeat-daily" },
  { value: "weekdays" as const, label: "Weekdays", testID: "trustme-schedule-repeat-weekdays" },
  { value: "every" as const, label: "Every", testID: "trustme-schedule-repeat-every" },
  { value: "once" as const, label: "Once", testID: "trustme-schedule-repeat-once" },
];
const UNITS = [
  { value: "minutes" as const, label: "minutes" },
  { value: "hours" as const, label: "hours" },
];

export function ScheduleEditor(props: {
  host: HostStore;
  agents: readonly AgentView[];
  editing?: AutomationInfo;
  onDone: () => void;
}) {
  const editing = props.editing;
  const now = new Date();
  const name = signal(editing?.name ?? "");
  const folder = signal(editing?.directory ?? props.agents[0]?.directory ?? "");
  const prompt = signal(editing?.action.type === "prompt" ? editing.action.prompt : "");
  const initial = (editing && formFromTrigger(editing.trigger, now)) || emptyForm(now);
  const form = signal<ScheduleForm>(initial);
  const error = signal<string | null>(null);
  const saving = signal(false);
  const patch = (change: Partial<ScheduleForm>) => form.set({ ...form(), ...change });
  const agentOptions = () => props.agents.map((agent) => ({ value: agent.directory, label: agent.name }));

  const save = async () => {
    error.set(null);
    const title = name().trim();
    const body = prompt().trim();
    const agent = props.agents.find((entry) => entry.directory === folder());
    // Times nobody touched aren't sent: the schedule keeps its own zone and its countdown.
    const untouched = editing && JSON.stringify(form()) === JSON.stringify(initial);
    const times = untouched ? undefined : triggerFromForm(form(), Date.now());
    if (!title) return error.set("Give the schedule a name.");
    if (!agent) return error.set("Choose the helper that does it.");
    if (!body) return error.set("Write what the helper should do.");
    if (times && !times.ok) return error.set(times.error);
    saving.set(true);
    try {
      const mainSessionId = await trustmeAgents(props.host).main(agent.directory);
      const input = { name: title, mainSessionId, prompt: body };
      const trigger = times?.trigger;
      if (editing) await updateSchedule(props.host, editing, { ...input, trigger });
      else if (trigger) await createSchedule(props.host, { ...input, directory: agent.directory, trigger });
      props.onDone();
    } catch (failure: unknown) {
      error.set(errorMessage(failure));
    } finally {
      saving.set(false);
    }
  };

  return (
    <View class="gap-4 rounded-(--radius-container) border border-border bg-surface1 p-4" testID="trustme-schedule-editor">
      <UiText size="lg" weight="medium" role="header">
        {editing ? "Edit schedule" : "New schedule"}
      </UiText>
      <FormField label="Name">
        <TextField
          value={name()}
          placeholder="Morning summary"
          onChange={(value) => name.set(value)}
          testID="trustme-schedule-name"
        />
      </FormField>
      <If when={!editing}>
        <FormField label="Helper">
          <Select
            options={agentOptions()}
            value={folder() || null}
            onChange={(value) => folder.set(value)}
            accessibilityLabel="Helper"
          />
        </FormField>
      </If>
      <FormField label="Repeats">
        <SegmentedControl
          options={REPEATS}
          value={form().repeat}
          onChange={(value: Repeat) => patch({ repeat: value })}
          wrap
          testID="trustme-schedule-repeat"
        />
      </FormField>
      <If when={form().repeat === "every"}>
        <FormField label="Every" hint="A whole number, from 1 to 1440 minutes or 168 hours.">
          <View class="flex-row items-center gap-2">
            <TextField
              value={form().every}
              onChange={(value) => patch({ every: value })}
              testID="trustme-schedule-every"
              chrome="field"
            />
            <SegmentedControl
              options={UNITS}
              value={form().unit}
              onChange={(value: EveryUnit) => patch({ unit: value })}
            />
          </View>
        </FormField>
      </If>
      <If when={form().repeat !== "every"}>
        <FormField label="Time" hint="24-hour, HH:MM, on this device's clock.">
          <TextField
            value={form().time}
            placeholder="09:00"
            onChange={(value) => patch({ time: value })}
            testID="trustme-schedule-time"
          />
        </FormField>
      </If>
      <If when={form().repeat === "once"}>
        <FormField label="Date" hint="YYYY-MM-DD.">
          <TextField
            value={form().date}
            placeholder="2026-12-20"
            onChange={(value) => patch({ date: value })}
            testID="trustme-schedule-date"
          />
        </FormField>
      </If>
      <FormField label="What to do" hint="Written in the helper's main chat each time it runs.">
        <TextField
          value={prompt()}
          multiline
          placeholder="What should the helper do?"
          onChange={(value) => prompt.set(value)}
          testID="trustme-schedule-prompt"
        />
      </FormField>
      <If when={error()}>
        {(message) => (
          <UiText size="sm" color="destructive-text" testID="trustme-schedule-error">
            {message()}
          </UiText>
        )}
      </If>
      <View class="flex-row flex-wrap items-center justify-end gap-2">
        <Button hitSlop={PRESS_SLOP} variant="ghost" testID="trustme-schedule-cancel" onPress={() => props.onDone()}>
          Cancel
        </Button>
        <Button
          hitSlop={PRESS_SLOP}
          variant="default"
          loading={saving()}
          testID="trustme-schedule-save"
          onPress={() => void save()}
        >
          {editing ? "Save changes" : "Create schedule"}
        </Button>
      </View>
    </View>
  );
}
