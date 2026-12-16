// The Find in chat widget (`ChatFind`: the widget at top 8 / right 12 over the chat, the status line and
// the failure row with Retry) and the bar (`FindBar`: the 340-wide field with Previous / Next / Close, as
// files' FindWidget; a compact window sizes the buttons and their row for touch). Native has no Find.
import { View } from "nsh";
import { isCompact } from "../../../app";
import { Button } from "../../../ui/controls/button";
import { TextField } from "../../../ui/controls/fields";
import { IconButton, iconButtonFrameSize, resolveIconButtonGapHitSlop } from "../../../ui/controls/icon-button";
import { controlSizingForLayout, type ControlSizing } from "../../../ui/mobile/sizing";
import type { IconName } from "../../../ui/icons/Icon";
import { UiText } from "../../../ui/text";
import { CHAT_FIND_FAILURE_TEXT, chatFindStatus, type ChatFindModel } from "./chat-find-model";

/** `FIND_WIDGET_WIDTH` and the field's height. */
const FIND_WIDGET_WIDTH = 340;
const FIND_FIELD_HEIGHT = 28;

/** Previous, Next and Close sit 4 pt apart (`gap-1`): half the gap sideways, 4 pt vertically, none on touch. */
export function findButtonHitSlop(sizing: ControlSizing) {
  return resolveIconButtonGapHitSlop(4, sizing);
}

function FindButton(props: { label: string; icon: IconName; disabled?: boolean; onPress: () => void }) {
  return (
    <IconButton
      size="small"
      compact={isCompact()}
      icon={props.icon}
      accessibilityLabel={props.label}
      tooltip={props.label}
      disabled={props.disabled}
      color="foreground-muted"
      hoverColor="foreground-muted"
      hitSlop={findButtonHitSlop(controlSizingForLayout(isCompact()))}
      testID={`chat-find-${props.icon}`}
      onPress={props.onPress}
    />
  );
}

export function ChatFindWidget(props: { model: ChatFindModel; onClose: () => void }) {
  const state = () => props.model.state();
  const canNavigate = () => state().phase === "ready" && state().count > 0;
  return (
    <View class="absolute right-3 top-2 max-w-full" style={{ zIndex: 10 }} testID="chat-find">
      <View class="max-w-full flex-row gap-1 rounded-(--radius-legacy-8) border border-border bg-surface1 p-1.5 shadow-md" style={{ width: FIND_WIDGET_WIDTH }} accessibilityLabel="Find">
        <View class="min-w-0 flex-1 flex-row items-center gap-1">
          <TextField
            boxTestID="chat-find-box"
            size="xs"
            class="min-w-0 flex-1"
            value={state().query}
            placeholder="Find in pane"
            accessibilityLabel="Find in pane"
            autoFocus
            testID="chat-find-input"
            // Return goes to the next match and keeps the field focused (pane-find).
            submitBehavior="submit"
            trailing={
              <UiText size="sm" color="foreground-muted" class="shrink-0" testID="chat-find-status">
                {chatFindStatus(state())}
              </UiText>
            }
            onChange={props.model.setQuery}
            onSubmit={() => props.model.next()}
          />
          <View style={{ height: Math.max(FIND_FIELD_HEIGHT, iconButtonFrameSize("small", isCompact())) }} class="flex-row items-center gap-1">
            <FindButton label="Previous match" icon="arrow-up" disabled={!canNavigate()} onPress={props.model.previous} />
            <FindButton label="Next match" icon="arrow-down" disabled={!canNavigate()} onPress={props.model.next} />
            <FindButton label="Close Find" icon="x" onPress={props.onClose} />
          </View>
        </View>
      </View>
      <If when={state().failure}>
        {(failure) => (
          <View class="flex-row items-center bg-surface1 p-2" style={{ width: FIND_WIDGET_WIDTH }} testID="chat-find-error">
            <UiText size="sm" class="flex-1">
              {CHAT_FIND_FAILURE_TEXT[failure()]}
            </UiText>
            <Button size="xs" variant="ghost" onPress={props.model.retry}>
              Retry
            </Button>
          </View>
        )}
      </If>
    </View>
  );
}
