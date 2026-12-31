// The side panel column: its frame (`surface-sidebar`, a pane of its own (layout/panes.ts); without panes its
// `border` left edge is the gap the shell's resize handle takes before the column, layout/Shell.tsx HANDLE_POINT),
// its 36 pt tab rail with a bottom divider, and the active tab's body from the tab-kind registry.
import { computed, effect, signal, Text, untracked, View } from "nsh";
import { HEADER_INNER_HEIGHT } from "../constants";
import { safeInsets } from "../platform/safe-area";
import { SidePanelHeaderActionSlot, SidePanelTabRowSlot } from "../layout/slots";
import { BookTextProvider, cx, Tabs, textSize, type TabItem } from "../../ui";
import { activeSidePanelScope, sidePanelColumnVisible } from "./active";
import { requestCloseSidePanelTab } from "./close";
import {
  FILES_TAB_ID,
  fixedTabsShown,
  GIT_TAB_ID,
  isFixedTabId,
  orderedTabIds,
  selectSidePanelTab,
  sidePanel,
  sidePanelTabState,
  setSidePanelTabState,
  WORK_TAB_ID,
  type PanelTarget,
  type SidePanelScope,
  scopeKey,
} from "./side-panel-store";
import { paneClass } from "../layout/panes";
import { RetainedPanelActivity } from "../layout/retained-panel";
import { followSidePanelColumn, PaneFocusArea } from "./pane-focus";
import { visitPanelTab } from "./retention";
import { SidePanelToggle } from "./SidePanelToggle";
import { panelTabKind, tabIcon, tabTitle, tabTooltip } from "./tab-kinds";

export function targetOf(scope: SidePanelScope, tabId: string): PanelTarget | null {
  if (tabId === FILES_TAB_ID) return { kind: "files" };
  if (tabId === GIT_TAB_ID) return { kind: "changes" };
  if (tabId === WORK_TAB_ID) return { kind: "work" };
  return sidePanel(scope).tabs.find((t) => t.id === tabId)?.target ?? null;
}

/**
 * The default tab row (through the ui `Tabs`): Files, Git, then the closable tabs
 * in the order they opened. A feature replaces it by registering on `SidePanelTabRowSlot` (unread
 * dots, context menus, the "+" menu).
 */
export function DefaultTabRow(props: { scope: SidePanelScope }) {
  const items = (): TabItem[] =>
    orderedTabIds(sidePanel(props.scope), fixedTabsShown(props.scope)).map((id) => {
      const target = targetOf(props.scope, id) ?? { kind: id };
      return {
        id,
        label: tabTitle(target),
        icon: tabIcon(target),
        tooltip: tabTooltip(target),
        closable: !isFixedTabId(id),
        testID: `side-panel-tab-${id}`,
      };
    });
  return (
    <BookTextProvider>
    <Tabs
      tabs={items()}
      selected={sidePanel(props.scope).activeTabId}
      onSelect={(id) => selectSidePanelTab(props.scope, id)}
      onClose={(id) => void requestCloseSidePanelTab(props.scope, id)}
      accessibilityLabel="Side panel tabs"
      testID="side-panel-tab-row"
    />
    </BookTextProvider>
  );
}

/** One retained tab body: mounted while its tab is among the recent three, hidden otherwise. */
function RetainedTabBody(props: { scope: SidePanelScope; tabId: string; coversChat?: boolean }) {
  const tabId = props.tabId;
  const active = computed(() => sidePanel(props.scope).activeTabId === tabId);
  const render = () =>
    untracked(() => {
      const scope = props.scope;
      const target = targetOf(scope, tabId);
      if (!target) return null;
      const kind = panelTabKind(target.kind);
      if (!kind) {
        return (
          <View class="flex-1 items-center justify-center p-6" testID="side-panel-placeholder">
            <Text class={cx("text-center text-foreground-muted", textSize.sm)}>{tabTitle(target)}</Text>
          </View>
        );
      }
      return kind.render({
        scope,
        tabId,
        target: () => targetOf(scope, tabId) ?? target,
        active: () => sidePanel(scope).activeTabId === tabId,
        state: () => sidePanelTabState(scope, tabId),
        setState: (next) => setSidePanelTabState(scope, tabId, next),
      });
    });
  // The body is the panel's focus area; the tab rail is not.
  // A retained tab that is not showing hides with display:none (the text-file preview/source
  // toggle's pattern), keeping its scroll and drafts mounted.
  return (
    <PaneFocusArea
      scope={props.scope}
      pane="panel"
      tabId={tabId}
      coversChat={props.coversChat}
      class="min-h-0 flex-1"
      testID="side-panel-body"
      style={{ flex: active() ? 1 : 0, display: active() ? "flex" : "none" }}
    >
      <RetainedPanelActivity active={active()}>{render()}</RetainedPanelActivity>
    </PaneFocusArea>
  );
}

/**
 * The panel's tab bodies: the active tab and the most
 * recent tabs before it stay mounted (hidden), up to three open tabs (retention.ts visitPanelTab; a close frees its
 * place, an evicted tab mounts again only when visited), in stable tab order. A body mounts again only when its scope, tab or kind changes: `sidePanel(scope)`
 * is a new record on every write (a tab's state, a width, a retarget), so each body is keyed by a
 * string computed from its scope, tab and kind (computeds skip equal values) and made untracked. The tab
 * reads its state through its own props (`state()`, `defineTabState`'s `get`).
 */
export function TabBody(props: { scope: SidePanelScope; /** The sheet's bodies cover the chat (PaneFocusArea `coversChat`). */ coversChat?: boolean }) {
  const recent = signal<{ key: string; tabs: readonly string[] }>({ key: "", tabs: [] });
  effect(() => {
    const scope = props.scope;
    const key = scopeKey(scope);
    const panel = sidePanel(scope);
    const activeTabId = panel.activeTabId;
    // A close frees its place: the closed tab leaves the list with the write that closes it. A tab that was evicted
    // mounts again only when it is visited, not to fill the place a close freed.
    const open = orderedTabIds(panel, fixedTabsShown(scope));
    untracked(() => {
      const current = recent();
      const base = current.key === key ? current.tabs : [];
      const next = visitPanelTab(base, activeTabId, open);
      if (current.key !== key || next !== base) recent.set({ key, tabs: next });
    });
  });
  const retained = computed(() => {
    const scope = props.scope;
    const key = scopeKey(scope);
    const panel = sidePanel(scope);
    // The active tab is always retained, even for the moment before the effect above records it.
    const seen = new Set([...(recent().key === key ? recent().tabs : []), panel.activeTabId]);
    return orderedTabIds(panel, fixedTabsShown(scope))
      .filter((id) => seen.has(id))
      .map((id) => {
        const target = targetOf(scope, id);
        const kind = target ? panelTabKind(target.kind) : undefined;
        // The scope and the kind's registration (a feature registering over a placeholder) are part of the key:
        // Files has one tab id in every scope, and its body holds the scope it mounted with.
        return { id, key: `${key}\n${id}\n${target?.kind ?? ""}\n${kind ? kindToken(kind) : ""}` };
      });
  });
  return (
    <Each of={retained()} key={(tab) => tab.key}>
      {(tab) => <RetainedTabBody scope={props.scope} tabId={untracked(tab).id} coversChat={props.coversChat} />}
    </Each>
  );
}

/** A stable id per registered kind object, for TabBody's key. */
const kindTokens = new WeakMap<object, number>();
let nextKindToken = 1;
function kindToken(kind: object): number {
  let token = kindTokens.get(kind);
  if (token === undefined) {
    token = nextKindToken++;
    kindTokens.set(kind, token);
  }
  return token;
}

export function SidePanelColumn() {
  followSidePanelColumn();
  // A folder's column that was never shown mounts no
  // tab (a closed panel reads nothing from the daemon); once shown, collapsing it hides it without
  // unmounting, so a file keeps its scroll position.
  const shownScopes = signal<ReadonlySet<string>>(new Set());
  effect(() => {
    const scope = activeSidePanelScope();
    if (!scope || !sidePanelColumnVisible()) return;
    const key = scopeKey(scope);
    const shown = untracked(shownScopes);
    if (!shown.has(key)) shownScopes.set(new Set([...shown, key]));
  });
  const bodyShown = (scope: SidePanelScope) => shownScopes().has(scopeKey(scope));
  return (
    <If when={activeSidePanelScope()}>
      {(scope) => (
        <View
          class={cx("min-h-0 min-w-0 flex-1 overflow-hidden bg-surface-sidebar", paneClass())}
          style={{ paddingTop: safeInsets().top }}
          testID="side-panel"
        >
          <View
            desktop={{ windowDrag: true }}
            class="relative shrink-0 flex-row items-center"
            style={{ minHeight: HEADER_INNER_HEIGHT }}
            testID="side-panel-tab-bar"
          >
            <View class="min-w-0 flex-1">
              <SidePanelTabRowSlot.Outlet scope={scope()} />
            </View>
            <View class="mr-1 flex-row items-center">
              <SidePanelHeaderActionSlot.Outlet scope={scope()} />
              {/* The column's own toggle (columnHeaderAction), with the window's traffic lights. */}
              <SidePanelToggle scope={scope()} placement="column" />
            </View>
            <View class="absolute bottom-0 left-0 right-0 h-px bg-border" />
          </View>
          <If when={bodyShown(scope())}>
            <TabBody scope={scope()} />
          </If>
        </View>
      )}
    </If>
  );
}

SidePanelTabRowSlot.register((props) => <DefaultTabRow scope={props.scope} />);
