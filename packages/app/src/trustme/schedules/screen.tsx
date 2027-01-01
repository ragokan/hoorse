// The Schedules view: the visible agents' schedules (active first, then paused), with run now, pause or resume, edit and
// new. The sidebar opens it; the editor replaces the list while it is open.
import { cleanup, signal, View } from "nsh";
import type { HostStore } from "../../core";
import { hostAutomations, type AutomationInfo, type AutomationList } from "../../core/ext";
import { Button, Spinner, UiText } from "../../ui";
import type { AgentView } from "../agents/types";
import { PRESS_SLOP, Quiet } from "../dashboard/card";
import { ScheduleEditor } from "./editor";
import { agentOfSchedule, schedulesFor } from "./model";
import { ScheduleRow } from "./row";

type Editing = { mode: "new" } | { mode: "edit"; automation: AutomationInfo } | null;

export function SchedulesScreen(props: { host: HostStore; agents: () => AgentView[] }) {
  const list = hostAutomations(props.host).list();
  cleanup(list.retain());
  const editing = signal<Editing>(null);
  return (
    <View class="w-full max-w-[760px] gap-5 self-center" testID="trustme-schedules">
      <View class="flex-row flex-wrap items-center justify-between gap-3">
        <View class="min-w-0 shrink gap-1">
          <UiText size="4xl" leading="4xl" weight="semibold" role="header" testID="trustme-schedules-title">
            Schedules
          </UiText>
          <UiText size="lg" leading="lg" color="foreground-muted">
            Things helpers do without being asked again.
          </UiText>
        </View>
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
  agents: () => AgentView[];
  onEdit: (automation: AutomationInfo) => void;
}) {
  const rows = () => schedulesFor(props.list.data() ?? [], props.agents());
  return (
    <If when={props.list.data() !== undefined} else={<ScheduleWaiting host={props.host} list={props.list} />}>
      <If
        when={rows().length > 0}
        else={
          <Quiet testID="trustme-schedules-empty">
            No schedules yet. A schedule tells a helper what to do, and when, in its main chat.
          </Quiet>
        }
      >
        <View class="overflow-hidden rounded-(--radius-container) border border-border bg-surface1" testID="trustme-schedules-list">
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
          else={<Quiet testID="trustme-schedules-offline">Your host is away.</Quiet>}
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
