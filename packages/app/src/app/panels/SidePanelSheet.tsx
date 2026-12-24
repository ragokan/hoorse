// The side panel as a bottom sheet: where the main column has no room for the chat beside the narrowest
// panel (`sidePanelPresentation() === "sheet"`). It opens at the medium detent, which fits a Git tab with its
// commit box and a few changed files, and a drag on the header takes it to the large one (a file tree, a diff); a drag down closes it, and
// the backdrop is the 0.52 black. Inside: the tab row with the close X and a bottom divider (the tab row names the
// panel, so the sheet has no title row of its own), then the tab's body.
import { View } from "nsh";
import { SidePanelHeaderActionSlot, SidePanelTabRowSlot } from "../layout/slots";
import { BottomSheet, IconButton, type SnapPoint, SHEET_BACKDROP_OPACITY, useSheetHiddenBottom, ToastHost, verticalHitSlop } from "../../ui";
import { activeSidePanelScope, sidePanelSheetVisible } from "./active";
import { TabBody, targetOf } from "./SidePanelColumn";
import { hideSidePanel, sidePanel, WORK_TAB_ID, type SidePanelScope } from "./side-panel-store";

/** The sheet's detents: it opens at the first (65 % of the window) and a drag takes it to the second (92 %). */
export const SIDE_PANEL_SHEET_SNAP_POINTS: SnapPoint[] = ["65%", "92%"];

/** The close X is a 28 pt box like the tab row's "+": its press area reaches 44 pt above and below, 4 pt sideways. */
const CLOSE_SIZE = 28;
const closeHitSlop = () => ({ ...verticalHitSlop(CLOSE_SIZE), left: 4, right: 4 });

/**
 * The sheet's top bar, the part of the sheet a drag pans: the tab row, the active tab's actions (an open
 * file's) and the close X.
 */
function SheetHeader(props: { scope: SidePanelScope; onClose: () => void }) {
  return (
    <View class="shrink-0 flex-row items-center border-b border-border pb-1.5" testID="side-panel-sheet-header">
      <View class="min-w-0 flex-1">
        <SidePanelTabRowSlot.Outlet scope={props.scope} />
      </View>
      <SidePanelHeaderActionSlot.Outlet scope={props.scope} />
      <View class="pl-1 pr-2">
        <IconButton
          icon="x"
          size="small"
          compact
          accessibilityLabel="Close"
          style={{ width: CLOSE_SIZE, height: CLOSE_SIZE }}
          hitSlop={closeHitSlop()}
          testID="side-panel-sheet-close"
          onPress={props.onClose}
        />
      </View>
    </View>
  );
}

/** The tab body above the part of the panel that hangs below the visible sheet at the medium detent. */
function SheetBody(props: { scope: SidePanelScope }) {
  const hiddenBottom = useSheetHiddenBottom();
  return (
    <View class="min-h-0 flex-1" style={{ paddingBottom: hiddenBottom() }}>
      <TabBody scope={props.scope} coversChat />
      {/* The sheet covers the shell's toasts. */}
      <ToastHost />
    </View>
  );
}

export function SidePanelSheet() {
  const workTabActive = () => {
    const scope = activeSidePanelScope();
    return scope !== null && sidePanel(scope).activeTabId === WORK_TAB_ID;
  };
  /** A session's or a side chat's composer clears the safe area itself. */
  const chatTabActive = () => {
    const scope = activeSidePanelScope();
    const kind = scope && targetOf(scope, sidePanel(scope).activeTabId)?.kind;
    return kind === "session" || kind === "side-chat";
  };
  const close = () => {
    const scope = activeSidePanelScope();
    if (scope) hideSidePanel(scope, "sheet");
  };
  return (
    <BottomSheet
      open={sidePanelSheetVisible()}
      // The selected workspace tab owns pane shortcuts via coversChat. The sheet takes Escape.
      overlayClaim={{ keys: ["escape"] }}
      onClose={close}
      snapPoints={SIDE_PANEL_SHEET_SNAP_POINTS}
      // The Work tab's body is one scroller: a claim over it would take the finger from the card on the web, where
      // responders arbitrate, so it pans like any scroller in a sheet (scrolls first, hands a drag down over at its top).
      contentPan={workTabActive()}
      padBottom={!chatTabActive()}
      header={
        <If when={activeSidePanelScope()}>
          {(scope) => <SheetHeader scope={scope()} onClose={close} />}
        </If>
      }
      backdropOpacity={SHEET_BACKDROP_OPACITY}
      accessibilityLabel="Side panel"
      testID="side-panel-sheet"
    >
      <If when={activeSidePanelScope()}>{(scope) => <SheetBody scope={scope()} />}</If>
    </BottomSheet>
  );
}
