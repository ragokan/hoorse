// The composer's queue: the queued prompts above the input, and Queue first beside it.
import { View } from "nsh";
import { isDesktop, isNative } from "../../../app";
import { Button, cx, Icon, sizedValue, TooltipContent, TOUCH_TARGET, UiText } from "../../../ui";
import { QUEUE_EDIT_DISABLED_REASON, type QueuedMessage } from "../logic/queue";
import type { QueueCleanupSnapshot } from "../queue-first";

/**
 * SessionQueueControls: while prompts are queued, Queue first; while a reorder's cleanup is
 * unfinished, its note (and Retry once it failed). Only an actual queue reserves the row: a
 * run-state flip must not move Submit.
 */
export function QueueControls(props: {
  cleanup: () => QueueCleanupSnapshot;
  queued: () => number;
  writable: () => boolean;
  canSend: () => boolean;
  commandPending: () => boolean;
  onRetry: () => void;
  onQueueFirst: () => void;
}) {
  return (
    <If when={props.queued() > 0 || props.cleanup().pending}>
      <View class="gap-2" testID="composer-queue-controls">
        <If when={props.cleanup().pending}>
          <View accessibilityLabel="Queue reorder cleanup" testID="composer-queue-cleanup">
            <UiText size="sm" color="foreground-muted">
              Finishing queue reorder…
            </UiText>
            <If when={props.cleanup().error !== undefined}>
              <Button variant="outline" loading={props.cleanup().running} onPress={props.onRetry} testID="composer-queue-cleanup-retry">
                Retry queue reorder
              </Button>
            </If>
          </View>
        </If>
        <If when={props.queued() > 0}>
          <Button
            variant="outline"
            class="self-end"
            disabled={!props.writable() || !props.canSend() || props.cleanup().pending || props.commandPending()}
            onPress={props.onQueueFirst}
            accessibilityHint={isDesktop ? "Puts this follow-up ahead of queued prompts (Alt/Option+Enter)" : "Puts this follow-up ahead of queued prompts"}
            testID="composer-queue-first"
          >
            Queue first
          </Button>
        </If>
      </View>
    </If>
  );
}

/**
 * The queued prompts and agents' messages, each with Edit (unsupported) and Send now; one that was never sent
 * also has Remove.
 */
export function QueueTrack(props: {
  items: readonly QueuedMessage[];
  disabledReason: string | undefined;
  onSendNow: (item: QueuedMessage) => void;
  onRemove: (item: QueuedMessage) => void;
}) {
  return (
    <If when={props.items.length}>
      <View class="gap-2" testID="composer-queue-track">
        <Each of={props.items as QueuedMessage[]} key={(item) => item.id}>
          {(item) => (
            <View
              class="flex-row items-center justify-between gap-2 rounded-(--radius-legacy-8) border border-border-over-page bg-surface1 px-3 py-2"
              testID={`composer-queued-message-${item().id}`}
            >
              <View class="flex-1">
                <UiText size="base" numberOfLines={2}>
                  {item().text}
                </UiText>
                <If when={item().from}>
                  <UiText size="sm" color="foreground-muted" numberOfLines={1}>
                    {`From ${item().from}`}
                  </UiText>
                </If>
                <If when={item().unsent}>
                  <UiText size="sm" color="foreground-muted">
                    Not sent yet
                  </UiText>
                </If>
              </View>
              <View class="flex-row items-center gap-2">
                <QueueButton icon="pencil" label="Edit queued message" disabledReason={QUEUE_EDIT_DISABLED_REASON} />
                <If when={item().unsent}>
                  <QueueButton
                    icon="trash"
                    label="Remove message"
                    disabledReason={props.disabledReason}
                    onPress={() => props.onRemove(item())}
                    testID={`composer-queued-remove-${item().id}`}
                  />
                </If>
                <QueueButton
                  icon="arrow-up"
                  accent
                  label="Send queued message now"
                  disabledReason={props.disabledReason}
                  onPress={() => props.onSendNow(item())}
                  testID={`composer-queued-send-${item().id}`}
                />
              </View>
            </View>
          )}
        </Each>
      </View>
    </If>
  );
}

function QueueButton(props: {
  icon: "pencil" | "arrow-up" | "trash";
  label: string;
  accent?: boolean;
  disabledReason?: string;
  onPress?: () => void;
  testID?: string;
}) {
  const disabled = () => !!props.disabledReason || !props.onPress;
  const edge = () => sizedValue({ touch: TOUCH_TARGET, pointer: 32 });
  return (
    <View
      role="button"
      class={cx("items-center justify-center rounded-(--radius-control)", props.accent ? "bg-accent" : "bg-surface2", disabled() && "opacity-50")}
      style={{ width: edge(), height: edge() }}
      disabled={disabled()}
      accessibilityState={{ disabled: disabled() }}
      accessibilityLabel={props.label}
      accessibilityHint={props.disabledReason}
      testID={props.testID}
      tooltip={!isNative && props.disabledReason ? <TooltipContent label={props.disabledReason} delay={250} /> : undefined}
      onPress={props.onPress}
    >
      <Icon name={props.icon} size={14} color={props.accent ? "accent-foreground" : "foreground"} />
    </View>
  );
}
