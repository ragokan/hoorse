// The Work column: a pane of its own beside the chat (app/layout/panes.ts), from the window's top to its bottom. Where the
// window has no panes (a fold) a line stands in for the gap.
import { View, type JSX } from "nsh";
import { HEADER_INNER_HEIGHT, panesShown, safeInsets } from "../../app";
import { PANE_GAP } from "../../app/layout/panes";
import { cx, UiText, weightClass } from "../../ui";
import type { SessionTasks } from "../composer";
import { WorkCard } from "./card";
import { WORK_COLUMN_SIDES } from "./layout";

export function WorkColumn(props: { hostId: string; sessionId: string; /** The card's width (workCardWidth). */ width: number; tasks: SessionTasks }): JSX.Element {
  return (
    <View
      class="shrink-0"
      style={{ width: props.width + WORK_COLUMN_SIDES, paddingLeft: panesShown() ? PANE_GAP : 0 }}
      testID="work-column"
    >
      <View
        class={cx("min-h-0 flex-1 overflow-hidden bg-surface0", panesShown() ? "rounded-l-(--radius-pane)" : "border-l border-border")}
        style={{ paddingTop: safeInsets().top }}
        testID="work-pane"
      >
        {/* The chat's header row beside it (ScreenHeader): one height and one line under both. */}
        <View
          desktop={{ windowDrag: true }}
          class="shrink-0 flex-row items-center border-b border-border px-[18px] select-none"
          style={{ height: HEADER_INNER_HEIGHT }}
          testID="work-pane-title"
        >
          <UiText size="sm" class={cx(weightClass("medium"), "text-foreground")}>
            Work
          </UiText>
        </View>
        <WorkCard hostId={props.hostId} sessionId={props.sessionId} variant="column" tasks={props.tasks} />
      </View>
    </View>
  );
}
