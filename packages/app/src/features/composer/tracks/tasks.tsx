// The tasks pill: "2/7 tasks", the panel's rows, and an error alert with Retry. The row is the
// timeline's TaskListRow (components/task-list-row.tsx).
import { View } from "nsh";
import type { TodoEntry } from "../../../core";
import { Alert, Button } from "../../../ui";
import { TaskListRow } from "../../timeline";
import { ComposerTrackPill, ComposerTrackRow } from "./bar";

export function AgentTaskList(props: { tasks: readonly TodoEntry[] | undefined; error?: string; onRetry?: () => void }) {
  const tasks = () => props.tasks ?? [];
  const completed = () => tasks().filter((task) => task.completed || task.status === "completed").length;
  const label = () => (tasks().length ? `${completed()}/${tasks().length} tasks` : "Tasks unavailable");
  return (
    <If when={tasks().length || props.error}>
      <ComposerTrackPill testID="agent-task-list-header" panelTitle="Tasks" segments={[{ bucket: null, icon: "tasks", text: label() }]}>
        <If when={props.error}>
          {(error) => (
            <Alert variant="error" description={error()}>
              <Button onPress={props.onRetry}>Retry</Button>
            </Alert>
          )}
        </If>
        <Each of={[...tasks()]}>
          {(task) => (
            <ComposerTrackRow>
              <View class="min-w-0 shrink grow basis-auto">
                <TaskListRow task={task()} />
              </View>
            </ComposerTrackRow>
          )}
        </Each>
      </ComposerTrackPill>
    </If>
  );
}
