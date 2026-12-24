// The schedule chip above the composer (desktop only): the agent's next active schedule in words; pressing it opens the
// Schedules. The old app had it too: a person writing to an agent sees what it will do on its own next.
import type { AutomationInfo } from "../../core/ext";
import { hostAutomations } from "../../core/ext";
import { cleanup } from "nsh";
import { isCompact } from "../../app/platform/form-factor";
import { useCore } from "../../core";
import { Icon, Pressable, UiText } from "../../ui";
import { sameDirectory } from "../agents/types";
import { openSchedules } from "./open";
import { scheduleWhen } from "./model";

/** The active schedule of this folder that runs soonest, or undefined. */
export function nextScheduleOf(automations: readonly AutomationInfo[], directory: string): AutomationInfo | undefined {
  return automations
    .filter((automation) => automation.status === "active" && automation.nextDueAt !== undefined && sameDirectory(automation.directory, directory))
    .sort((a, b) => (a.nextDueAt ?? 0) - (b.nextDueAt ?? 0))[0];
}

export function ScheduleChip(props: { hostId: string; directory: string | undefined }) {
  const core = useCore();
  const host = core.host(props.hostId);
  const automations = host && !isCompact() ? hostAutomations(host).list() : undefined;
  if (automations) cleanup(automations.retain());
  const next = () => (props.directory && automations?.data() ? nextScheduleOf(automations.data()!, props.directory) : undefined);
  return (
    <If when={next()}>
      {(schedule) => (
        <Pressable
          class="min-h-7 max-w-full flex-row items-center gap-1 self-start rounded-(--radius-control) border border-border bg-surface1 pl-2 pr-3"
          testID="trustme-schedule-chip"
          accessibilityLabel={schedule().name + ", " + scheduleWhen(schedule(), Date.now())}
          onPress={() => openSchedules()}
        >
          <Icon name="calendar-clock" size={14} color="foreground-muted" />
          <UiText size="sm" color="foreground-secondary" numberOfLines={1} class="min-w-0 shrink">
            {schedule().name + " · " + scheduleWhen(schedule(), Date.now())}
          </UiText>
        </Pressable>
      )}
    </If>
  );
}
