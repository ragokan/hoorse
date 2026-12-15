// The Schedules view: the visible agents' schedules (active first, then paused), with run now, pause or resume, edit and
// new. Under the Dashboard's back link; the editor replaces the list while it is open.
import { cleanup, signal, View } from "nsh";
import type { HostStore } from "../../core";
import { hostAutomations, type AutomationInfo, type AutomationList } from "../../core/ext";
import { Button, Spinner, UiText } from "../../ui";
import type { DashboardAgent } from "../dashboard/agents";
import { PRESS_SLOP, BackToDashboard, Quiet } from "../dashboard/card";
import { ScheduleEditor } from "./editor";
import { agentOfSchedule, schedulesFor } from "./model";
import { ScheduleRow } from "./row";

type Editing = { mode: "new" } | { mode: "edit"; automation: AutomationInfo } | null;

export function SchedulesScreen(props: { host: HostStore; agents: () => DashboardAgent[] }) {
  const list = hostAutomations(props.host).list();
  cleanup(list.retain());
  const editing = signal<Editing>(null);
  return (
    <View class="gap-3" testID="trustme-schedules">
      <BackToDashboard />
      <View class="flex-row flex-wrap items-center justify-between gap-3">
        <UiText size="xl" weight="semibold" role="header" testID="trustme-schedules-title">
          Schedules
        </UiText>
        <If when={!editing()}>
          <Button
            hitSlop={PRESS_SLOP}
            size="sm"
            variant="outline"
            leftIcon="plus"
            testID="trustme-schedules-new"
            onPress={() => editing.set({ mode: "new" })}
          >
            New schedule
          </Button>
        </If>
      </View>
      <If
        when={editing()}
        else={
          <ScheduleList
            host={props.host}
            list={list}
            agents={props.agents}
            onEdit={(automation) => editing.set({ mode: "edit", automation })}
          />
        }
      >
        {(value) => {
          const current = value();
          return (
            <ScheduleEditor
              host={props.host}
              agents={props.agents()}
              editing={current.mode === "edit" ? current.automation : undefined}
              onDone={() => editing.set(null)}
            />
          );
        }}
      </If>
    </View>
  );
}

function ScheduleList(props: {
  host: HostStore;
  list: AutomationList;
  agents: () => DashboardAgent[];
  onEdit: (automation: AutomationInfo) => void;
}) {
  const rows = () => schedulesFor(props.list.data() ?? [], props.agents());
  return (
    <If when={props.list.data() !== undefined} else={<ScheduleWaiting host={props.host} list={props.list} />}>
      <If
        when={rows().length > 0}
        else={
          <Quiet testID="trustme-schedules-empty">
            No schedules yet. A schedule sends its prompt to an agent's main conversation when it runs.
          </Quiet>
        }
      >
        <View class="overflow-hidden rounded-xl border border-border bg-surface1" testID="trustme-schedules-list">
          <Each of={rows()} key={(automation) => automation.id}>
            {(automation) => (
              <ScheduleRow
                host={props.host}
                automation={automation()}
                agent={agentOfSchedule(automation(), props.agents())}
                onEdit={props.onEdit}
              />
            )}
          </Each>
        </View>
      </If>
    </If>
  );
}

/** The list's error, offline and loading states. */
function ScheduleWaiting(props: { host: HostStore; list: AutomationList }) {
  return (
    <If
      when={props.list.phase() === "error"}
      else={
        <If
          when={props.host.connected()}
          else={<Quiet testID="trustme-schedules-offline">Your host is offline.</Quiet>}
        >
          <View class="flex-row items-center gap-2">
            <Spinner size={16} />
            <Quiet>Loading schedules…</Quiet>
          </View>
        </If>
      }
    >
      <View class="flex-row items-center gap-2">
        <Quiet>Could not load schedules.</Quiet>
        <Button
          hitSlop={PRESS_SLOP}
          size="sm"
          variant="ghost"
          testID="trustme-schedules-retry"
          onPress={() => void props.list.refresh()}
        >
          Retry
        </Button>
      </View>
    </If>
  );
}
