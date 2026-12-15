// The side panel's toggle (side-panel/toggle-button.tsx, layout.tsx SidePanelToggle). Who draws it
// (resolveSidePanelToggleOwner): with the window's traffic lights, the column draws its own at the
// right of its tab rail while it shows, and a screen header draws one only while the panel is
// hidden; without them, the header always does.
import { type JSX } from "nsh";
import { HeaderToggleButton, tooltipKeys } from "../headers";
import { focusModeActive } from "../layout/panel-state";
import { hasTopLeftWindowControls } from "../window/chrome";
import { isSidePanelShowing, sidePanelPresentation } from "./presentation";
import { sidePanelSuppressed } from "./active";
import { hideSidePanel, revealSidePanel, sidePanel, sidePanelSheetOpen, type SidePanelScope } from "./side-panel-store";

/** The scope's panel shows (isSidePanelShowing): the open column outside focus mode, or the raised sheet; not suppressed (reactive). */
export function sidePanelShowing(scope: SidePanelScope): boolean {
  if (sidePanelSuppressed()) return false;
  return isSidePanelShowing({
    presentation: sidePanelPresentation(),
    open: sidePanel(scope).open,
    sheetOpen: sidePanelSheetOpen(scope),
    focusMode: focusModeActive(),
  });
}

export interface SidePanelToggleProps {
  scope: SidePanelScope;
  /** `"header"` (default): a screen header's. `"column"`: the column's own, which the shell draws. */
  placement?: "header" | "column";
}

/** The toggle (`panel`, "Toggle side panel" with ⌘L), drawn where its owner says. */
export function SidePanelToggle(props: SidePanelToggleProps): JSX.Element {
  const expanded = () => sidePanelShowing(props.scope);
  // None while a screen suppresses the panel.
  const shown = () =>
    !sidePanelSuppressed() &&
    (props.placement === "column" ? hasTopLeftWindowControls() : !(hasTopLeftWindowControls() && expanded()));
  return (
    <If when={shown()}>
      <HeaderToggleButton
        icon="panel"
        tooltipLabel="Toggle side panel"
        tooltipKeys={tooltipKeys("sidebar.toggle.right")}
        tooltipSide="left"
        accessibilityLabel={expanded() ? "Hide side panel" : "Show side panel"}
        testID="side-panel-toggle"
        onPress={() => (expanded() ? hideSidePanel(props.scope) : revealSidePanel(props.scope))}
      />
    </If>
  );
}