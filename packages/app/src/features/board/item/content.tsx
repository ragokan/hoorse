// What both presentations of the item page draw while the read has no item to show (loading, an older host, gh, an error), and the
// gate that hands a ready item to the layout. One muted line says why, in the composer's `#` wording (PLAN §1.1).
import { View, type JSX } from "nsh";
import type { BoardItemDetail } from "@hoorse/protocol/board";
import { useCore } from "../../../core";
import { Alert, Button, Spinner, UiText } from "../../../ui";
import { WorkText } from "../../work/text";
import { boardLine } from "../line";
import { BOARD_OUTDATED, boardGhNote } from "../api";
import type { ItemModel, ItemState } from "./store";

/** The one muted line of a state that has no item. */
export function stateLine(state: ItemState, hostName: string): string | null {
  switch (state.kind) {
    case "outdated":
      return BOARD_OUTDATED;
    case "gh":
      return boardGhNote(state.gh, hostName);
    case "missing":
      return "GitHub has no such issue or pull request, or you can't read it";
    default:
      return null;
  }
}

export interface ReadyItem {
  item: BoardItemDetail;
  login: string | null;
  stale: boolean;
}

/** The ready value of a state, or null. */
export function readyOf(state: ItemState): ReadyItem | null {
  return state.kind === "ready" ? state : null;
}

/** The item once it is read; the spinner, the muted line or the error with Retry before. `children` gets the item as an accessor. */
export function ItemGate(props: { hostId: string; model: ItemModel; children: (ready: () => ReadyItem) => JSX.Element }): JSX.Element {
  const core = useCore();
  const state = () => props.model.state();
  const hostName = () => core.host(props.hostId)?.name() ?? "this host";
  return (
    <If
      when={readyOf(state())}
      else={
        <View class="flex-1 items-center justify-center gap-[12px] p-[24px]" testID="board-item-state">
          <If when={state().kind === "loading"}>
            <Spinner />
          </If>
          <If when={stateLine(state(), hostName())}>
            {(line) => (
              <WorkText size={boardLine("secondary")} color="foreground-muted" class="text-center" testID="board-item-note">
                {line()}
              </WorkText>
            )}
          </If>
          <If when={state().kind === "error" ? (state() as { message: string }).message : null}>
            {(message) => (
              <View class="w-full max-w-[420px] gap-[8px]">
                <Alert variant="error" description={message()} testID="board-item-error">
                  <Button variant="outline" onPress={() => void props.model.refresh()} testID="board-item-retry">
                    Retry
                  </Button>
                </Alert>
              </View>
            )}
          </If>
        </View>
      }
    >
      {(ready) => props.children(ready)}
    </If>
  );
}

/** The footer note while the last read failed and the page shows the previous value. */
export function StaleNote(props: { stale: boolean }): JSX.Element {
  return (
    <If when={props.stale}>
      <WorkText size={boardLine("secondary")} color="foreground-muted" testID="board-item-stale">
        Out of date, trying again
      </WorkText>
    </If>
  );
}
