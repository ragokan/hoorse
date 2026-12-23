// The tab row: Files, Git, then the closable tabs in the order they opened, then "+" (the "+" menu: New Side
// chat). A file tab has a context menu, a Material icon, its name as the label and its path as the
// tooltip. The row
// is the ui `Tabs`; a tab kind's own presentation comes from the shell's tab-kind registry, and
// closing goes through the shell (a kind's `beforeClose` may keep the tab).
import { signal, View, type JSX } from "nsh";
import {
  action,
  FILES_TAB_ID,
  GIT_TAB_ID,
  isCompact,
  isFixedTabId,
  orderedTabIds,
  requestCloseSidePanelTab,
  runAction,
  selectSidePanelTab,
  sidePanel,
  tabIcon,
  tabTitle,
  tabStatus,
  tabTooltip,
  tabUnread,
  type PanelTarget,
  type SidePanelScope,
} from "../../app";
import { fixedTabsShown, scopeKey, sidePanelOpenCount, WORK_TAB_ID } from "../../app/panels/side-panel-store";
import { BookTextProvider, FileIcon, Icon, IconButton, Menu, MenuItem, Tabs, TOOLTIP_DELAY, type TabItem, UiText, verticalHitSlop, controlSizing, type ControlSizing } from "../../ui";
import type { Edges } from "nsh";
import { FILE_ACTIONS_MENU_WIDTH, FileTabMenuItems } from "../files";
import { useWorkSummary } from "../work";

/** PanelTabIcon's size. */
const TAB_ICON_SIZE = 14;
/** buttonControlHeight.xs: "+" is as tall as a tab, and square. */
export const NEW_TAB_SIZE = 28;

/**
 * The "+" is a 28 pt square (its style overrides the IconButton's touch frame). On touch its top and bottom reach 44 (8 a side);
 * sideways it stops at the Files tab's edge, 4 pt away, so the two presses never overlap. The pointer keeps 4 a side.
 */
export function newTabHitSlop(sizing: ControlSizing = controlSizing()): number | Partial<Edges> {
  if (sizing !== "touch") return 4;
  return { ...verticalHitSlop(NEW_TAB_SIZE, sizing), left: 4, right: 4 };
}
const MENU_ICON_SIZE = 14;

function targetOf(scope: SidePanelScope, tabId: string): PanelTarget | null {
  if (tabId === FILES_TAB_ID) return { kind: "files" };
  if (tabId === GIT_TAB_ID) return { kind: "changes" };
  if (tabId === WORK_TAB_ID) return { kind: "work" };
  return sidePanel(scope).tabs.find((tab) => tab.id === tabId)?.target ?? null;
}

/** The Work tab's count after its label: 12 pt bold, pill-yellow, tabular numerals. Nothing at 0. */
function WorkTabCount(props: { scope: SidePanelScope }): JSX.Element {
  const work = useWorkSummary(props.scope.hostId, props.scope.sessionId ?? "");
  return (
    <If when={work.count()}>
      {(count) => (
        <View class="flex-row items-center" testID="side-panel-work-count">
          <UiText
            control
            size="xs"
            leading="tight-xs"
            weight="bold"
            color="status-pill-neutral"
            numberOfLines={1}
            style={{ fontVariant: ["tabular-nums" as const] }}
          >
            {String(count())}
          </UiText>
        </View>
      )}
    </If>
  );
}

function filePath(target: PanelTarget | null): string | null {
  return target?.kind === "file" && typeof target.path === "string" ? target.path : null;
}

function fileName(path: string): string {
  return path.split("/").filter(Boolean).pop() ?? path;
}

export function SidePanelTabRow(props: { scope: SidePanelScope }) {
  const items = (): TabItem[] =>
    orderedTabIds(sidePanel(props.scope), fixedTabsShown(props.scope)).map((id) => {
      const target = targetOf(props.scope, id) ?? { kind: id };
      const path = filePath(target);
      return {
        id,
        label: tabTitle(target),
        trailing: id === WORK_TAB_ID ? <WorkTabCount scope={props.scope} /> : undefined,
        icon: path !== null ? undefined : tabIcon(target),
        leading: path !== null ? <FileIcon fileName={fileName(path)} size={TAB_ICON_SIZE} /> : undefined,
        tooltip: tabTooltip(target),
        // tab-row.tsx: the kind's unread mark (a /btw answer not yet read); the row hides it on the active tab.
        unread: tabUnread(target),
        // PanelTabIcon's StatusIcon: the kind's activity (a session or Side chat tab's `sessionActivityState`).
        status: tabStatus(target),
        closable: !isFixedTabId(id),
        // Only file tabs have a context menu (FileTabContextMenu).
        menu: path !== null,
        testID: `side-panel-tab-${id}`,
      };
    });
  const tabMenu = (tab: TabItem) => {
    const path = filePath(targetOf(props.scope, tab.id));
    return path !== null ? <FileTabMenuItems scope={props.scope} path={path} /> : <></>;
  };
  return (
    <BookTextProvider>
    <Tabs
      tabs={items()}
      selected={sidePanel(props.scope).activeTabId}
      onSelect={(id) => selectSidePanelTab(props.scope, id)}
      onClose={(id) => void requestCloseSidePanelTab(props.scope, id)}
      tabMenu={tabMenu}
      tabMenuWidth={FILE_ACTIONS_MENU_WIDTH}
      actions={<SidePanelNewTabMenu scope={props.scope} />}
      accessibilityLabel="Side panel tabs"
      testID="side-panel-tab-row"
      owner={scopeKey(props.scope)}
      opened={sidePanelOpenCount(props.scope)}
    />
    </BookTextProvider>
  );
}

const SIDE_CHAT_ACTION = "session.side-chat";

/**
 * The "+" after the last tab: New Side chat, from the feature that registers it. While the action is off the item
 * says why (the action's `reason`, as `newTab.sideChat.reason`); with no action registered there
 * is no main chat to fork.
 */
export function SidePanelNewTabMenu(props: { scope?: SidePanelScope }) {
  const sideChat = () => action(SIDE_CHAT_ACTION);
  const sideChatEnabled = () => Boolean(sideChat()?.enabled());
  const sideChatDescription = () => {
    const current = sideChat();
    return current ? (current.reason() ?? undefined) : "No main chat to fork";
  };
  // The ui Menu keeps the trigger's tooltip closed while it is open (Radix).
  const open = signal(false);
  return (
    <View class="items-center justify-center" style={{ width: NEW_TAB_SIZE, height: NEW_TAB_SIZE }}>
      <Menu
        open={open()}
        onOpenChange={(next) => open.set(next)}
        trigger={
          <IconButton
            size="small"
            compact={isCompact()}
            icon="plus"
            accessibilityLabel="New tab"
            tooltip="New tab"
            tooltipDelay={TOOLTIP_DELAY.toolbar}
            expanded={open()}
            hasPopup
            style={{ width: NEW_TAB_SIZE, height: NEW_TAB_SIZE }}
            hitSlop={newTabHitSlop()}
            testID="side-panel-new-tab"
          />
        }
        placement="bottom"
        align="start"
        offset={4}
        minWidth={200}
        testID="side-panel-new-tab-menu"
      >
        <MenuItem
          label="New Side chat"
          leading={<Icon name="square-pen" size={MENU_ICON_SIZE} color="foreground-muted" />}
          description={sideChatDescription()}
          disabled={!sideChatEnabled()}
          testID="side-panel-new-side-chat"
          onSelect={() => runAction(SIDE_CHAT_ACTION, { source: "menu" })}
        />
      </Menu>
    </View>
  );
}