// The session list, virtualized: the lines of sidebar-row-window.web.tsx's display index (a status group's
// header, its rows and "Show more") in NSH's List, which lays out only the lines near the
// viewport and recycles their cells. Rows are matched by key, so updates keep the reader's place (the source's
// topology anchor). When the route's session changes, its row scrolls to the middle unless all of it shows
// (use-reveal-selected-row.ts, RowWindow.reveal).
import { effect, List, signal, untracked, View, type JSX, type ListRef } from "nsh";
import type { SidebarEntry } from "../logic";
import { sizedValue } from "../../../ui";
import { useSidebar } from "../state";
import { GroupToggleRow, StatusGroupHeader } from "./GroupLists";
import { SessionRow, sessionRowHeight } from "./SessionRow";

/** RowWindow.reveal retries while rows measured late move the target out of view again. */
const REVEAL_ATTEMPTS = 3;
/** The list's side padding (`contentStyle`, the mockup's `.sb-list`): 8 pt, 10 on touch. */
const CONTENT_INSET = { touch: 10, pointer: 8 };

export function SessionList(props: { header: JSX.Element; footer: JSX.Element }) {
  const state = useSidebar();
  let list: ListRef | undefined;
  // The rows all of which show (viewability at a threshold of 1); null until the list reports.
  const viewable = signal<ReadonlySet<string> | null>(null);
  let shown: string | null = null;
  let pending: string | null = null;
  let attempts = 0;
  effect(() => {
    const selection = state.selection();
    const key = selection ? JSON.stringify([selection.serverId, selection.sessionID]) : null;
    const entries = state.entries();
    const seen = viewable();
    untracked(() => {
      if (key !== shown) {
        shown = key;
        pending = key;
        attempts = 0;
      }
      if (!pending || !list || !seen) return;
      if (seen.has(pending) || attempts >= REVEAL_ATTEMPTS) {
        pending = null;
        return;
      }
      // Not listed yet (its host still loading): wait for the topology to bring it.
      const index = entries.findIndex((entry) => entry.key === pending);
      if (index < 0) return;
      attempts += 1;
      list.scrollToIndex({ index, viewPosition: 0.5, animated: false });
    });
  });
  return (
    <List
      ref={(node) => {
        list = node;
      }}
      each={state.entries()}
      keyExtractor={(entry) => entry.key}
      estimatedItemSize={sessionRowHeight()}
      scrollbar={false}
      contentStyle={{ paddingHorizontal: sizedValue(CONTENT_INSET), paddingTop: 4, paddingBottom: 12 }}
      viewabilityConfig={{ itemVisibleThreshold: 1 }}
      onViewableItemsChange={(info) => viewable.set(new Set(info.viewableItems.map((token) => token.key)))}
      onScrollDragStart={() => {
        pending = null;
      }}
      header={props.header}
      footer={props.footer}
      class="min-h-0 flex-1"
      testID="sidebar-scroll"
    >
      {(entry) => (
        <View>
          <EntryLine entry={entry()} />
        </View>
      )}
    </List>
  );
}

/** A line's content. */
function EntryLine(props: { entry: SidebarEntry }) {
  const state = useSidebar();
  const entry = () => props.entry;
  const of =
    <K extends SidebarEntry["kind"]>(kind: K) =>
    (): Extract<SidebarEntry, { kind: K }> | null => {
      const current = entry();
      return current.kind === kind ? (current as Extract<SidebarEntry, { kind: K }>) : null;
    };
  const session = of("session");
  const status = of("status");
  const more = of("more");
  return (
    <>
      <If when={session()}>{(line) => <SessionRow node={line().node} statusGrouped={line().block !== "status:pinned"} />}</If>
      <If when={status()}>{(line) => <StatusGroupHeader group={line().group} collapsed={line().collapsed} />}</If>
      <If when={more()}>
        {(line) => <GroupToggleRow expanded={line().expanded} testID={line().testID} onPress={() => state.togglePreview(line().block)} />}
      </If>
    </>
  );
}
