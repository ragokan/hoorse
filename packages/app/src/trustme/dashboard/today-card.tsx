// Today's runs: what the visible agents' schedules ran today, with the result and a link to the conversation it wrote to.
import { View } from "nsh";
import { navigate } from "../../app";
import { formatTimeOfDay, type HostStore } from "../../core";
import type { AutomationInfo } from "../../core/ext";
import { Button, UiText } from "../../ui";
import { agentOfSchedule, runResult, runSessionId } from "../schedules/model";
import type { DashboardAgent } from "./agents";
import { DashCard, Quiet } from "./card";

export function TodayCard(props: { host: HostStore; runs: () => AutomationInfo[] | undefined; agents: () => DashboardAgent[] }) {
  return (
    <DashCard title="Today" testID="trustme-today-card">
      <If when={props.runs() !== undefined} else={<Quiet testID="trustme-today-waiting">Loading runs…</Quiet>}>
        <If when={(props.runs() ?? []).length > 0} else={<Quiet testID="trustme-today-empty">No runs today.</Quiet>}>
          <View>
            <Each of={props.runs() ?? []} key={(automation) => automation.id}>
              {(automation) => <RunRow host={props.host} automation={automation()} agents={props.agents} />}
            </Each>
          </View>
        </If>
      </If>
    </DashCard>
  );
}

function RunRow(props: { host: HostStore; automation: AutomationInfo; agents: () => DashboardAgent[] }) {
  const agent = () => agentOfSchedule(props.automation, props.agents());
  const sessionId = () => runSessionId(props.automation, agent());
  return (
    <View class="flex-row items-center gap-3 border-t border-border px-4 py-3" testID={"trustme-run-" + props.automation.id}>
      <View class="min-w-0 flex-1 gap-0.5">
        <UiText size="base" weight="book" numberOfLines={1}>
          {props.automation.name}
        </UiText>
        <UiText size="sm" color="foreground-muted" numberOfLines={1} testID={"trustme-run-result-" + props.automation.id}>
          {formatTimeOfDay(props.automation.lastRunAt ?? 0) + " · " + runResult(props.automation)}
        </UiText>
      </View>
      <If when={sessionId()}>
        {(id) => (
          <Button
            size="sm"
            variant="ghost"
            testID={"trustme-run-open-" + props.automation.id}
            onPress={() => navigate({ kind: "session", hostId: props.host.id, sessionId: id() })}
          >
            Open run
          </Button>
        )}
      </If>
    </View>
  );
}
