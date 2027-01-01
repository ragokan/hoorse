// One schedule: its agent, when it runs, and what the caller does with it (run now, pause or resume, edit).
import { PRESS_SLOP } from "../dashboard/card";
import { signal, View } from "nsh";
import { errorMessage, type HostStore } from "../../core";
import { hostAutomations, type AutomationInfo } from "../../core/ext";
import { Button, UiText } from "../../ui";
import { AgentIcon } from "../agents/icon";
import { agentState } from "../agents/status";
import type { AgentView } from "../agents/types";
import { formFromTrigger } from "./draft";
import { scheduleWhen } from "./model";
import { runSchedule } from "./rpc";

export function ScheduleRow(props: {
  host: HostStore;
  automation: AutomationInfo;
  agent?: AgentView;
  onEdit: (automation: AutomationInfo) => void;
}) {
  const failure = signal<string | null>(null);
  const busy = signal(false);
  const automation = () => props.automation;
  const paused = () => automation().status === "paused";
  const act = (work: () => Promise<unknown>) => {
    if (busy()) return;
    busy.set(true);
    failure.set(null);
    const finish = () => busy.set(false);
    work().then(finish, (error: unknown) => {
      failure.set(errorMessage(error));
      finish();
    });
  };
  const toggle = () =>
    act(() =>
      paused()
        ? hostAutomations(props.host).resume(automation().id)
        : hostAutomations(props.host).pause(automation().id),
    );
  /** The editor writes a prompt to a chat at the times its form has; the daemon refuses any other action. */
  const canEdit = () => {
    const { action, trigger } = automation();
    return action.type === "prompt" && action.to.session !== undefined && formFromTrigger(trigger, new Date()) !== undefined;
  };
  return (
    <View class="gap-2 border-b border-border px-4 py-3" testID={"trustme-schedule-" + automation().id}>
      <View class="flex-row items-center gap-3">
        <If when={props.agent}>{(agent) => <AgentIcon agent={agent()} state={agentState(props.host, agent())} size={32} />}</If>
        <View class="min-w-0 flex-1 gap-0.5">
          <UiText size="lg" weight="medium" numberOfLines={1} testID={"trustme-schedule-name-" + automation().id}>
            {automation().name}
          </UiText>
          <UiText size="base" color="foreground-muted" numberOfLines={2}>
            {(props.agent?.name ?? "A helper you can’t see") + " · " + scheduleWhen(automation(), Date.now())}
          </UiText>
        </View>
        <If when={paused()}>
          <UiText size="base" color="foreground-muted" testID={"trustme-schedule-paused-" + automation().id}>
            Paused
          </UiText>
        </If>
      </View>
      <View class="flex-row flex-wrap items-center gap-1">
        <Button
          hitSlop={PRESS_SLOP}
          size="sm"
          variant="ghost"
          leftIcon="play"
          loading={busy()}
          testID={"trustme-schedule-run-" + automation().id}
          onPress={() => act(() => runSchedule(props.host, automation().id))}
        >
          Run now
        </Button>
        <Button
          hitSlop={PRESS_SLOP}
          size="sm"
          variant="ghost"
          testID={"trustme-schedule-toggle-" + automation().id}
          onPress={() => toggle()}
        >
          {paused() ? "Resume" : "Pause"}
        </Button>
        <If when={canEdit()}>
          <Button
            hitSlop={PRESS_SLOP}
            size="sm"
            variant="ghost"
            leftIcon="pencil"
            testID={"trustme-schedule-edit-" + automation().id}
            onPress={() => props.onEdit(automation())}
          >
            Edit
          </Button>
        </If>
      </View>
      <If when={failure()}>
        {(message) => (
          <UiText size="sm" color="destructive-text">
            {message()}
          </UiText>
        )}
      </If>
    </View>
  );
}
