import { cleanup, computed, signal, type StyleProp, Text, View, type ViewStyle, windowSize } from "nsh";
import { isCompact } from "../../../app";
import { Button } from "../../../ui/controls/button";
import { Icon } from "../../../ui/icons/Icon";
import { controlSizing } from "../../../ui/mobile/sizing";
import { UiText } from "../../../ui/text";
import { SHADOW_CLASS, SHADOW_ELEVATION } from "../../../ui/tokens";
import {
  errorMessage,
  openCodePermissionToolDetail,
  type AssistantTool,
  type HostStore,
  type MessageInfo,
  type PermissionDecision,
  type PermissionRequest,
} from "../../../core/index";
import { showHiddenCharacters } from "@hoorse/protocol/hidden-characters";
import { formatDiffCount } from "../../composer/tracks/diff-stat";
import { countEditLines } from "../logic/diff";
import { resolveToolCallIconName } from "../logic/tool-call-icon-name";
import { TOOL_CALL_ICONS } from "../rows/tool-call";
import { isFullBleed, ToolCallDetailsContent } from "../rows/tool-call-details";

/**
 * The card (the mockup's `.card`): no padding of its own, 8 above its header and 7 under its answers inside the 1 pt ring
 * (the mockup's 9 and 8 outside it), sections 8 apart. Every section but a bleeding diff is inset 13 at the sides
 * (`.card-h`'s 14 less the ring); the answers' row 9 on the right (`.card-f`'s 10).
 */
const SECTION_INSET = "px-[13px]";
/**
 * How tall the card's details (an edit's diff, a command) may grow before they scroll: 200 pt; on a compact phone 40 % of the
 * window, so an edit's wrapped 13 pt code shows whole. A cap, not a height: a short edit keeps its size.
 */
const DETAILS_MAX_HEIGHT = 200;
const COMPACT_DETAILS_SHARE = 0.4;
const detailsMaxHeight = () => (isCompact() ? Math.round(windowSize().height * COMPACT_DETAILS_SHARE) : DETAILS_MAX_HEIGHT);

interface PermissionAction {
  id: PermissionDecision;
  label: string;
  primary?: boolean;
  behavior: "allow" | "deny";
}

const PERMISSION_TITLE_BY_NAME: Record<string, string> = {
  external_directory: "Access external directory",
  shell: "Run shell command",
  read: "Read files",
  write: "Write files",
  edit: "Edit files",
  patch: "Edit files",
  opencode_api: "Use the OpenCode API",
};

export function toHumanReadablePermissionTitle(permission: string): string {
  const mapped = PERMISSION_TITLE_BY_NAME[permission];
  if (mapped) return mapped;
  const normalized = permission
    .split(/[.\s_-]+/)
    .filter((part) => part.length > 0)
    .map((part) => `${part[0]?.toUpperCase() ?? ""}${part.slice(1)}`)
    .join(" ");
  return normalized.length > 0 ? normalized : "Permission request";
}

const ACTION_TEST_ID: Record<PermissionDecision, string> = {
  once: "permission-request-accept",
  always: "permission-request-action-always",
  reject: "permission-request-deny",
};

/** The tool call the request is for, from the loaded messages when the request names it. */
function requestTool(request: PermissionRequest, messages: readonly MessageInfo[]): AssistantTool | undefined {
  const source = request.source;
  if (source?.type !== "tool") return undefined;
  const message = messages.find((candidate) => candidate.id === source.messageID);
  if (message?.type !== "assistant") return undefined;
  const part = message.content.find((item) => item.type === "tool" && item.id === source.id);
  return part?.type === "tool" ? part : undefined;
}

/**
 * The card's answer as a real `Button`: the primary one filled, the others quiet outlines; a spinner while it sends.
 * 30 pt (`xs`) with a pointer; 32 pt (`sm`) wherever touch is the sizing, with the Button's own 6 pt vertical hit
 * slop for the 44 pt press area and the label at `compact` (14 pt), the glyph `sm`'s 14 pt.
 */
// The pending cards' button sizing: 30 pt (`xs`) with a pointer; 32 pt (`sm`) wherever touch is the sizing, with
// the Button's own 6 pt vertical hit slop for the 44 pt press area and the label a step down the ladder
// (`compact`, 14 pt; the glyph is `sm`'s 14 pt). A wide touch layout (an iPad) takes touch sizing too.
const cardButtonSize = () => (controlSizing() === "pointer" ? "xs" : "sm");
const cardButtonLabelSize = () => (controlSizing() === "pointer" ? undefined : "compact");
function PermissionActionButton(props: { action: PermissionAction; responding: boolean; busy: boolean; class?: string; style?: StyleProp<ViewStyle>; onPress: () => void }) {
  return (
    <Button
      class={props.class}
      variant={props.action.primary ? "default" : "outline"}
      // Every answer at the card's 550, the primary too: its fill marks it (the user: two weights per card).
      labelWeight="medium"
      size={cardButtonSize()}
      labelSize={cardButtonLabelSize()}
      style={props.style}
      leftIcon={props.action.behavior === "allow" ? "check" : "x"}
      loading={props.responding}
      disabled={props.busy}
      accessibilityLabel={props.action.label}
      testID={ACTION_TEST_ID[props.action.id]}
      onPress={props.onPress}
    >
      {props.action.label}
    </Button>
  );
}

export interface PermissionRequestCardProps {
  request: PermissionRequest;
  host: HostStore;
  /** The session's loaded messages (the request's tool call shows from them). */
  messages: () => readonly MessageInfo[];
  writable: boolean;
}

export function PermissionRequestCard(props: PermissionRequestCardProps) {
  const pending = signal<PermissionDecision | undefined>(undefined);
  const issue = signal<string | undefined>(undefined);
  let disposed = false;
  cleanup(() => (disposed = true));
  const reply = async (action: PermissionAction) => {
    if (!props.writable || pending() || disposed) return;
    pending.set(action.id);
    issue.set(undefined);
    try {
      // A request another client answered (404) is dropped by the host store.
      await props.host.replyPermission(props.request, action.id);
    } catch (cause) {
      if (disposed) return;
      pending.set(undefined);
      issue.set(`Could not send your answer. ${errorMessage(cause) || "Please try again."}`);
    }
  };
  const actions = (): PermissionAction[] => {
    const list: PermissionAction[] = [{ id: "reject", label: "Deny", behavior: "deny" }];
    if (props.request.save?.length) list.push({ id: "always", label: "Allow always", behavior: "allow" });
    list.push({ id: "once", label: "Accept", behavior: "allow", primary: true });
    return list;
  };
  // The saved scope draws as one line ("Allow always: psql *", cut with an ellipsis past the card's width); its full
  // sentence stays the accessibility label, so a screen reader hears what the remembered patterns are.
  const savedScope = () => {
    const save = props.request.save;
    if (!save?.length) return undefined;
    return save.includes("*") ? "Allow always: *" : `Allow always: ${save.map(showHiddenCharacters).join(", ")}`;
  };
  const savedScopeLabel = () => {
    const save = props.request.save;
    if (!save?.length) return undefined;
    return save.includes("*")
      ? "Allow always remembers this action for every resource in this OpenCode project, across sessions."
      : `Allow always remembers this action for these patterns in this OpenCode project, across sessions: ${save.map(showHiddenCharacters).join(", ")}`;
  };
  const tool = computed(() => requestTool(props.request, props.messages()));
  const detail = computed(() => openCodePermissionToolDetail(props.request, tool()));
  const description = () => showHiddenCharacters(props.request.message ?? "");
  const question = () => (
    <UiText size="compact" color="foreground-secondary" class={isCompact() ? `${SECTION_INSET} my-1` : "mr-auto"} testID="permission-request-question">
      How would you like to proceed?
    </UiText>
  );
  const answerButton = (action: PermissionAction, options: { class?: string; style?: StyleProp<ViewStyle> } = {}) => (
    <PermissionActionButton
      action={action}
      responding={pending() === action.id}
      busy={!props.writable || pending() !== undefined}
      class={options.class}
      style={options.style}
      onPress={() => void reply(action)}
    />
  );
  const answers = () => actions().map((action) => answerButton(action));
  // Compact: Deny and Accept share one row (1 : 1.4, like the question card's split actions); with a third action
  // (Allow always) the two outlines share the first row and Accept takes the full second row.
  const compactAnswers = () => {
    const list = actions();
    const primary = list.find((action) => action.primary);
    const secondary = list.filter((action) => !action.primary);
    if (secondary.length === 1 && primary) {
      return (
        <View class="mx-[13px] flex-row gap-2" testID="permission-request-actions">
          {answerButton(secondary[0]!, { class: "flex-1" })}
          {answerButton(primary, { class: "flex-1", style: { flexGrow: 1.4, flexBasis: 0 } })}
        </View>
      );
    }
    return (
      <View class="mx-[13px] gap-2" testID="permission-request-actions">
        <If when={secondary.length > 0}>
          <View class="flex-row gap-2">{secondary.map((action) => answerButton(action, { class: "flex-1" }))}</View>
        </If>
        {primary ? answerButton(primary) : null}
      </View>
    );
  };
  return (
    <View
      class={`gap-2 overflow-hidden rounded-(--radius-container) border border-border-accent-over-page bg-surface1 pt-2 pb-[7px] md:rounded-(--radius-container) ${SHADOW_CLASS.lg}`}
      android={{ elevation: SHADOW_ELEVATION.lg }}
      testID="permission-request-card"
    >
      {/* The header: the tool's glyph in an orange tile, the title, the resources on its line while they fit, an edit's counts at the end. */}
      <View class={`flex-row flex-wrap items-center gap-x-2.5 gap-y-1 ${SECTION_INSET}`}>
        <View class="size-6 items-center justify-center rounded-(--radius-legacy-7) bg-status-warning-tint">
          <Icon name={TOOL_CALL_ICONS[resolveToolCallIconName(props.request.action, detail())]} size="sm" color="status-warning" />
        </View>
        {/* Book, as the question card's question: the stream's step draws it at 550, a step over the card's 500 text. */}
        <UiText size="base" weight="book" leading="base">
          {showHiddenCharacters(toHumanReadablePermissionTitle(props.request.action))}
        </UiText>
        {Array.from(new Set(props.request.resources)).map((resource) => (
          <UiText size="code" mono leading="code" color="foreground-secondary" class="ml-0.5 min-w-0 shrink" selectable>
            {showHiddenCharacters(resource)}
          </UiText>
        ))}
        {/* An edit's +N −M (the mockup's `.dn`: mono `meta`, a true minus), the counts its Edit row shows, from the same diff. */}
        <If when={countEditLines(detail())}>
          {(counts) => (
            <UiText size="meta" mono color="status-success" class="ml-auto shrink-0" testID="permission-request-counts">
              {`+${formatDiffCount(counts().additions)} `}
              <Text class="text-status-danger-text">{`−${formatDiffCount(counts().deletions)}`}</Text>
            </UiText>
          )}
        </If>
      </View>
      {description() ? (
        <UiText size="base" color="foreground-muted" class={SECTION_INSET} leading="base">
          {description()}
        </UiText>
      ) : null}
      {/* An edit's diff or a command bleeds to the card's sides between two hairlines (the mockup's `.diff`); other
          details keep the sections' inset. */}
      <If when={detail()}>
        {(value) => (
          <ToolCallDetailsContent
            detail={value()}
            maxHeight={detailsMaxHeight()}
            wrap={props.request.source?.type === "tool"}
            inCard
            class={isFullBleed(value()) ? "border-y border-border" : SECTION_INSET}
          />
        )}
      </If>
      {savedScope() ? (
        <UiText size="base" color="foreground-muted" class={SECTION_INSET} leading="base" numberOfLines={1} testID="permission-request-saved-scope" accessibilityLabel={savedScopeLabel()} selectable>
          {savedScope()!}
        </UiText>
      ) : null}
      {issue() ? (
        <UiText size="base" color="destructive-text" class={SECTION_INSET} leading="base" testID="permission-request-issue">
          {issue()}
        </UiText>
      ) : null}
      {/* Compact puts the question over the answers: Deny | Accept side by side, or two rows for the 3-action shell card.
          Wider layouts put the question first on a line with the answers at its end, wrapping together when they do not fit. */}
      {isCompact() ? (
        <>
          {question()}
          {compactAnswers()}
        </>
      ) : (
        <View class="w-full flex-row flex-wrap items-center gap-2 pr-[9px] pl-[13px]">
          {question()}
          <View class="flex-row gap-2">{answers()}</View>
        </View>
      )}
    </View>
  );
}