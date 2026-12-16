// In the compact layout a press on a tool call or a reasoning row opens its details in this sheet instead of
// under the row. This file also has the sheet that shows a group's calls.
// The sheet follows the call by its id as it runs (`resolveToolCall`); a call that leaves the chat (a rewind,
// a compaction's rewrite) leaves the sheet on the last state it had.
import { computed, type JSX, View } from "nsh";
import { BottomSheet, SHEET_BACKDROP_OPACITY, SheetHandleBar, type SnapPoint } from "../../../ui";
import { Pressable } from "../../../ui/controls/pressable";
import { Icon } from "../../../ui/icons/Icon";
import { UiText } from "../../../ui/text";
import { type ToolCallSheetState, useTimeline } from "../view-state";
import { createToolCallModel, TOOL_CALL_ICONS, type ToolCallProps } from "./tool-call";
import { ToolCallDetailsContent } from "./tool-call-details";

const SNAP_POINTS: SnapPoint[] = ["60%", "95%"];

/**
 * The sheet: `surface2` with 12 pt top corners and gorhom's handle, resting at 60 % or 95 % of the window, a
 * 0.52 black backdrop (the app's scrim), a drag down closes it. `BottomSheet` draws `surface0`, so the sheet draws its own panel
 * (`surface={false}`) and the handle on it.
 */
export function ToolCallSheet(props: {
  state: ToolCallSheetState | null;
  /** The call with this id as the chat holds it now, or null once it has left the chat. */
  resolve: (itemId: string) => ToolCallProps | null;
  onClose: () => void;
  /** The sheet has gone. */
  onDismiss: () => void;
}) {
  let last: ToolCallProps | null = null;
  const call = computed(() => {
    const state = props.state;
    if (!state) {
      last = null;
      return null;
    }
    const live = props.resolve(state.itemId);
    if (live) last = live;
    return live ?? last;
  });
  // Opening a file from the sheet closes it first; the file opens once it has gone.
  let afterDismiss: (() => void) | undefined;
  return (
    <BottomSheet
      open={!!props.state?.open}
      onClose={props.onClose}
      onDismiss={() => {
        props.onDismiss();
        const action = afterDismiss;
        afterDismiss = undefined;
        action?.();
      }}
      snapPoints={SNAP_POINTS}
      index={props.state?.snap ?? 0}
      backdropOpacity={SHEET_BACKDROP_OPACITY}
      surface={false}
      handle={false}
      padBottom={false}
    >
      <If when={call()}>
        {(current) => (
          <ToolCallSheetContent
            call={current}
            onClose={props.onClose}
            onOpenFile={(open) => {
              afterDismiss = open;
              props.onClose();
            }}
          />
        )}
      </If>
    </BottomSheet>
  );
}

/** The header (icon, title, Close) over the call's details, which fill the rest of the sheet. */
function ToolCallSheetContent(props: { call: () => ToolCallProps; onClose: () => void; onOpenFile: (open: () => void) => void }) {
  const env = useTimeline();
  // The call as the chat holds it now: each read goes to the latest part.
  const live = new Proxy({} as ToolCallProps, { get: (_, key) => props.call()[key as keyof ToolCallProps] });
  const model = createToolCallModel(live, env);
  const presentation = model.presentation;
  const openFilePath = () => {
    const open = model.openFilePath();
    return open ? (path: string) => props.onOpenFile(() => open(path)) : undefined;
  };
  return (
    <View class="min-h-0 flex-1 rounded-t-(--radius-container) bg-surface2" testID="tool-call-sheet">
      <SheetHandleBar />
      <View class="flex-row items-center justify-between border-b border-border px-4 py-3">
        <View class="flex-1 flex-row items-center gap-2">
          <Icon name={TOOL_CALL_ICONS[presentation().icon]} size={20} color="foreground" />
          <UiText size="base" weight="semibold" class="flex-1" numberOfLines={1} testID="tool-call-sheet-title">
            {presentation().displayName}
          </UiText>
        </View>
        <Pressable class="p-2" accessibilityLabel="Close" testID="tool-call-sheet-close" onPress={props.onClose}>
          <Icon name="x" size={20} color="foreground-muted" />
        </Pressable>
      </View>
      <View class="min-h-0 flex-1 bg-surface2">
        <ToolCallDetailsContent
          toolName={presentation().toolName}
          detail={presentation().detail}
          errorText={presentation().errorText}
          fillAvailableHeight
          wrap
          showLoadingSkeleton={presentation().isLoadingDetails}
          streaming={model.running()}
          liveOutput={model.liveOutput()}
          onOpenFilePath={openFilePath()}
        />
      </View>
    </View>
  );
}

/**
 * `OverviewToolCallGroupSheet`: on compact a group row ("Read 3 files and ran 2 commands") opens its calls here, on
 * the tool details' sheet (`surface2`, 60 % or 95 %, the 0.52 backdrop): a wrench and the group's summary (medium, up to
 * two lines) with Close, then the calls, scrolled to the newest. A call pressed in it opens the tool call sheet over it.
 */
export function ToolCallGroupSheet(props: { open: boolean; summary: string; onClose: () => void; children: () => JSX.Element }) {
  return (
    <BottomSheet
      open={props.open}
      onClose={props.onClose}
      snapPoints={SNAP_POINTS}
      index={0}
      backdropOpacity={SHEET_BACKDROP_OPACITY}
      surface={false}
      handle={false}
      padBottom={false}
    >
      <View class="min-h-0 flex-1 rounded-t-(--radius-container) bg-surface2" testID="tool-call-group-sheet">
        <SheetHandleBar />
        <View class="flex-row items-center justify-between border-b border-border px-4 py-3">
          <View class="flex-1 flex-row items-center gap-2">
            <Icon name="wrench" size={20} color="foreground" />
            <UiText size="base" weight="medium" class="flex-1" numberOfLines={2} testID="tool-call-group-sheet-summary">
              {props.summary}
            </UiText>
          </View>
          <Pressable class="p-2" accessibilityLabel="Close" testID="tool-call-group-sheet-close" onPress={props.onClose}>
            <Icon name="x" size={20} color="foreground-muted" />
          </Pressable>
        </View>
        <GroupSheetCalls>{props.children()}</GroupSheetCalls>
      </View>
    </BottomSheet>
  );
}

/** The calls fill the sheet below its header; the list in them scrolls and follows the newest call. */
function GroupSheetCalls(props: { children: JSX.Element }) {
  return <View class="min-h-0 flex-1 bg-surface2">{props.children}</View>;
}
