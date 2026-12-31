// The Dashboard's Schedules card: the visible agents' schedules, active first; All schedules opens the Schedules view.
import { View } from "nsh";
import type { HostStore } from "../../core";
import type { AutomationInfo } from "../../core/ext";
import { CardNote, DashCard } from "./card";
import type { AgentView } from "../agents/types";
import { agentOfSchedule, scheduleWhen } from "../schedules/model";
import { openSchedules } from "../schedules/open";
import { AgentIcon } from "../agents/icon";
import { agentState } from "../agents/status";
import { UiText } from "../../ui";

export const HOME_SCHEDULE_ROWS = 4;

export function SchedulesCard(props: {
  host: HostStore;
  schedules: () => AutomationInfo[] | undefined;
  agents: () => AgentView[];
}) {
  const shown = () => (props.schedules() ?? []).slice(0, HOME_SCHEDULE_ROWS);
  return (
    <DashCard
      fill
      title="Schedules"
      testID="trustme-schedules-card"
      action={{ label: "All schedules", testID: "trustme-schedules-open", onPress: () => openSchedules() }}
    >
      <If
        when={props.schedules() !== undefined}
        else={<CardNote testID="trustme-schedules-waiting">Loading schedules…</CardNote>}
      >
        <If when={shown().length > 0} else={<CardNote testID="trustme-schedules-none">No schedules yet.</CardNote>}>
          <View>
            <Each of={shown()} key={(automation) => automation.id}>
              {(automation) => {
                const agent = () => agentOfSchedule(automation(), props.agents());
                return (
                  <View
                    class="flex-row items-center gap-3 border-t border-border px-4 py-3"
                    testID={"trustme-schedule-row-" + automation().id}
                  >
                    <If when={agent()}>{(value) => <AgentIcon agent={value()} state={agentState(props.host, value())} size={28} />}</If>
                    <View class="min-w-0 flex-1 gap-0.5">
                      <UiText size="base" weight="book" numberOfLines={1}>
                        {automation().name}
                      </UiText>
                      <UiText size="sm" color="foreground-muted" numberOfLines={1}>
                        {scheduleWhen(automation(), Date.now())}
                      </UiText>
                    </View>
                    <If when={automation().status === "paused"}>
                      <UiText size="xs" color="foreground-muted" testID={"trustme-schedule-state-" + automation().id}>
                        Paused
                      </UiText>
                    </If>
                  </View>
                );
              }}
            </Each>
          </View>
        </If>
      </If>
    </DashCard>
  );
}
