// The compact sheet's tab row shows the open file's actions in a "File actions" … button, the file tab's
// context menu items (menu 240 wide, ids `file-sheet-*`), a 28 pt box like the "+" beside it. The wide column has no such button: the file's
// own toolbar carries them.
import { signal } from "nsh";
import { activeSidePanelFile, sidePanelSheetVisible, type SidePanelScope } from "../../app";
import { IconButton, Menu } from "../../ui";
import { FILE_ACTIONS_MENU_WIDTH, FileTabMenuItems } from "../files";
import { NEW_TAB_SIZE, newTabHitSlop } from "./tab-row";

function FileSheetActions(props: { scope: SidePanelScope; path: string }) {
  // The ui Menu keeps the trigger's tooltip closed while it is open (Radix).
  const open = signal(false);
  return (
    <Menu
      open={open()}
      onOpenChange={(next) => open.set(next)}
      trigger={
        <IconButton
          size="small"
          compact
          icon="dots"
          accessibilityLabel="File actions"
          expanded={open()}
          hasPopup
          color="foreground-muted"
          hoverColor="foreground-muted"
          style={{ width: NEW_TAB_SIZE, height: NEW_TAB_SIZE }}
          hitSlop={newTabHitSlop()}
          testID="file-sheet-actions"
        />
      }
      placement="bottom"
      align="end"
      width={FILE_ACTIONS_MENU_WIDTH}
      contentTestID="file-sheet-actions-menu"
      compactMode="sheet"
    >
      <FileTabMenuItems scope={props.scope} path={props.path} testIDPrefix="file-sheet" />
    </Menu>
  );
}

/** `SidePanelHeaderActionSlot`'s entry: the file's actions while the sheet shows a file tab. */
export function SidePanelFileSheetActions(props: { scope: SidePanelScope }) {
  const path = () => (sidePanelSheetVisible() ? (activeSidePanelFile(props.scope)?.path ?? null) : null);
  return <If when={path()}>{(file) => <FileSheetActions scope={props.scope} path={file()} />}</If>;
}
