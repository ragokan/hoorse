// A Tasks row of the Work column: the status mark (done, running, to do) and the task's line, in the card's own type
// scale. The composer pill's panel draws the same task with the timeline's TaskListRow; the state and the line come from
// the same `taskLine`. Read-only: a task has nothing to open.
import { View, type JSX } from "nsh";
import type { TodoEntry } from "../../core";
import { Icon, cx } from "../../ui";
import { taskLine } from "../timeline";
import { WorkText } from "./text";

export function TaskRow(props: { task: TodoEntry; touch: boolean }): JSX.Element {
  const line = () => taskLine(props.task);
  const touch = () => props.touch;
  return (
    <View
      class={cx("flex-row items-start gap-[8px] px-[8px]", touch() ? "min-h-[44px] py-[10px]" : "min-h-[28px] py-[5px]")}
      accessibilityLabel={line().text}
      testID="work-task-row"
    >
      <View class="w-[14px] shrink-0 items-center justify-center" style={{ height: touch() ? 22 : 19 }}>
        {line().completed ? (
          <Icon name="circle-check" size={14} color="status-success" />
        ) : line().running ? (
          <Icon name="circle-dot" size={14} color="status-running" />
        ) : (
          <Icon name="circle" size={14} color="foreground-muted" />
        )}
      </View>
      <WorkText
        size={touch() ? "base" : "sm"}
        color={line().completed || line().running ? "foreground-unselected" : "foreground-secondary"}
        class="min-w-0 shrink grow basis-auto"
      >
        {line().text}
      </WorkText>
    </View>
  );
}
