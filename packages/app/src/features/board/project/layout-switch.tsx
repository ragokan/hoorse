// The Project view's Board/Table switch (PLAN-v2 §1.7): two icon segments at the end of the toolbar, on wide only (below
// 600 pt the Project view always uses chips). The choice is saved in the device prefs (`projectLayout`).
import type { JSX } from "nsh";
import { SegmentedControl } from "../../../ui";
import { boardPrefs, updateBoardPrefs } from "../prefs";

const OPTIONS = [
  { value: "board", label: "Board", icon: "square-kanban", iconOnly: true, testID: "project-layout-board" },
  { value: "table", label: "Table", icon: "table", iconOnly: true, testID: "project-layout-table" },
] as const;

export function ProjectLayoutSwitch(props: { compact: boolean }): JSX.Element | null {
  return (
    <If when={!props.compact}>
      <SegmentedControl
        size="sm"
        options={OPTIONS}
        value={boardPrefs().projectLayout}
        onChange={(projectLayout) => updateBoardPrefs({ projectLayout })}
        testID="project-layout"
      />
    </If>
  );
}
