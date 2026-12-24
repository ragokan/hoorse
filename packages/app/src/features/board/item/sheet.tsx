// The item page on the phone: a bottom sheet over the Board's list, at 65 % and 92 % (the side panel sheet's detents). The title, the
// checks that need a look with the review, the sessions with their needs, Open session and GitHub, then the text and comments, which
// scroll at 92 %. Closing it (backdrop, drag, Android Back) tells the owner, who replaces the route with the same route without `item`.
import { signal, View, type JSX } from "nsh";
import { BottomSheet, BottomSheetScroll, Button, IconButton, SHEET_BACKDROP_OPACITY, type SnapPoint, ToastHost } from "../../../ui";
import { openRepositoryUrl } from "../../work/actions";
import { ItemActionsMenu } from "../actions/menu";
import { Comments, Description, Headline } from "./body";
import { ItemGate, StaleNote, type ReadyItem } from "./content";
import { PullStatusCard } from "./pull";
import { createItemSessions, SessionRows, StartFailure } from "./sessions";
import type { ItemModel } from "./store";

export const ITEM_SHEET_SNAP_POINTS: SnapPoint[] = ["65%", "92%"];

function SheetContent(props: { hostId: string; ready: () => ReadyItem; leave: (go: () => void) => void }): JSX.Element {
  const item = () => props.ready().item;
  // The sheet closes before a jump: its session or the new session opens on the page below.
  const sessions = createItemSessions({ hostId: () => props.hostId, item, leave: props.leave });
  const pull = () => {
    const value = item().pull;
    return value && (value.checkRuns.length > 0 || value.item.state === "open" || value.item.state === "draft") ? value : undefined;
  };
  const newest = () => sessions.sessions()[0];
  return (
    <View class="flex-col gap-[12px]" testID="board-item-sheet-content">
      <Headline item={item()} login={props.ready().login} compact />
      <If when={pull()}>{(value) => <PullStatusCard pull={value()} />}</If>
      <SessionRows model={sessions} />
      <StartFailure failure={sessions.failure} />
      <View class="flex-row items-center gap-[8px]">
        <If when={newest()} else={sessions.newSession("default")}>
          {(session) => (
            <Button variant="default" accessibilityLabel="Open session" testID="board-open-session" onPress={() => sessions.open(session())}>
              Open session
            </Button>
          )}
        </If>
        <Button variant="outline" leftIcon="external-link" accessibilityLabel="Open on GitHub" testID="board-item-github" onPress={() => openRepositoryUrl(item().url)}>
          GitHub
        </Button>
        <ItemActionsMenu hostId={props.hostId} item={item()} mode="press">
          <IconButton icon="dots" accessibilityLabel="More actions" hasPopup testID="board-item-more" />
        </ItemActionsMenu>
      </View>
      <View class="flex-col gap-[14px] pt-[4px]">
        <Description item={item()} />
        <Comments item={item()} />
        <StaleNote stale={props.ready().stale} />
      </View>
    </View>
  );
}

export function ItemSheet(props: { hostId: string; itemRef: string; model: ItemModel; onClose: () => void }): JSX.Element {
  const open = signal(true);
  /** A jump waiting for the sheet to go: the route first replaces itself without the item, then the jump pushes its own. */
  let jump: (() => void) | undefined;
  const leave = (go: () => void) => {
    jump = go;
    open.set(false);
  };
  return (
    <BottomSheet
      open={open()}
      onClose={() => open.set(false)}
      // The sheet has gone (whoever closed it): the owner replaces the route without the item, then a jump from it runs.
      onDismiss={() => {
        props.onClose();
        const go = jump;
        jump = undefined;
        go?.();
      }}
      snapPoints={ITEM_SHEET_SNAP_POINTS}
      backdropOpacity={SHEET_BACKDROP_OPACITY}
      accessibilityLabel="Item"
      testID="board-item-sheet"
    >
      <BottomSheetScroll fill contentClass="px-[16px] pt-[4px]">
        <ItemGate hostId={props.hostId} model={props.model}>
          {(ready) => (
            <Each of={[ready().item.ref]} key={(ref) => ref}>
              {() => <SheetContent hostId={props.hostId} ready={ready} leave={leave} />}
            </Each>
          )}
        </ItemGate>
      </BottomSheetScroll>
      {/* The sheet covers the shell's toasts. */}
      <ToastHost />
    </BottomSheet>
  );
}
