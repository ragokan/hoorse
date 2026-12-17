// The transcript's "Attention" block (INTERFACES.md section 9.6): a `needs_user` tool call shows this
// block in place of the generic tool row, while it runs and after it finishes. While the item is open it has
// Resolve and Answer buttons (not for a viewer); once resolved it says so ("Resolved by you", "Answered: Done") and
// has none. A jump landing on it tints the block `surface2` for 1.2 s (agent-stream-view.tsx).
import { signal, Text, View } from "nsh";
import type { ToolCallDetail } from "../../../core/index";
import type { StreamItem } from "../logic/stream-types";
import { fontSizes } from "../../../ui/appearance";
import { AnswerDialog } from "../../../ui/controls/answer-dialog";
import { Button } from "../../../ui/controls/button";
import { cx } from "../../../ui/controls/shared";
import { Icon } from "../../../ui/icons/Icon";
import { codeTextStyle, textClass, UiText } from "../../../ui/text";
import type { AttentionStatus } from "../view-state";

/** The input `needs_user` carries (INTERFACES.md section 4): a one-line title and an optional detail. */
export interface NeedsUserContent {
  title: string;
  detail?: string;
  /** The item's id, from the call's result (`{"id":"need_…"}`); absent while the call still runs. */
  id?: string;
}

/** The id a finished `needs_user` call's result carries. */
function resultID(output: unknown): string | undefined {
  if (typeof output !== "string") return undefined;
  try {
    const id = record(JSON.parse(output))?.id;
    return typeof id === "string" && id ? id : undefined;
  } catch {
    return undefined;
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

/**
 * The needs_user block's title and detail from a tool call's input, or undefined when the call is not a
 * `needs_user` call, its input is still streaming (a JSON string) or it has no title yet.
 * `args` is the orchestrator-source call's arguments; an agent-source call carries the input in its
 * `unknown` detail (core/model/tool-detail.ts).
 */
export function needsUserContent(
  toolName: string,
  detail: ToolCallDetail | undefined,
  args?: unknown,
): NeedsUserContent | undefined {
  if (toolName.trim().toLowerCase() !== "needs_user") return undefined;
  const value = detail?.type === "unknown" ? detail.input : args;
  let input: Record<string, unknown> | undefined;
  if (typeof value === "string") {
    // Input still streaming: readable once the JSON text is complete (a partial object never parses).
    try {
      input = record(JSON.parse(value));
    } catch {
      input = undefined;
    }
  } else {
    input = record(value);
  }
  if (!input) return undefined;
  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (!title) return undefined;
  const rawDetail = typeof input.detail === "string" ? input.detail.trim() : "";
  const id = detail?.type === "unknown" ? resultID(detail.output) : undefined;
  return { title, ...(rawDetail ? { detail: rawDetail } : {}), ...(id ? { id } : {}) };
}

/** Whether the item is a `needs_user` call by its tool name alone (true while its input still streams). */
export function isNeedsUserItem(item: StreamItem): boolean {
  if (item.kind !== "tool_call") return false;
  const name = item.payload.source === "agent" ? item.payload.data.name : item.payload.data.toolName;
  return name.trim().toLowerCase() === "needs_user";
}

/** The block of a stream item, when it is a `needs_user` call with readable input (else undefined: a generic tool row). */
export function needsUserOfItem(item: StreamItem): NeedsUserContent | undefined {
  if (item.kind !== "tool_call") return undefined;
  if (item.payload.source === "agent") {
    const data = item.payload.data;
    return needsUserContent(data.name, data.detail);
  }
  const data = item.payload.data;
  return needsUserContent(data.toolName, undefined, data.arguments);
}

export interface NeedsUserDetailPart {
  text: string;
  code: boolean;
}

/** The detail's inline code spans (`like this`) apart from its prose; an unmatched backtick stays prose. */
export function needsUserDetailParts(detail: string): NeedsUserDetailPart[] {
  const parts: NeedsUserDetailPart[] = [];
  let at = 0;
  for (const match of detail.matchAll(/`([^`\n]+)`/g)) {
    const index = match.index ?? 0;
    if (index > at) parts.push({ text: detail.slice(at, index), code: false });
    parts.push({ text: match[1]!, code: true });
    at = index + match[0].length;
  }
  if (at < detail.length) parts.push({ text: detail.slice(at), code: false });
  return parts;
}

/** Line 3: the detail at the note step in secondary ink, 1.5 line height, inline code in mono on surface2. */
function NeedsUserDetail(props: { detail: string }) {
  const parts = needsUserDetailParts(props.detail);
  return (
    <Text
      testID="needs-user-detail"
      class={textClass({ size: "note", color: "foreground-secondary" })}
      style={{ lineHeight: fontSizes().note * 1.5 }}
    >
      <Each of={parts} key="index">
        {(part, index) =>
          part().code ? (
            // A code chip (the mockup's 12.5 mono on surface2, radius 5): the code face at its own weight.
            <Text testID={`needs-user-detail-${index()}`} class="rounded-(--radius-legacy-5) bg-surface2 px-[5px] font-mono" style={codeTextStyle()}>
              {part().text}
            </Text>
          ) : (
            <Text testID={`needs-user-detail-${index()}`} class={textClass({ size: "note", color: "foreground-secondary" })}>
              {part().text}
            </Text>
          )
        }
      </Each>
    </Text>
  );
}

export interface NeedsUserRowProps {
  title: string;
  detail?: string;
  /** Whether a jump landed on this block (background surface2 while set). */
  tinted: () => boolean;
  /** The item's state: the buttons while it is open, the resolved line after. Absent while it can't be told. */
  status?: () => AttentionStatus | undefined;
  onResolve?: () => void;
  /** Sends the answer (it resolves the item); a rejection's message shows in the form, which stays open. */
  onAnswer?: (text: string) => Promise<void>;
}

/** The resolved block's line: what the user did, or just that it is resolved. */
export function resolvedLine(status: Extract<AttentionStatus, { kind: "resolved" }>): string {
  if (status.outcome?.kind === "answered") return `Answered: ${status.outcome.text}`;
  return status.outcome?.kind === "resolved" ? "Resolved by you" : "Resolved";
}

/** The Attention block: accent-yellow left rule, right-rounded, flag label, title, optional detail. */
export function NeedsUserRow(props: NeedsUserRowProps) {
  const answerOpen = signal(false);
  const open = () => {
    const status = props.status?.();
    return status?.kind === "open" && status.respond;
  };
  const resolved = () => {
    const status = props.status?.();
    return status?.kind === "resolved" ? status : undefined;
  };
  return (
    <View
      testID="needs-user-row"
      class={cx(
        "border-l-2 border-accent px-[14px] pt-[9px] pb-[10px] rounded-r-(--radius-legacy-10)",
        props.tinted() && "bg-surface2",
      )}
      style={{ marginTop: 10, marginBottom: 16 }}
    >
      <View class="flex-row items-center gap-1.5">
        <Icon name="flag" size={14} color="status-pill-neutral" />
        <UiText size="xs" weight="semibold" control color="status-pill-neutral" testID="needs-user-label">
          Attention
        </UiText>
      </View>
      {/* The base step at weight 500 (medium); control keeps it from the stream's HeavierTextProvider lift. */}
      <UiText size="base" weight="medium" control color="foreground" class="mt-1" testID="needs-user-title">
        {props.title}
      </UiText>
      <If when={!!props.detail}>
        <NeedsUserDetail detail={props.detail ?? ""} />
      </If>
      <If when={open()}>
        <View class="mt-2 flex-row items-center gap-2">
          <Button size="xs" variant="secondary" leftIcon="check" testID="needs-user-resolve" onPress={() => props.onResolve?.()}>
            Resolve
          </Button>
          <Button size="xs" variant="secondary" testID="needs-user-answer" onPress={() => answerOpen.set(true)}>
            Answer
          </Button>
        </View>
      </If>
      <If when={resolved()}>
        {(status) => (
          <View class="mt-2 flex-row items-center gap-1.5" testID="needs-user-resolved">
            <Icon name="check" size={14} color="foreground-muted" />
            <UiText size="xs" weight="medium" control color="foreground-muted" numberOfLines={2}>
              {resolvedLine(status())}
            </UiText>
          </View>
        )}
      </If>
      <AnswerDialog
        open={answerOpen()}
        title={props.title}
        onClose={() => answerOpen.set(false)}
        onSubmit={(text) => props.onAnswer?.(text)}
        testID="needs-user-answer-form"
      />
    </View>
  );
}
