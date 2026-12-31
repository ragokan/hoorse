// The Dashboard's two plain lists: the agents' next scheduled runs, and what ran today with its result.
import { type JSX, View } from "nsh";
import { navigate } from "../../app";
import { formatTimeOfDay, type HostStore } from "../../core";
import type { AutomationInfo } from "../../core/ext";
import { Pressable, UiText } from "../../ui";
import type { AgentView } from "../agents/types";
import { agentOfSchedule, nextRunLabel, runResult, runSessionId, schedulesFor, todayRuns } from "../schedules/model";
import { Quiet } from "./card";

const COMING_ROWS = 4;

interface RunsProps {
  host: HostStore;
  automations: () => AutomationInfo[] | undefined;
  agents: () => AgentView[];
}

function Section(props: { title: string; testID: string; loading: boolean; empty: string | null; children?: JSX.Element }) {
  return (
    <View testID={props.testID}>
      <UiText size="lg" leading="lg" weight="semibold" role="header" class="pb-1">
        {props.title}
      </UiText>
      <If when={!props.loading && !props.empty} else={<Quiet testID={props.testID + "-empty"}>{props.loading ? "Loading…" : props.empty!}</Quiet>}>
        {props.children}
      </If>
    </View>
  );
}

function RunRow(props: { time: string; name: string; text: string; end?: string; testID: string; onPress?: () => void }) {
  return (
    <Pressable
      role={props.onPress ? "button" : undefined}
      disabled={!props.onPress}
      accessibilityLabel={[props.time, props.name, props.text, props.end].filter(Boolean).join(", ")}
      class="min-h-11 flex-row gap-3 border-b border-border py-2.5"
      testID={props.testID}
      onPress={props.onPress}
    >
      <UiText size="base" leading="lg" color="foreground-muted" class="w-20 shrink-0">
        {props.time}
      </UiText>
      <View class="min-w-0 flex-1">
        <UiText size="lg" leading="lg" weight="medium">
          {props.name}
        </UiText>
        <UiText size="base" leading="base" color="foreground-muted" numberOfLines={3} testID={props.testID + "-text"}>
          {props.text}
        </UiText>
      </View>
      <If when={props.end}>
        <UiText size="base" leading="lg" color="foreground-muted" class="shrink-0">
          {props.end!}
        </UiText>
      </If>
    </Pressable>
  );
}

export function ComingUp(props: RunsProps) {
  const next = () => schedulesFor(props.automations() ?? [], props.agents()).filter((automation) => automation.status === "active").slice(0, COMING_ROWS);
  return (
    <Section title="Coming up" testID="trustme-coming-up" loading={props.automations() === undefined} empty={next().length ? null : "Nothing is planned."}>
      <Each of={next()} key={(automation) => automation.id}>
        {(automation) => (
          <RunRow
            time={nextRunLabel(automation().nextDueAt, Date.now())}
            name={automation().name}
            text={agentOfSchedule(automation(), props.agents())?.name ?? ""}
            testID={"trustme-schedule-row-" + automation().id}
          />
        )}
      </Each>
    </Section>
  );
}

export function RanToday(props: RunsProps) {
  const runs = () => todayRuns(props.automations() ?? [], props.agents(), Date.now());
  return (
    <Section title="Ran today" testID="trustme-ran-today" loading={props.automations() === undefined} empty={runs().length ? null : "Nothing has run today."}>
      <Each of={runs()} key={(automation) => automation.id}>
        {(automation) => {
          const agent = () => agentOfSchedule(automation(), props.agents());
          const sessionId = () => runSessionId(automation(), agent());
          return (
            <RunRow
              time={formatTimeOfDay(automation().lastRunAt ?? 0)}
              name={automation().name}
              text={runResult(automation())}
              end={agent()?.name}
              testID={"trustme-run-" + automation().id}
              onPress={sessionId() ? () => navigate({ kind: "session", hostId: props.host.id, sessionId: sessionId()! }) : undefined}
            />
          );
        }}
      </Each>
    </Section>
  );
}