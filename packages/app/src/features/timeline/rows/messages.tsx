// In the timeline the stream's gaps space the rows, so none of these rows has outer margins.
import { computed, Image, type JSX, signal, Text, View, type Edges, type ViewRef } from "nsh";
import { isCompact, isNative, UserMessageAuthorSlot } from "../../../app";
import { Button } from "../../../ui/controls/button";
import { cx } from "../../../ui/controls/shared";
import { Spinner, SyncedLoader } from "../../../ui/controls/spinner";
import { Icon, type IconName } from "../../../ui/icons/Icon";
import { fontSizes, lineHeightOf } from "../../../ui/appearance";
import { textClass, UiText } from "../../../ui/text";
import { POINTER_TARGET, TOUCH_TARGET } from "../../../ui/mobile/sizing";
import { formatDuration, formatMessageTimestamp, isStoredMedia, nowMinute, type UserMessageAttachment } from "../../../core/index";
import { capAssistantMessageForRender, getUtf8ByteLength } from "../logic/render-limit";
import type { TaskActivity, TodoEntry, UserMessageImageSource } from "../logic/stream-types";
import { copyStateLabel, createCopyFeedback } from "../markdown/copy";
import { Markdown } from "../markdown/markdown";
import { FIND_MARK_CLASS } from "../markdown/code-block";
import { writeMarkdownToRichClipboard } from "../markdown/html";
import { markPlainText } from "../find/matches";
import { createRevealedText } from "../text-reveal";
import { Pressable } from "../../../ui/controls/pressable";
import { rowIconHitSlop, type RowIconPlacement, rowIconRunHitSlop } from "../../../ui/controls/hit-slop";
import { useOptionalTimeline } from "../view-state";
import { AssistantForkMenu, type AssistantForkMode } from "./assistant-fork-menu";
import { ExpandableBadge } from "./expandable-badge";
import { RewindMenu } from "./rewind-menu";
import { createTileImage, imageOriginal, TileImage } from "./tool-images";

/** `useMessageTimestamp`: the 24-hour chat time, moved on once a minute. Empty without a time. */
export function messageTimestamp(timestampMs: number | null | undefined): string {
  if (timestampMs == null || !Number.isFinite(timestampMs)) return "";
  return formatMessageTimestamp(timestampMs, nowMinute());
}

/** The footer's "Worked for 14s"; `null` when the duration is not a usable time. */
export function getTurnDurationLabel(durationMs: number): string | null {
  if (!Number.isFinite(durationMs) || durationMs < 0) return null;
  if (durationMs < 1000) return "Worked for <1s";
  return `Worked for ${formatDuration(durationMs)}`;
}

// ---------------------------------------------------------------------------------------------
// TurnCopyButton

export interface TurnCopyButtonProps {
  getContent: () => string;
  /** Replaces the default box (`self-start p-2 pt-0 mt-2`). */
  class?: string;
  accessibilityLabel?: string;
  testID?: string;
  /** Overrides the row-icon press-area rule (the footer's 2 pt run and the message's 8 pt run pass their placement). */
  hitSlop?: ReturnType<typeof rowIconHitSlop>;
}

/**
 * Copies a turn or a message: copy → spinner → check for 1500 ms, or a red cross until the next
 * press. The glyph (14) is muted and brightens while hovered.
 * The source writes rich Markdown (HTML and plain text); this writes the plain text (README gap).
 */
export function TurnCopyButton(props: TurnCopyButtonProps) {
  const copy = createCopyFeedback();
  const label = () => copyStateLabel(copy.state(), props.accessibilityLabel ?? "Copy turn");
  const press = () =>
    void copy
      .run(async () => {
        const content = props.getContent();
        if (!content) return false;
        // `writeMarkdownToRichClipboard`: the Markdown as plain text and its HTML.
        await writeMarkdownToRichClipboard(content);
        return true;
      })
      .catch(() => undefined);
  return (
    <Pressable
      class={cx("group", props.class ?? "mt-2 self-start p-2 pt-0")}
      disabled={copy.state() === "copying"}
      accessibilityLabel={label()}
      testID={props.testID ?? "turn-copy-button"}
      hitSlop={props.hitSlop ?? rowIconHitSlop(22)}
      onPress={press}
    >
      {copy.state() === "copying" ? (
        <Spinner size={14} color="foreground-muted" />
      ) : copy.state() === "failed" ? (
        <Icon name="circle-x" size={14} color="status-danger" />
      ) : (
        <Icon name={copy.state() === "copied" ? "check" : "copy"} size={14} color="foreground-muted" hoverColor="foreground" />
      )}
    </Pressable>
  );
}

// ---------------------------------------------------------------------------------------------
// Notification

/** Each level: the theme's status tone at 8 % inside a hairline of it at 20 %. */
const NOTIFICATION: Record<"info" | "warning" | "error", { tone: string; icon: IconName; color: "status-running" | "status-warning" | "status-danger-text" }> = {
  info: { tone: "border-status-running/20 bg-status-running/8", icon: "info", color: "status-running" },
  warning: { tone: "border-status-warning/20 bg-status-warning/8", icon: "triangle-alert", color: "status-warning" },
  error: { tone: "border-status-danger/20 bg-status-danger/8", icon: "circle-x", color: "status-danger-text" },
};

export function Notification(props: { level: "info" | "warning" | "error"; message: string }) {
  const config = () => NOTIFICATION[props.level];
  return (
    <View class={cx("overflow-hidden rounded-(--radius-legacy-10) border", config().tone)} testID="notification">
      <View class="px-[11px] py-2">
        <View class="flex-row items-start gap-2">
          <View class="mt-0.5 shrink-0">
            <Icon name={config().icon} size={14} color={config().color} />
          </View>
          <View class="flex-1">
            <UiText size="note" color={props.level === "error" ? "status-danger-text" : "foreground"} style={{ lineHeight: lineHeightOf(fontSizes().note, "ui") }} selectable>
              {props.message}
            </UiText>
          </View>
        </View>
      </View>
    </View>
  );
}

// ---------------------------------------------------------------------------------------------
// User message

/** A long message shows this much until "Show more". */
const PREVIEW_HEIGHT = 240;
/** The gap above the Show more control once the message is open. */
const PREVIEW_TOGGLE_GAP = 8;

/**
 * The "Show more"/"Show less" control's press slop: it grows downward by the height the label drew at (`labelHeight`, measured:
 * the Button's own line height is the font's, not the role's `lineHeightOf`) to the 28 pt Mac / 44 pt touch floor, never upward
 * over the clipped text above. The gap before the next message is 38 pt, which holds it. `undefined` before the first layout
 * and when the label already reaches the floor.
 */
export function showMoreHitSlop(labelHeight: number, touch: boolean): Partial<Edges> | undefined {
  if (labelHeight <= 0) return undefined;
  const missing = (touch ? TOUCH_TARGET : POINTER_TARGET) - labelHeight;
  return missing > 0 ? { bottom: missing } : undefined;
}

/** `MessagePreview`: caps a long message at 240 with a fade and a control to read the rest. */
function MessagePreview(props: { itemId: string; children: unknown; /** Find's mark is in it: shown whole. */ lifted?: boolean }) {
  const env = useOptionalTimeline();
  const looseExpanded = signal(false);
  const expanded = () => !!props.lifted || (env ? env.view.isUserMessageExpanded(props.itemId) : looseExpanded());
  // The control sits under the text it opens: its bottom edge holds (triggerEdge "bottom").
  let toggleNode: ViewRef | undefined;
  const overflowing = signal(false);
  let contentHeight = 0;
  const toggle = () => {
    const apply = () => (env ? env.view.toggleUserMessage(props.itemId) : looseExpanded.set(!looseExpanded()));
    // Opening reveals the content already laid out past the clip and adds the control's gap: the
    // control moves down by that much in the same commit, so the hold can scroll it back at once.
    const shift = overflowing() ? (expanded() ? -1 : 1) * (Math.max(0, contentHeight - PREVIEW_HEIGHT) + PREVIEW_TOGGLE_GAP) : 0;
    if (env && toggleNode) env.view.requestDisclosureHold({ trigger: toggleNode, edge: "bottom", apply, shift });
    else apply();
  };
  const labelHeight = signal(0);
  return (
    <>
      <View style={expanded() ? undefined : { maxHeight: PREVIEW_HEIGHT, overflow: "hidden" }}>
        <View
          class="shrink-0"
          onLayout={(event) => {
            const height = event.bounds.size.height;
            // A hidden panel lays out at zero height, which says nothing about the message.
            if (height > 0) {
              contentHeight = height;
              overflowing.set(height > PREVIEW_HEIGHT);
            }
          }}
        >
          {props.children as never}
        </View>
        {overflowing() && !expanded() ? (
          <View class="pointer-events-none absolute bottom-0 left-0 right-0 h-12 bg-linear-to-b from-transparent to-surface2" />
        ) : null}
      </View>
      {overflowing() && !props.lifted ? (
        <View
          ref={(node) => {
            toggleNode = node;
          }}
          // The label's own box: the margin of an open message stays outside it, so its height is the label's.
          style={{ alignSelf: "flex-start", marginTop: expanded() ? PREVIEW_TOGGLE_GAP : 0 }}
          onLayout={(event) => labelHeight.set(event.bounds.size.height)}
        >
          <Button
            variant="ghost"
            size="sm"
            class="min-h-0 self-start border-0 px-0"
            hitSlop={showMoreHitSlop(labelHeight(), isNative)}
            testID="user-message-preview-toggle"
            onPress={toggle}
          >
            {expanded() ? "Show less" : "Show more"}
          </Button>
        </View>
      ) : null}
    </>
  );
}

/** `AttachmentFrame`: an image's preview: radius 10, 1 pt `borderAccentOverPage` like a file chip, clipped, dimmed while pressed. */
const ATTACHMENT_FRAME = "overflow-hidden rounded-(--radius-legacy-10) border border-border-accent-over-page active:opacity-80";

function attachmentPill(attachment: UserMessageAttachment): { icon: IconName; title: string; subtitle: string } {
  switch (attachment.type) {
    case "text":
      return { icon: "file-text", title: attachment.title ?? "Text attachment", subtitle: "Text" };
    case "uploaded_file": {
      const dot = attachment.fileName.lastIndexOf(".");
      const extension = dot > 0 ? attachment.fileName.slice(dot + 1) : "";
      // The mockup's plain file outline; a pasted text keeps the page with lines.
      return { icon: "file", title: attachment.fileName, subtitle: extension ? extension.toUpperCase() : "File" };
    }
  }
}

/** A file chip above the bubble: a glyph tile, the name and its type on one line, in a hairline. */
function AttachmentLabel(props: { attachment: UserMessageAttachment }) {
  const content = () => attachmentPill(props.attachment);
  return (
    <View class="min-h-[34px] max-w-full flex-row items-center gap-2 rounded-(--radius-legacy-10) border border-border-accent-over-page bg-surface1 py-[4px] pl-[5px] pr-3">
      <View class="size-6 items-center justify-center rounded-(--radius-small) bg-surface3">
        <Icon name={content().icon} size={14} color="foreground-secondary" />
      </View>
      <UiText size="note" class="min-w-0 shrink" numberOfLines={1}>
        {content().title}
      </UiText>
      <UiText size="xs" color="foreground-secondary" numberOfLines={1}>
        {content().subtitle}
      </UiText>
    </View>
  );
}

/** A prompt's image, 48 × 48 (`NativeUserMessageImage`): a press opens it in the lightbox. */
function PromptImage(props: { image: UserMessageImageSource }) {
  const env = useOptionalTimeline();
  const image = () => ({ uri: props.image.uri, mime: props.image.mime ?? "image/png", name: props.image.name });
  // A stored one (`media:<hash>`) is read from the host and draws as a tool image's tile does.
  const tile = env ? createTileImage(() => env.host, image) : null;
  const stored = () => isStoredMedia(props.image.uri);
  return (
    <Pressable
      class={ATTACHMENT_FRAME}
      accessibilityLabel={`Open ${props.image.name}`}
      disabled={!env || (stored() && !env.host.connected() && tile?.source()?.type !== "uri")}
      testID="user-message-image"
      onPress={() => {
        tile?.retry();
        if (env) env.view.openLightbox([imageOriginal(env.host, image())], 0, false);
      }}
    >
      {stored() && tile ? (
        <View class="items-center justify-center overflow-hidden" style={{ width: 48, height: 48 }}>
          <TileImage tile={tile} />
        </View>
      ) : (
        <Image src={props.image.uri} style={{ width: 48, height: 48 }} accessibilityLabel={props.image.name} />
      )}
    </Pressable>
  );
}

export interface UserMessageProps {
  itemId: string;
  message: string;
  timestamp: number;
  automationLabel?: string;
  images?: readonly UserMessageImageSource[];
  attachments?: readonly UserMessageAttachment[];
  /** The prompt's message id (none for an optimistic one): the rewind target. */
  messageId?: string;
  /** The provider message's metadata (Trustme's author annotation). */
  metadata?: Record<string, unknown>;
}

export function UserMessage(props: UserMessageProps) {
  const env = useOptionalTimeline();
  const automation = () => props.automationLabel !== undefined;
  // A computed: the bubble and the trailing row stay while there is text, however often the row's props are handed again. It
  // reads when its input changes, before a cell handed another item drops this row: what it reads then is not a prompt's.
  const hasText = computed(() => (props.message ?? "").trim().length > 0);
  const images = () => props.images ?? [];
  const attachments = () => props.attachments ?? [];
  // Shown while hovered on a wide desktop window; always on compact and on iOS and Android, which have no hover.
  const trailingAlwaysShown = () => isNative || isCompact();
  // Find in chat's current match, when it is in this message (chat-find paints it).
  const findMark = () => {
    const mark = env?.view.findMark();
    return mark && mark.itemId === props.itemId ? markPlainText(props.message, mark.query, mark.occurrence) : null;
  };
  let promptText: ViewRef | undefined;
  // `onRevert`: a delivered prompt with text, while the session offers rewinds.
  const rewind = () => {
    const handler = env?.rewind?.();
    return handler && props.messageId && hasText() ? handler : undefined;
  };
  return (
    <View class="flex-row justify-end select-text" testID={automation() ? "scheduled-automation" : "user-message"}>
      <View class={cx("group", automation() ? "w-full max-w-full items-stretch" : "max-w-[78%] items-end")}>
        {automation() ? <Notification level="info" message={props.automationLabel!} /> : null}
        {!automation() && props.metadata && UserMessageAuthorSlot.current() ? (
          <UserMessageAuthorSlot.Outlet metadata={props.metadata} />
        ) : null}
        {images().length > 0 || attachments().length > 0 ? (
          // The images' previews, then the file chips, right-aligned above the bubble.
          <View class={cx("flex-row flex-wrap items-center justify-end gap-[6px]", hasText() && "mb-[6px]")}>
            {images().map((image) => (
              <PromptImage image={image} />
            ))}
            {attachments().map((attachment) => (
              <AttachmentLabel attachment={attachment} />
            ))}
          </View>
        ) : null}
        {hasText() ? (
          <View class={automation() ? "min-w-0 shrink rounded-(--radius-small) bg-surface2 p-3" : "min-w-0 max-w-full shrink rounded-(--radius-container) rounded-br-(--radius-legacy-5) bg-surface2 px-[14px] py-2"}>
            <MessagePreview itemId={props.itemId} lifted={findMark() !== null}>
              {/* `UiText size="content" selectable` (the bubble's line, 1.55, on every platform), with the text's layout: while Find's mark is in it, the stream view scrolls the mark's lines into view (`revealTextRange`). */}
              <Text
                ref={(node) => (promptText = node)}
                class={textClass({ size: "content", leading: "bubble" })}
                style={{ userSelect: "text" }}
                testID="user-message-text"
                onTextLayout={(event) => {
                  const mark = findMark();
                  if (!mark || !promptText || !env) return;
                  env.view.reportFindMarkLayout({
                    text: promptText,
                    lines: event.lines,
                    start: mark.before.length,
                    end: mark.before.length + mark.mark.length,
                    content: `${mark.before}${mark.mark}${mark.after}`,
                  });
                }}
              >
                {findMark() ? (
                  <>
                    {findMark()!.before}
                    <Text class={FIND_MARK_CLASS} testID="chat-find-mark">
                      {findMark()!.mark}
                    </Text>
                    {findMark()!.after}
                  </>
                ) : (
                  props.message
                )}
              </Text>
            </MessagePreview>
          </View>
        ) : null}
        {hasText() ? (
          <View
            class={cx(
              // Its room is reserved, shown or not (no shift on hover): the air under the bubble (logic/spacing.ts).
              "mt-1.5 h-6 flex-row items-center gap-2 self-end",
              trailingAlwaysShown() ? undefined : "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100",
            )}
            testID="user-message-trailing-row"
          >
            <UiText size="meta" color="foreground-muted" testID="user-message-timestamp">
              {messageTimestamp(props.timestamp)}
            </UiText>
            <If when={rewind()}>
              {(handler) => (
                <RewindMenu
                  onSelect={(files) => handler()(props.messageId!, files)}
                  isPending={env?.actionPending?.() ?? false}
                  hitSlop={rowIconRunHitSlop(24, 8, "first")}
                />
              )}
            </If>
            <TurnCopyButton
              getContent={() => props.message}
              class="-mr-1 mt-0 self-center p-1"
              accessibilityLabel="Copy message"
              testID="user-message-copy"
              hitSlop={rowIconRunHitSlop(22, 8, rewind() ? "last" : "only")}
            />
          </View>
        ) : null}
      </View>
    </View>
  );
}

// ---------------------------------------------------------------------------------------------
// Assistant message

export function AssistantMessage(props: { itemId: string; message: string; phase: "streaming" | "complete" }) {
  const env = useOptionalTimeline();
  // Find in chat's current match, when it is in this message: the whole text renders to show it.
  const find = () => {
    const mark = env?.view.findMark();
    return mark && mark.itemId === props.itemId ? { query: mark.query, occurrence: mark.occurrence } : null;
  };
  const full = () => find() !== null;
  const rendered = () => (full() ? { text: props.message, capped: false } : capAssistantMessageForRender(props.message));
  const revealed = createRevealedText({ key: () => props.itemId, text: () => rendered().text, phase: () => props.phase });
  const text = () => (full() ? rendered().text : revealed());
  const cappedBytes = () => (rendered().capped && props.phase === "complete" ? getUtf8ByteLength(props.message) : null);
  return (
    <View testID="assistant-message" class="select-text">
      <Markdown
        text={text()}
        find={find()}
        streaming={props.phase !== "complete" || text().length < rendered().text.length}
        folderRoot={env?.cwd()?.trim() || undefined}
        imageOccurrenceKey={`${env?.host.id ?? "unknown"}:${props.itemId}`}
      />
      {cappedBytes() !== null ? (
        <UiText size="base" color="foreground-muted" class="mt-3 italic" testID="assistant-message-capped-notice">
          {`This message was capped (${cappedBytes()} bytes).`}
        </UiText>
      ) : null}
    </View>
  );
}

// ---------------------------------------------------------------------------------------------
// Tasks

export const taskCompleted = (task: TodoEntry) => task.completed || task.status === "completed";

/** What a task row shows: its state and its line. The composer pill and the Work card draw it. */
export function taskLine(task: TodoEntry): { completed: boolean; running: boolean; text: string } {
  const completed = taskCompleted(task);
  const running = !completed && task.status === "in_progress";
  return { completed, running, text: task.text };
}

export function TaskListRow(props: { task: TodoEntry }) {
  const completed = () => taskLine(props.task).completed;
  const running = () => taskLine(props.task).running;
  const text = () => taskLine(props.task).text;
  return (
    <View class="flex-row items-start gap-2" accessibilityLabel={text()} testID="task-list-row">
      <View class="w-[14px] shrink-0">
        {completed() ? (
          <Icon name="circle-check" size={14} color="status-success" />
        ) : running() ? (
          <Icon name="circle-dot" size={14} color="status-running" />
        ) : (
          <Icon name="circle" size={14} color="foreground-muted" />
        )}
      </View>
      <Text
        class={cx(
          // The mockup's `.tg`: 13 on the Mac, 12.5 on a phone; one weight step heavier in the session stream (`textClass`).
          textClass({
            size: isCompact() ? "note" : "compact",
            color: completed() || running() ? "foreground" : "foreground-secondary",
          }),
          "min-w-0 shrink grow basis-auto",
        )}
      >
        {text()}
      </Text>
    </View>
  );
}

const ACTIVITY_LABELS = { completed: "Completed", added: "Added", started: "Started" } as const;

function taskActivityIcon(activity: TaskActivity): IconName {
  switch (activity.type) {
    case "added":
      return "plus";
    case "started":
      return "circle-dot";
    case "completed":
      return "check";
    default:
      return "square-check-big";
  }
}

const looseTodoExpansion = signal<ReadonlySet<string>>(new Set());

export function TodoListCard(props: { itemId: string; items: TodoEntry[]; activity: TaskActivity }) {
  const env = useOptionalTimeline();
  const expanded = () => (env ? env.view.isCallExpanded(props.itemId) : looseTodoExpansion().has(props.itemId));
  const toggle = () => {
    if (env) env.view.setCallExpanded({ callId: props.itemId, expanded: !expanded(), standalone: false });
    else {
      const next = new Set(looseTodoExpansion());
      if (next.has(props.itemId)) next.delete(props.itemId);
      else next.add(props.itemId);
      looseTodoExpansion.set(next);
    }
  };
  const display = () =>
    props.activity.type === "created"
      ? { label: `Created ${props.activity.count} tasks`, secondaryLabel: undefined }
      : { label: ACTIVITY_LABELS[props.activity.type], secondaryLabel: props.activity.task };
  return (
    <ExpandableBadge
      testID="todo-list-card"
      label={display().label}
      secondaryLabel={display().secondaryLabel}
      icon={taskActivityIcon(props.activity)}
      iconColor={props.activity.type === "completed" ? "status-success" : props.activity.type === "started" ? "status-running" : undefined}
      isExpanded={expanded()}
      onToggle={toggle}
      renderDetails={() => (
        <View class="p-2">
          <View class="gap-1">
            {props.items.length === 0 ? (
              <UiText size="base" color="foreground-muted">
                No tasks yet.
              </UiText>
            ) : (
              props.items.map((item) => <TaskListRow task={item} />)
            )}
          </View>
        </View>
      )}
    />
  );
}

// ---------------------------------------------------------------------------------------------
// Compaction

export function getCompactionMarkerLabel(input: { status: "loading" | "completed"; trigger?: "auto" | "manual"; preTokens?: number }): string {
  if (input.status === "loading") return "Compacting...";
  if (input.trigger === "auto") return "Context automatically compacted";
  if (input.trigger === "manual") return "Context manually compacted";
  if (input.preTokens) return `Context compacted (${Math.round(input.preTokens / 1000)}K tokens)`;
  return "Context compacted";
}

export function CompactionMarker(props: { status: "loading" | "completed"; trigger?: "auto" | "manual"; preTokens?: number }) {
  return (
    <View class="flex-row items-center gap-[10px] py-[10px]" testID="compaction-marker">
      <View class="h-px flex-1 bg-border" />
      <View class="flex-row items-center gap-2.5">
        {props.status === "loading" ? <Spinner size="small" color="foreground-muted" /> : <Icon name="scissors" size={13} color="foreground-muted" />}
        <UiText size="meta" color="foreground-muted">
          {getCompactionMarkerLabel(props)}
        </UiText>
      </View>
      <View class="h-px flex-1 bg-border" />
    </View>
  );
}

// ---------------------------------------------------------------------------------------------
// Turn footer

/** `TURN_FOOTER_BOTTOM_SPACING` (spacing 8). */
export const TURN_FOOTER_BOTTOM_SPACING = 32;
/** Every footer variant is this tall, so ending a turn swaps controls without moving rows. */
const TURN_FOOTER_CONTENT_HEIGHT = 24;
const TURN_FOOTER_SLOT = "max-w-full flex-row items-center self-start";
const TURN_FOOTER_SLOT_STYLE = { height: TURN_FOOTER_CONTENT_HEIGHT + TURN_FOOTER_BOTTOM_SPACING, paddingBottom: TURN_FOOTER_BOTTOM_SPACING };

/** The running turn's footer: the synced loader (14, foreground). */
export function RunningTurnFooter() {
  return (
    <View class={TURN_FOOTER_SLOT} style={TURN_FOOTER_SLOT_STYLE} testID="turn-working-indicator">
      <View class="h-6 flex-row items-center justify-start gap-3">
        <View style={{ marginLeft: -2 }}>
          <SyncedLoader size={14} color="foreground" />
        </View>
      </View>
    </View>
  );
}

export interface AssistantTurnFooterProps {
  /** Copies the turn's response; absent when the turn ends on something other than text. */
  getContent?: () => string;
  completedAt?: Date;
  durationMs?: number;
  /**
   * The turn stats button (`TurnStatsButton`), when stats are known; takes the press slop for its place in the run, as a getter: the
   * fork menu beside it comes and goes (while a prompt goes out), and the button stays built through it.
   */
  stats?: (hitSlop: () => Partial<Edges>) => JSX.Element;
  /** Forks through the turn's reply (`AssistantForkMenu`); absent hides the menu. */
  onFork?: (mode: AssistantForkMode) => Promise<void> | void;
  isForkPending?: boolean;
}

/** A completed turn's footer: copy, fork, stats, the time and how long the turn worked. */
export function AssistantTurnFooter(props: AssistantTurnFooterProps) {
  const time = () => messageTimestamp(props.completedAt?.getTime());
  const duration = () => (props.durationMs === undefined ? null : getTurnDurationLabel(props.durationMs));
  const hasButtons = () => !!(props.getContent || props.onFork || props.stats);
  const buttonCount = () => (props.getContent ? 1 : 0) + (props.onFork ? 1 : 0) + (props.stats ? 1 : 0);
  const placement = (index: number): RowIconPlacement => {
    const count = buttonCount();
    return count <= 1 ? "only" : index === 0 ? "first" : index === count - 1 ? "last" : "middle";
  };
  const forkIndex = () => (props.getContent ? 1 : 0);
  const statsIndex = () => (props.getContent ? 1 : 0) + (props.onFork ? 1 : 0);
  return (
    <View class={TURN_FOOTER_SLOT} style={TURN_FOOTER_SLOT_STYLE} testID="turn-footer">
      <View class="min-w-0 shrink flex-row items-center gap-[2px]">
        {props.getContent ? (
          <TurnCopyButton getContent={props.getContent} class="mt-0 self-center p-[5px]" hitSlop={rowIconRunHitSlop(24, 2, placement(0))} />
        ) : null}
        {props.onFork ? (
          <AssistantForkMenu onFork={props.onFork} isForkPending={props.isForkPending} hitSlop={rowIconRunHitSlop(24, 2, placement(forkIndex()))} />
        ) : null}
        {props.stats ? props.stats(() => rowIconRunHitSlop(24, 2, placement(statsIndex()))) : null}
        {time() ? (
          <UiText size="meta" color="foreground-muted" class={cx("shrink-0", hasButtons() && "ml-1.5")} testID="turn-footer-time">
            {time()}
          </UiText>
        ) : null}
        {duration() ? (
          <UiText size="meta" color="foreground-muted" class={cx("min-w-0 shrink", (hasButtons() || time()) && "ml-1.5")} numberOfLines={1} testID="turn-footer-duration">
            {duration()!}
          </UiText>
        ) : null}
      </View>
    </View>
  );
}

