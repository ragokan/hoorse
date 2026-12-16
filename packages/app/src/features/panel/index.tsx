// Registers the side panel chrome into the shell: the tab row (Files, file icons, a file tab's
// context menu, "+") and, in the compact sheet's header, the open file's actions. Call
// `registerPanelFeature()` once at startup; it returns a function that removes it.
import { registerPanelTabKind, SidePanelHeaderActionSlot, SidePanelTabRowSlot } from "../../app";
import { SidePanelFileSheetActions } from "./file-sheet-actions";
import { SidePanelTabRow } from "./tab-row";
import { WorkTabBody } from "./work-tab";

export function registerPanelFeature(): () => void {
  const removeTabRow = SidePanelTabRowSlot.register((props) => <SidePanelTabRow scope={props.scope} />);
  const removeSheetActions = SidePanelHeaderActionSlot.register((props) => <SidePanelFileSheetActions scope={props.scope} />);
  const removeWorkTab = registerPanelTabKind({
    kind: "work",
    title: () => "Work",
    icon: () => "work",
    tooltip: () => "Work",
    render: (props) => <WorkTabBody scope={props.scope} />,
  });
  return () => {
    removeWorkTab();
    removeSheetActions();
    removeTabRow();
  };
}

export { SidePanelTabRow, SidePanelNewTabMenu } from "./tab-row";
export { WorkTabBody } from "./work-tab";
