// The side panel as a bottom sheet: where the main column has
// no room for the chat beside the narrowest panel (`sidePanelPresentation() === "sheet"`). One
// 92 % snap point, a drag down closes it, the 0.52 backdrop; inside, the active tab's header (its
// icon, its label, a close X), the tab row with a bottom divider, then the tab's body.
import { Text, View } from "nsh";
import { BottomSheet, FULL_SHEET_SNAP_POINTS, SHEET_BACKDROP_OPACITY } from "../../ui/mobile/bottom-sheet";
import { SidePanelHeaderActionSlot, SidePanelTabRowSlot } from "../layout/slots";
import { cx, Icon, IconButton, textSize } from "../ui";
import { weightClass } from "../../ui/design/weights";
import { activeSidePanelScope, sidePanelSheetVisible } from "./active";
import { TabBody, targetOf } from "./SidePanelColumn";
import { hideSidePanel, sidePanel, WORK_TAB_ID, type SidePanelScope } from "./side-panel-store";
import { tabIcon, tabTitle } from "./tab-kinds";

/** SheetHeaderView: the leading icon, the title, the actions and the close X. */
function ActiveTabHeader(props: { scope: SidePanelScope; onClose: () => void }) {
  const target = () => targetOf(props.scope, sidePanel(props.scope).activeTabId);
  return (
    <View class="min-h-[44px] flex-row items-center gap-2 px-4 pb-2" testID="side-panel-sheet-header">
      <If when={target()}>
        {(t) => (
          <>
            <If when={tabIcon(t())}>{(icon) => <Icon name={icon()} size={16} color="foreground-muted" />}</If>
            <Text
              class={cx("min-w-0 flex-1 text-foreground", weightClass("medium"), textSize.base)}
              style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
            >
              {tabTitle(t())}
            </Text>
          </>
        )}
      </If>
      <View class="flex-row items-center">
        <SidePanelHeaderActionSlot.Outlet scope={props.scope} />
      </View>
      <IconButton
        icon="x"
        size="large"
        round
        accessibilityLabel="Close"
        testID="side-panel-sheet-close"
        onPress={props.onClose}
      />
    </View>
  );
}

export function SidePanelSheet() {
  const workTabActive = () => {
    const scope = activeSidePanelScope();
    return scope !== null && sidePanel(scope).activeTabId === WORK_TAB_ID;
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
      snapPoints={FULL_SHEET_SNAP_POINTS}
      // The Work tab's body is one scroller: a claim over it would take the finger from the card on the web, where
      // responders arbitrate, so it pans like any scroller in a sheet (scrolls first, hands a drag down over at its top).
      contentPan={workTabActive()}
      header={
        <If when={activeSidePanelScope()}>
          {(scope) => <ActiveTabHeader scope={scope()} onClose={close} />}
        </If>
      }
      backdropOpacity={SHEET_BACKDROP_OPACITY}
      accessibilityLabel="Side panel"
      testID="side-panel-sheet"
    >
      <If when={activeSidePanelScope()}>
        {(scope) => (
          <View class="min-h-0 flex-1">
            <View class="shrink-0 border-b border-border pb-1">
              <SidePanelTabRowSlot.Outlet scope={scope()} />
            </View>
            <View class="min-h-0 flex-1">
              <TabBody scope={scope()} coversChat />
            </View>
          </View>
        )}
      </If>
    </BottomSheet>
  );
}
