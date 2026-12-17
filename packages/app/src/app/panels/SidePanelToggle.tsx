// The side panel's toggle (layout.tsx SidePanelToggle). Who draws it
// (resolveSidePanelToggleOwner): with the window's traffic lights, the column draws its own at the
// right of its tab rail while it shows, and a screen header draws one only while the panel is
// hidden; without them, the header always does.
import { type JSX, untracked, View } from "nsh";
import { HeaderToggleButton, tooltipKeys } from "../headers";
import { focusModeActive } from "../layout/panel-state";
import { isCompact } from "../platform/form-factor";
import { UiText } from "../ui";
import { hasTopLeftWindowControls } from "../window/chrome";
import { isSidePanelShowing, sidePanelPresentation } from "./presentation";
import { sidePanelSuppressed } from "./active";
import { hideSidePanel, revealSidePanel, selectSidePanelTab, sidePanel, sidePanelSheetOpen, WORK_TAB_ID, type SidePanelScope } from "./side-panel-store";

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
  /** The Work count shown in the accent badge on a phone (hidden when 0 or on wider layouts). */
  count?: () => number;
}

/** The accent count badge: a 16 pt circle, 12 pt bold accent-foreground text, 2 pt surface0 ring. */
function ToggleCountBadge(props: { count: () => number }): JSX.Element {
  return (
    <View class="pointer-events-none absolute -right-px -top-px items-center justify-center rounded-(--radius-round) bg-surface0 p-0.5" testID="side-panel-toggle-badge-ring">
      <View class="h-4 min-w-4 items-center justify-center rounded-(--radius-round) bg-accent px-1" testID="side-panel-toggle-badge">
        <UiText control size="xs" leading="tight-xs" weight="bold" color="accent-foreground" numberOfLines={1} style={{ fontVariant: ["tabular-nums" as const] }} testID="side-panel-toggle-count">
          {String(props.count())}
        </UiText>
      </View>
    </View>
  );
}

/**
 * The header button's press. Hiding hides. Showing a sheet (the phone) lands on Work, whichever tab was
 * used last; a session with no Work tab keeps its tab, since selecting a tab that is not shown does nothing.
 * The column and every other way in (a file link, the Git pill) keep the tab they name.
 */
export function pressSidePanelToggle(scope: SidePanelScope): void {
  if (sidePanelShowing(scope)) {
    hideSidePanel(scope);
    return;
  }
  if (untracked(sidePanelPresentation) === "sheet") selectSidePanelTab(scope, WORK_TAB_ID);
  revealSidePanel(scope);
}
/** The toggle (`panel`, "Toggle side panel" with ⌘L), drawn where its owner says. */
export function SidePanelToggle(props: SidePanelToggleProps): JSX.Element {
  const expanded = () => sidePanelShowing(props.scope);
  const count = () => (isCompact() && props.placement !== "column" ? (props.count?.() ?? 0) : 0);
  // None while a screen suppresses the panel.
  const shown = () =>
    !sidePanelSuppressed() &&
    (props.placement === "column" ? hasTopLeftWindowControls() : !(hasTopLeftWindowControls() && expanded()));
  return (
    <If when={shown()}>
      <View class="relative items-center justify-center">
        <HeaderToggleButton
          icon="panel"
          tooltipLabel="Toggle side panel"
          tooltipKeys={tooltipKeys("sidebar.toggle.right")}
          tooltipSide="left"
          accessibilityLabel={expanded() ? "Hide side panel" : "Show side panel"}
          testID="side-panel-toggle"
          onPress={() => pressSidePanelToggle(props.scope)}
        />
        <If when={count()}>{(value) => <ToggleCountBadge count={value} />}</If>
      </View>
    </If>
  );
}