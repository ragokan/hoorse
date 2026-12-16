// Timeline row derivation. `createChatStream()` is a plain memoizing projector over the immutable
// message arrays the reducer makes.
import { poolUsageLimit, poolUsageLimitRetryAt } from "@hoorse/protocol/usage-limit";
import { poolUsageLimitFromError, poolUsageLimitMessage } from "./usage-limit";
import { POOL_RESUME_NAME, POOL_RESUME_PROMPT } from "@hoorse/protocol/pool-resume";
import type {
  AssistantMessage,
  AssistantTool,
  IdleMessage,
  MessageInfo,
  StructuredError,
  SyntheticMessage,
  UserMessage,
} from "../types";
import type {
  AgentMessage,
  StreamItem,
  TaskActivity,
  TodoEntry,
  ToolCallDetail,
  ToolCallStatus,
  ToolImage,
  UserMessageAttachment,
  UserMessageImageSource,
} from "./chat-types";
import { delegatedCallFailed, delegatedCallInterrupted, mediaWake, openCodeToolDetail, toolImages } from "./tool-detail";

export interface TextRowProps {
  occurrenceKey: string;
  message: string;
  timestamp: number;
  phase: "streaming" | "complete";
}
export interface ToolRowProps {
  itemId: string;
  toolName: string;
  args: unknown;
  result?: string;
  error?: StructuredError;
  status: ToolCallStatus;
  metadata?: Record<string, unknown>;
  detail?: ToolCallDetail;
}
export interface UserRowProps {
  messageId: string;
  message: string;
  timestamp: number;
  images?: UserMessageImageSource[];
  attachments?: UserMessageAttachment[];
  automationLabel?: string;
  metadata?: Record<string, unknown>;
}
export interface TodoRowProps {
  items: TodoEntry[];
  activity: TaskActivity;
}

export type ChatRow =
  | {
      key: string;
      messageID: string;
      kind: "notification";
      props: { level: "info" | "error" | "warning"; message: string };
      /** A Claude usage-limit warning's expected reset (null when unknown): one warning per outage. */
      poolRetryAt?: number | null;
    }
  | {
      key: string;
      messageID: string;
      kind: "agent_message";
      props: AgentMessage;
      /** A subagent's usage-limit report: its expected reset (null when unknown). */
      poolRetryAt?: number | null;
    }
  | { key: string; messageID: string; kind: "peer_message"; props: Pick<AgentMessage, "sender" | "text"> }
  | { key: string; messageID: string; kind: "user_message"; props: UserRowProps }
  | { key: string; messageID: string; kind: "assistant_message" | "thought"; props: TextRowProps }
  | { key: string; messageID: string; kind: "todo_list"; props: TodoRowProps }
  | {
      key: string;
      messageID: string;
      kind: "compaction";
      props: { status: "loading" | "completed"; trigger: "auto" | "manual" };
    }
  | {
      key: string;
      messageID: string;
      kind: "tool_call";
      props: ToolRowProps;
      images?: readonly ToolImage[];
      subagentSessionID?: string;
    };

function executionNotice(messageID: string, error: StructuredError, recordedAt: number): ChatRow {
  const limit = poolUsageLimitFromError(error);
  if (limit)
    return {
      key: `${messageID}:error`,
      messageID,
      kind: "notification",
      props: { level: "warning", message: poolUsageLimitMessage(limit, recordedAt) },
      poolRetryAt: poolUsageLimitRetryAt(limit, recordedAt),
    };
  return {
    key: `${messageID}:error`,
    messageID,
    kind: "notification",
    props: {
      level: error.type === "aborted" ? "info" : "error",
      message: error.message || (error.type === "aborted" ? "Execution interrupted" : "Execution failed"),
    },
  };
}

const failedExecution: StructuredError = { type: "execution.failed", message: "Execution failed" };
const failureKey = (error: StructuredError) => JSON.stringify([error.type, error.message]);

function shellExecutionFailed(metadata: Record<string, unknown> | undefined): boolean {
  const nonzeroExit = typeof metadata?.exit === "number" && metadata.exit !== 0;
  return nonzeroExit || metadata?.timeout === true;
}

/** A codemode run that threw or passed invalid arguments still ends as a native completed state. */
function toolResultFailed(name: string, metadata: Record<string, unknown> | undefined): boolean {
  if (name === "shell") return shellExecutionFailed(metadata);
  return name === "execute" && (metadata?.error === true || delegatedCallFailed(metadata));
}

/** A script that caught an interrupted delegation call completes as canceled, never as done. */
function toolResultInterrupted(name: string, metadata: Record<string, unknown> | undefined): boolean {
  return name === "execute" && delegatedCallInterrupted(metadata);
}

/** Native 2.3 ends an interrupted shell's error message with its separately supplied notice. */
function interruptedShellOutput(tool: AssistantTool): string | undefined {
  const state = tool.state;
  if (
    tool.name !== "shell" ||
    state.status !== "error" ||
    state.error.type !== "tool.execution" ||
    state.metadata?.interrupted !== true
  )
    return;
  const message = state.error.message;
  const notice = state.metadata.notice;
  if (typeof notice !== "string" || !notice) return message;
  if (message === notice) return "";
  const suffix = `\n\n${notice}`;
  return message.endsWith(suffix) ? message.slice(0, -suffix.length) : message;
}

function toolRow(
  messageID: string,
  tool: AssistantTool,
  failure?: StructuredError,
  ended = false,
): Extract<ChatRow, { kind: "tool_call" }> {
  const state = tool.state;
  const metadata = "metadata" in state ? state.metadata : undefined;
  const interruptedOutput = interruptedShellOutput(tool);
  const subagentSessionID =
    tool.name === "subagent" && typeof metadata?.sessionID === "string" ? metadata.sessionID : undefined;
  const result =
    interruptedOutput ??
    ("content" in state
      ? state.content
          ?.filter((part) => part.type === "text")
          .map((part) => (part as { text: string }).text)
          .join("\n")
      : undefined);
  const detail = openCodeToolDetail(tool, result);
  let status: ToolCallStatus = "running";
  let error: StructuredError | undefined;
  if (state.status === "error") {
    if (state.error.type === "aborted" || interruptedOutput !== undefined) status = "canceled";
    else {
      status = "failed";
      error = state.error;
    }
  } else if (state.status === "completed") {
    if (toolResultFailed(tool.name, metadata)) status = "failed";
    else if (toolResultInterrupted(tool.name, metadata)) status = "canceled";
    else status = "completed";
  } else if (failure) {
    status = "failed";
    error = failure;
  } else if (ended) status = "canceled";
  return {
    key: `${messageID}:tool:${tool.id}`,
    messageID,
    kind: "tool_call",
    subagentSessionID,
    images: toolImages(tool),
    props: {
      itemId: `${messageID}:tool:${tool.id}`,
      toolName: tool.name,
      args: state.input,
      result,
      error,
      status,
      metadata,
      detail,
    },
  };
}

function todoRow(messageID: string, tool: AssistantTool): ChatRow | undefined {
  if (tool.name !== "todowrite" || tool.state.status !== "completed") return;
  const todos = tool.state.input.todos;
  if (!Array.isArray(todos)) return;
  const items: TodoEntry[] = todos.flatMap((todo) => {
    if (todo === null || typeof todo !== "object" || Array.isArray(todo)) return [];
    if (typeof todo.content !== "string") return [];
    const status = todo.status;
    if (status !== "pending" && status !== "in_progress" && status !== "completed" && status !== "cancelled")
      return [];
    return [{ text: todo.content, completed: status === "completed", status }];
  });
  return {
    key: `${messageID}:tool:${tool.id}`,
    messageID,
    kind: "todo_list",
    props: { items, activity: { type: "created", count: items.length } },
  };
}

export function backgroundNoticeBody(text: string, kind: "shell" | "subagent" | "codemode"): string {
  // Native notices are text, not XML: commands and descriptions can contain raw punctuation
  // and newlines. The last attribute ends in a quote before the opening tag's line break.
  const opening = /^<(?:background-result kind="(shell|subagent|codemode)"|(shell|subagent))(?: [\s\S]*?")?>\n/.exec(text);
  if (!opening || (opening[1] ?? opening[2]) !== kind) return text;
  const closing = `\n</${opening[1] ? "background-result" : kind}>`;
  const end = text.length - closing.length;
  return end >= opening[0].length && text.endsWith(closing) ? text.slice(opening[0].length, end) : text;
}

function shellMarker(message: SyntheticMessage): ChatRow | undefined {
  const meta = message.metadata;
  if (meta?.source !== "shell" || typeof meta.shellID !== "string") return;
  const output = backgroundNoticeBody(message.text, "shell");
  let status: ToolCallStatus = "failed";
  if (meta.state === "completed" && !shellExecutionFailed(meta)) status = "completed";
  else if (meta.state === "cancelled") status = "canceled";
  return {
    key: message.id,
    messageID: message.id,
    kind: "tool_call",
    props: {
      itemId: message.id,
      toolName: "shell",
      status,
      args: { command: message.description },
      result: output,
      metadata: meta,
      detail: {
        type: "shell",
        command: message.description ?? "Background command",
        output,
        exitCode: typeof meta.exit === "number" ? meta.exit : undefined,
      },
    },
  };
}

function mediaMarker(message: SyntheticMessage): ChatRow | undefined {
  const wake = mediaWake(message);
  if (!wake) return;
  return {
    key: message.id,
    messageID: message.id,
    kind: "tool_call",
    props: { itemId: message.id, args: undefined, ...wake },
  };
}

/**
 * Subagent permission and question notices are passive inbox records: they never wake the parent,
 * so no assistant turn or idle record follows them and they must not open a turn.
 */
function isPassiveAttention(message: MessageInfo): boolean {
  if (message.type !== "synthetic") return false;
  const { source, state, childID, hostID } = message.metadata ?? {};
  return (
    source === "subagent" &&
    typeof childID === "string" &&
    typeof hostID === "string" &&
    (state === "permission-required" || state === "question-required")
  );
}

/** The context primer native 2.3 persists when a session is forked (no execution follows it). */
export function isForkNotice(message: MessageInfo, sessionID: string): boolean {
  return message.type === "synthetic" && message.id === `msg_fork_notice_${sessionID}`;
}

/** Where an execution begins: a prompt, or a synthetic message that wakes the session. */
export function startsExecution(message: MessageInfo, sessionID: string): boolean {
  if (isForkNotice(message, sessionID)) return false;
  return message.type === "user" || (message.type === "synthetic" && !isPassiveAttention(message));
}

/** A request on a native descendant of the child pends in that descendant, not in the child. */
function attentionTarget(metadata: Record<string, unknown>, childID: string) {
  const attention = metadata.state === "permission-required" || metadata.state === "question-required";
  return attention && typeof metadata.requestSessionID === "string" && metadata.requestHostID === metadata.hostID
    ? metadata.requestSessionID
    : childID;
}

function subagentMarker(message: SyntheticMessage): ChatRow | undefined {
  const metadata = message.metadata;
  if (!metadata || typeof metadata.childID !== "string" || metadata.source !== "subagent") return;
  const state =
    metadata.state ??
    ({ succeeded: "completed", failed: "error", interrupted: "cancelled" } as Record<string, string>)[
      String(metadata.outcome)
    ];
  let event: AgentMessage["event"] = "message";
  if (state === "completed") event = "finished";
  else if (state === "error") event = "errored";
  else if (state === "cancelled") event = "canceled";
  else if (state === "permission-required") event = "permission-required";
  else if (state === "question-required") event = "question-required";
  let text = backgroundNoticeBody(message.text, "subagent");
  let poolRetryAt: number | null | undefined;
  if (event === "errored") {
    // Native OpenCode may append a separate inventory of the child's still-running jobs.
    const failure = text.split("\n\nBackground work still running:\n", 1)[0]!;
    const limit = poolUsageLimitFromError(metadata.error) ?? poolUsageLimit({ type: "provider.unknown", message: failure });
    if (limit) {
      event = "usage-limited";
      text = poolUsageLimitMessage(limit);
      // Delivery time is useful for grouping the burst, not for displaying a reset time.
      poolRetryAt = poolUsageLimitRetryAt(limit, message.time.created);
    }
  }
  return {
    key: message.id,
    messageID: message.id,
    kind: "agent_message",
    props: {
      event,
      text,
      note: text,
      sender: { id: attentionTarget(metadata, metadata.childID), title: message.description },
    },
    ...(poolRetryAt !== undefined && { poolRetryAt }),
  };
}

function automationMarker(message: UserMessage) {
  // OpenCode 2.3.1 records `automation`; transcripts from older schedules keep `schedule`.
  const info = (message.metadata?.automation ?? message.metadata?.schedule) as Record<string, unknown> | undefined;
  if (!info || typeof info !== "object" || Array.isArray(info)) return;
  if (typeof info.id !== "string" || !info.id.trim()) return;
  if (typeof info.run !== "number" || !Number.isSafeInteger(info.run) || info.run < 1) return;
  const owned = info.name === POOL_RESUME_NAME && message.text === POOL_RESUME_PROMPT && !message.files?.length;
  const name = typeof info.name === "string" ? info.name.trim() : "";
  let label = "Automation";
  if (name) label += `: ${name}`;
  if (owned) label = "Automatic Claude quota recovery";
  return { label, compact: owned };
}

function peerMarker(message: SyntheticMessage): ChatRow | undefined {
  const { source, fromSessionID, preview } = message.metadata ?? {};
  if (source !== "opencode-improved.peer" || typeof fromSessionID !== "string") return;
  return {
    key: message.id,
    messageID: message.id,
    kind: "peer_message",
    props: {
      sender: { id: fromSessionID, title: message.description },
      text: typeof preview === "string" ? preview : "",
    },
  };
}

function rowsForMessage(message: MessageInfo, ending?: IdleMessage): ChatRow[] {
  const rows: ChatRow[] = [];
  if (message.type === "synthetic") {
    const marker = peerMarker(message) ?? subagentMarker(message) ?? shellMarker(message) ?? mediaMarker(message);
    return marker ? [marker] : [];
  }
  if (message.type === "compaction") {
    if (message.status === "failed")
      return [{ ...executionNotice(message.id, message.error, message.time.created), key: message.id }];
    rows.push({
      key: message.id,
      messageID: message.id,
      kind: "compaction",
      props: { status: message.status === "running" ? "loading" : message.status, trigger: message.reason },
    });
    return rows;
  }
  if (message.type === "user") {
    const automation = automationMarker(message);
    if (automation?.compact)
      return [
        {
          key: message.id,
          messageID: message.id,
          kind: "notification",
          props: { level: "info", message: automation.label },
        },
      ];
    rows.push({
      key: message.id,
      messageID: message.id,
      kind: "user_message",
      props: {
        messageId: message.id,
        message: message.text,
        timestamp: message.time.created,
        ...(automation ? { automationLabel: automation.label } : {}),
        ...(message.metadata ? { metadata: message.metadata } : {}),
        ...(message.files?.length
          ? {
              images: message.files
                .filter((file) => file.mime.startsWith("image/"))
                .map((file) => ({ uri: `data:${file.mime};base64,${file.data}`, name: file.name ?? "Image" })),
              attachments: message.files
                .filter((file) => !file.mime.startsWith("image/"))
                .map((file) => ({
                  type: "uploaded_file" as const,
                  fileName: file.name ?? "File",
                  mimeType: file.mime,
                  size: (file.data.length / 4) * 3 - (file.data.length - file.data.replace(/=+$/, "").length),
                })),
            }
          : {}),
      },
    });
    return rows;
  }
  if (message.type === "idle" && (message.error || message.outcome === "failed"))
    return [executionNotice(message.id, message.error ?? failedExecution, message.time.created)];
  if (message.type !== "assistant") return rows;
  return assistantRows(message, ending);
}

/**
 * A part's row, while the part and what its row also reads (a tool's `ended` and failure; a text's phase and
 * timestamp) are unchanged. A running turn is one assistant message that is a new object for every event, so rebuilding
 * its parts' rows each time made every call of an open group a new object, and every open row did its work again.
 * Parts are immutable snapshots, so a part is its own content.
 */
const partRows = new WeakMap<
  object,
  { row: ChatRow; read: boolean | string; created: number; failure: StructuredError | undefined }
>();

function assistantRows(message: AssistantMessage, ending?: IdleMessage): ChatRow[] {
  const rows: ChatRow[] = [];
  let failure: StructuredError | undefined;
  if (ending?.outcome === "failed") failure = ending.error ?? failedExecution;
  else if (!message.retry) failure = message.error ?? (message.finish === "error" ? failedExecution : undefined);
  const ended = !!ending || message.finish === "content-filter";
  const settled = ended || !!failure || message.time.completed !== undefined;
  let textOrdinal = 0;
  let reasoningOrdinal = 0;
  const lastNonReasoning = message.content.findLastIndex((part) => part.type !== "reasoning");
  for (const [index, part] of message.content.entries()) {
    if (part.type === "tool") {
      const cached = partRows.get(part);
      if (cached?.row.messageID === message.id && cached.read === ended && cached.failure === failure)
        rows.push(cached.row);
      else {
        const row = todoRow(message.id, part) ?? toolRow(message.id, part, failure, ended);
        partRows.set(part, { row, read: ended, created: 0, failure });
        rows.push(row);
      }
      continue;
    }
    const ordinal = part.type === "text" ? textOrdinal++ : reasoningOrdinal++;
    const key = `${message.id}:${part.type}:${ordinal}`;
    const phase =
      settled || (part.type === "reasoning" && (part.time?.completed !== undefined || index < lastNonReasoning))
        ? "complete"
        : "streaming";
    const cached = partRows.get(part);
    if (cached?.row.key === key && cached.read === phase && cached.created === message.time.created)
      rows.push(cached.row);
    else {
      const row: ChatRow = {
        key,
        messageID: message.id,
        kind: part.type === "text" ? "assistant_message" : "thought",
        props: { occurrenceKey: key, message: part.text, timestamp: message.time.created, phase },
      };
      partRows.set(part, { row, read: phase, created: message.time.created, failure: undefined });
      rows.push(row);
    }
  }
  const failureRow = assistantFailureRow(message, ending);
  if (failureRow) rows.push(failureRow);
  return rows;
}

function assistantFailureRow(message: AssistantMessage, ending?: IdleMessage): ChatRow | undefined {
  if (message.retry)
    return {
      key: `${message.id}:retry`,
      messageID: message.id,
      kind: "notification",
      props: {
        level: "warning",
        message: `Retrying (attempt ${message.retry.attempt}): ${message.retry.error.message || "Provider request failed"}`,
      },
    };
  else if (message.error || message.finish === "error")
    return executionNotice(
      message.id,
      message.error ?? failedExecution,
      ending?.time.created ?? message.time.completed ?? message.time.created,
    );
  else if (message.finish === "content-filter")
    return {
      key: `${message.id}:error`,
      messageID: message.id,
      kind: "notification",
      props: { level: "error", message: "Provider blocked the response" },
    };
  return undefined;
}

/** Per-message row cache: messages are immutable snapshots, so identity is the key. */
export type MessageRowCache = WeakMap<MessageInfo, { ending?: IdleMessage; rows: ChatRow[] }>;

function executionEndings(messages: readonly MessageInfo[]) {
  const endings = new Map<MessageInfo, IdleMessage>();
  let ending: IdleMessage | undefined;
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (message.type === "idle") ending = message;
    else if (message.type === "assistant" && ending) endings.set(message, ending);
  }
  return endings;
}

function cachedMessageRows(message: MessageInfo, ending: IdleMessage | undefined, cache?: MessageRowCache) {
  const cached = cache?.get(message);
  if (cached && cached.ending === ending) return cached.rows;
  const rows = rowsForMessage(message, ending);
  cache?.set(message, { ending, rows });
  return rows;
}

function rememberFailures(message: AssistantMessage, failures: Set<string>) {
  if (message.error || message.finish === "error" || message.finish === "content-filter")
    failures.add(failureKey(message.error ?? failedExecution));
}

function taskStatus(task: TodoEntry): NonNullable<TodoEntry["status"]> {
  if (task.completed || task.status === "completed") return "completed";
  return task.status === "in_progress" ? "in_progress" : "pending";
}

function taskKey(task: TodoEntry, index: number): string {
  return task.id ?? `${index}:${task.text}`;
}

function deriveTaskActivities(previous: readonly TodoEntry[], current: readonly TodoEntry[]): TaskActivity[] {
  if (previous.length === 0) return current.length > 0 ? [{ type: "created", count: current.length }] : [];
  const previousByKey = new Map(previous.map((task, index) => [taskKey(task, index), task]));
  const activities: TaskActivity[] = [];
  for (const [index, task] of current.entries()) {
    const prior = previousByKey.get(taskKey(task, index));
    if (!prior) {
      activities.push({ type: "added", task: task.text });
      continue;
    }
    const before = taskStatus(prior);
    const after = taskStatus(task);
    if (before === after) continue;
    if (after === "completed") activities.push({ type: "completed", task: task.text });
    else if (after === "in_progress") activities.push({ type: "started", task: task.text });
  }
  return activities;
}

type TodoRow = Extract<ChatRow, { kind: "todo_list" }>;
const taskRows = new WeakMap<ChatRow, { previous: readonly TodoEntry[]; rows: TodoRow[] }>();
function taskActivityRows(row: TodoRow, previous: readonly TodoEntry[]) {
  const cached = taskRows.get(row);
  if (cached?.previous === previous) return cached.rows;
  const rows: TodoRow[] = [];
  for (const [index, activity] of deriveTaskActivities(previous, row.props.items).entries())
    rows.push({ ...row, key: `${row.key}:activity:${index}`, props: { ...row.props, activity } });
  taskRows.set(row, { previous, rows });
  return rows;
}
const refreshedTasks = new WeakMap<TodoRow, { previous: TodoRow; created: boolean; row: TodoRow }>();
function refreshTaskRow(previous: TodoRow, current: TodoRow, created = false): TodoRow {
  const cached = refreshedTasks.get(current);
  if (cached?.previous === previous && cached.created === created) return cached.row;
  const row: TodoRow = {
    ...previous,
    messageID: current.messageID,
    props: {
      items: current.props.items,
      activity: created ? { type: "created", count: current.props.items.length } : previous.props.activity,
    },
  };
  refreshedTasks.set(current, { previous, created, row });
  return row;
}
const EMPTY_TODOS: readonly TodoEntry[] = [];

function appendTaskRows(rows: ChatRow[], row: TodoRow, previousTodos: readonly TodoEntry[]) {
  const activities = taskActivityRows(row, previousTodos);
  const previousIndex = rows.findLastIndex((item) => item.kind === "todo_list");
  const previous = rows[previousIndex];
  const last = rows.at(-1);
  // Restore 0.7's appendTodoList rules without changing the original card identity.
  if (activities.length === 0 && previous?.kind === "todo_list") {
    rows[previousIndex] = refreshTaskRow(previous, row);
  } else if (
    activities.length === 1 &&
    activities[0]?.kind === "todo_list" &&
    activities[0].props.activity.type === "added" &&
    last?.kind === "todo_list" &&
    last.props.activity.type === "created" &&
    row.props.items.every((item) => taskStatus(item) === "pending")
  ) {
    rows[rows.length - 1] = refreshTaskRow(last, row, true);
  } else rows.push(...activities);
}

interface QuotaWarning {
  index: number;
  retryAt: number | null;
}

/**
 * One Claude usage-limit warning per outage: a warning recorded before the previous one's reset
 * (or while that reset is unknown) is the same outage, and the conversation's own warning, which
 * can show the reset time, replaces a subagent's report.
 */
function appendQuotaWarning(rows: ChatRow[], row: ChatRow, recordedAt: number, retryAt: number | null, previous?: QuotaWarning): QuotaWarning {
  if (previous && (previous.retryAt === null || recordedAt <= previous.retryAt + 1000)) {
    // Prefer the conversation's own warning, which can show the actual reset time.
    if (row.kind !== "notification" || rows[previous.index]?.kind === "notification") return previous;
    rows.splice(previous.index, 1);
  }
  const warning = { index: rows.length, retryAt };
  rows.push(row);
  return warning;
}

/** The display rows of a timeline (oldest first). Pass a cache to reuse unchanged messages' rows. */
export function projectChatRows(messages: readonly MessageInfo[], messageRows?: MessageRowCache): ChatRow[] {
  const rows: ChatRow[] = [];
  let previousTodos = EMPTY_TODOS;
  let quotaWarning: QuotaWarning | undefined;
  const failures = new Set<string>();
  const endings = executionEndings(messages);
  for (const message of messages) {
    const projected = cachedMessageRows(message, endings.get(message), messageRows);
    if (message.type === "idle") {
      // The same failure is persisted on the assistant and its closing idle record.
      const alreadyShown = message.error ? failures.has(failureKey(message.error)) : failures.size !== 0;
      failures.clear();
      if (message.outcome === "succeeded") quotaWarning = undefined;
      if (alreadyShown) continue;
    }
    if (message.type === "assistant") rememberFailures(message, failures);
    if (message.type === "compaction" && message.status === "failed") failures.add(failureKey(message.error));
    // A new message is new work: its refusal gets its own warning, even within the same outage.
    if (message.type === "user") quotaWarning = undefined;
    for (const row of projected) {
      if ("poolRetryAt" in row && row.poolRetryAt !== undefined) {
        quotaWarning = appendQuotaWarning(rows, row, message.time.created, row.poolRetryAt, quotaWarning);
        continue;
      }
      if (row.kind !== "todo_list") {
        rows.push(row);
        continue;
      }
      appendTaskRows(rows, row, previousTodos);
      previousTodos = row.props.items;
    }
  }
  return rows;
}

export interface ChatStreamSnapshot {
  /** Committed history; its array identity survives live text deltas. */
  items: StreamItem[];
  /** The live tail: the turn still running (or the last message after it ended). */
  head: StreamItem[];
  running: boolean;
  turnId: string | null;
}

function streamItem(row: ChatRow, created: number, turnId: string | undefined): StreamItem {
  const common = { id: row.key, messageId: row.messageID, timestamp: new Date(created), turnId };
  switch (row.kind) {
    case "notification":
      return {
        ...common,
        kind: row.kind,
        sourceType: row.props.level === "info" ? "notification" : "error",
        ...row.props,
      };
    case "agent_message":
      return {
        ...common,
        kind: "user_message",
        messageId: row.messageID,
        text: row.props.text,
        sender: row.props.sender,
        agentEvent: row.props.event,
        agentNote: row.props.note,
      };
    case "peer_message":
      return { ...common, kind: row.kind, ...row.props };
    case "user_message":
      return {
        ...common,
        kind: row.kind,
        messageId: row.messageID,
        text: row.props.message,
        images: row.props.images,
        attachments: row.props.attachments,
        automationLabel: row.props.automationLabel,
        metadata: row.props.metadata,
      };
    case "assistant_message":
      return { ...common, kind: row.kind, messageId: row.messageID, text: row.props.message };
    case "thought":
      return {
        ...common,
        kind: row.kind,
        text: row.props.message,
        status: row.props.phase === "streaming" ? "loading" : "ready",
      };
    case "compaction":
      return { ...common, kind: row.kind, ...row.props };
    case "todo_list":
      return { ...common, kind: row.kind, ...row.props };
    case "tool_call":
      return {
        ...common,
        kind: row.kind,
        ...(row.images ? { images: row.images } : {}),
        payload: {
          source: "agent",
          data: {
            callId: row.props.itemId,
            name: row.props.toolName,
            status: row.props.status === "executing" ? "running" : row.props.status,
            error: row.props.error,
            detail: row.props.detail ?? { type: "unknown", input: row.props.args, output: row.props.result },
            metadata: row.props.metadata,
          },
        },
      };
  }
}

/** The composer's live tracks: the latest todo list and the background shells still running. */
export function composerTracks(items: readonly StreamItem[]) {
  let tasks: TodoEntry[] | undefined;
  const shells = new Map<string, { id: string; command: string }>();
  for (const item of items) {
    if (item.kind === "todo_list") tasks = item.items;
    if (item.kind !== "tool_call" || item.payload.source !== "agent") continue;
    const { metadata, detail } = item.payload.data;
    if (detail.type !== "shell" || typeof metadata?.shellID !== "string") continue;
    if (metadata.source === "shell") {
      shells.delete(metadata.shellID);
      continue;
    }
    if (metadata.status === "running") shells.set(metadata.shellID, { id: metadata.shellID, command: detail.command });
  }
  return { tasks, shells: [...shells.values()] };
}

function liveHeadBoundary(
  messages: readonly MessageInfo[],
  rows: readonly ChatRow[],
  turnOf: readonly (string | undefined)[],
  currentTurn: string | null | undefined,
): number {
  // Keep the latest message in the head after completion.
  let headMessage = rows.at(-1)?.messageID;
  let lastAssistant: string | undefined;
  let liveAssistant: string | undefined;
  if (currentTurn) {
    // The turn's messages are contiguous but can be followed by messages outside it (a record after its idle).
    let end = messages.length;
    while (end > 0 && turnOf[end - 1] !== currentTurn) end--;
    let start = end;
    while (start > 0 && turnOf[start - 1] === currentTurn) start--;
    // One pass over the rendered rows: the same set answers every message's check in this turn.
    const rendered = new Set<string>();
    for (const row of rows) {
      rendered.add(row.messageID);
      liveHeadWork.rowReads += 1;
    }
    for (let index = end - 1; index >= start; index--) {
      const message = messages[index]!;
      if (message.type === "assistant" && turnOf[index] === currentTurn && rendered.has(message.id)) {
        lastAssistant = message.id;
        break;
      }
    }
    for (let index = start; index < end; index++) {
      const message = messages[index]!;
      if (message.type === "assistant" && message.time.completed === undefined && turnOf[index] === currentTurn && rendered.has(message.id)) {
        liveAssistant = message.id;
        break;
      }
    }
  }
  headMessage = liveAssistant ?? lastAssistant ?? headMessage;
  return headMessage ? rows.findIndex((row) => row.messageID === headMessage) : rows.length;
}

/** Each message's turn, and the turn still open at the end. */
export function executionTurns(messages: readonly MessageInfo[], forkedAt: number | undefined, sessionID: string) {
  let turnId: string | undefined;
  let turnCreated = 0;
  let failed = false;
  const inherited = () => !!turnId && forkedAt !== undefined && turnCreated < forkedAt;
  const turns = new Map<string, string | undefined>();
  const created = new Map<string, number>();
  for (const message of messages) {
    if (isForkNotice(message, sessionID)) continue;
    // The fork's own messages start after any execution it copied open.
    if (inherited() && message.time.created >= forkedAt!) {
      turnId = undefined;
      failed = false;
    }
    if (!turnId && startsExecution(message, sessionID)) {
      turnId = message.id;
      turnCreated = message.time.created;
    }
    turns.set(message.id, turnId);
    created.set(message.id, message.time.created);
    if (message.type === "assistant")
      failed =
        !message.retry && (!!message.error || message.finish === "error" || message.finish === "content-filter");
    if (message.type === "idle") {
      turnId = undefined;
      failed = false;
    }
  }
  if (inherited()) turnId = undefined;
  return { turnId, failed, turns, created };
}

/**
 * A memoizing projector from message arrays to the stream snapshot the timeline renders (the
 * app's `createChatStreamSource` without the React store plumbing). `forkedAt` is a fork's
 * creation time: a copied execution without its idle record must not read as running.
 */
/** Test hook: full chat-stream rebuilds (a changed start, not a streamed suffix). */
export const chatStreamWork = { fullRebuilds: 0 };
/** Test hook: rendered-row lookups performed while placing the live head boundary. */
export const liveHeadWork = { rowReads: 0 };

export function createChatStream(sessionID: string, forkedAt?: number) {
  let messages: readonly MessageInfo[] = [];
  let snapshot: ChatStreamSnapshot = { items: [], head: [], running: false, turnId: null };
  let rows: ChatRow[] = [];
  let previousBoundary = -1;
  const messageRows: MessageRowCache = new WeakMap();
  const itemCache = new WeakMap<ChatRow, { turnId: string | undefined; item: StreamItem }>();
  // Per-message turn bookkeeping, kept incrementally for the changed suffix of a streamed reply.
  const turnOf: (string | undefined)[] = [];
  const createdOf: number[] = [];
  const turnAfter: (string | undefined)[] = [];
  const turnCreatedAfter: number[] = [];
  const failedAfter: boolean[] = [];
  function update(next: readonly MessageInfo[]): ChatStreamSnapshot {
    if (next === messages) return snapshot;
    const previous = messages;
    const shared = Math.min(previous.length, next.length);
    let prefix = 0;
    while (prefix < shared && next[prefix] === previous[prefix]) prefix++;
    if (prefix === shared && previous.length === next.length) {
      messages = next;
      return snapshot;
    }
    if (prefix === 0 && previous.length > 0) chatStreamWork.fullRebuilds++;
    let turnId = prefix === 0 ? undefined : turnAfter[prefix - 1];
    let turnCreated = prefix === 0 ? 0 : turnCreatedAfter[prefix - 1]!;
    let failed = prefix === 0 ? false : failedAfter[prefix - 1]!;
    turnOf.length = prefix;
    createdOf.length = prefix;
    turnAfter.length = prefix;
    turnCreatedAfter.length = prefix;
    failedAfter.length = prefix;
    for (let index = prefix; index < next.length; index++) {
      const message = next[index]!;
      if (isForkNotice(message, sessionID)) {
        turnOf.push(turnId);
        createdOf.push(0);
        turnAfter.push(turnId);
        turnCreatedAfter.push(turnCreated);
        failedAfter.push(failed);
        continue;
      }
      if (turnId && forkedAt !== undefined && turnCreated < forkedAt && message.time.created >= forkedAt) {
        turnId = undefined;
        failed = false;
      }
      if (!turnId && startsExecution(message, sessionID)) {
        turnId = message.id;
        turnCreated = message.time.created;
      }
      turnOf.push(turnId);
      createdOf.push(message.time.created);
      if (message.type === "assistant")
        failed =
          !message.retry && (!!message.error || message.finish === "error" || message.finish === "content-filter");
      if (message.type === "idle") {
        turnId = undefined;
        failed = false;
      }
      turnAfter.push(turnId);
      turnCreatedAfter.push(turnCreated);
      failedAfter.push(failed);
    }
    if (turnId && forkedAt !== undefined && turnCreated < forkedAt) turnId = undefined;
    messages = next;
    let nextRows: ChatRow[];
    let streamed = false;
    const lastIndex = next.length - 1;
    const previousLast = prefix === lastIndex && next.length === previous.length ? (previous[lastIndex] as AssistantMessage | undefined) : undefined;
    const nextLast = previousLast ? (next[lastIndex] as AssistantMessage) : undefined;
    if (
      previousLast &&
      nextLast &&
      previousLast.type === "assistant" &&
      nextLast.type === "assistant" &&
      previousLast.id === nextLast.id &&
      previousLast.finish === nextLast.finish &&
      previousLast.error === nextLast.error &&
      previousLast.retry === nextLast.retry &&
      previousLast.time.created === nextLast.time.created &&
      previousLast.time.completed === nextLast.time.completed &&
      !previousLast.error &&
      !previousLast.retry &&
      !nextLast.error &&
      !nextLast.retry &&
      previousLast.finish !== "error" &&
      nextLast.finish !== "error" &&
      !previousLast.content.some((part) => part.type === "tool" && part.name === "todowrite") &&
      !nextLast.content.some((part) => part.type === "tool" && part.name === "todowrite")
    ) {
      // A streamed text/reasoning delta in the last assistant message: earlier rows stay, rebuild its own.
      streamed = true;
      let start = rows.length;
      while (start > 0 && rows[start - 1]!.messageID === nextLast.id) start--;
      nextRows = rows.slice(0, start);
      for (const row of rowsForMessage(nextLast, undefined)) nextRows.push(row);
    } else {
      nextRows = projectChatRows(next, messageRows);
    }
    let rowPrefix = 0;
    const sharedRows = Math.min(nextRows.length, rows.length);
    while (rowPrefix < sharedRows && nextRows[rowPrefix] === rows[rowPrefix]) rowPrefix++;
    // Turn ids may change across every row when only the start of the list changed.
    if (prefix === 0) rowPrefix = 0;
    else if (!streamed && prefix < previous.length) {
      // A change inside the list (a removed or inserted message) can move later messages into another turn: re-resolve them.
      const changed = new Set<string>();
      for (let index = prefix; index < next.length; index++) changed.add(next[index]!.id);
      let first = 0;
      while (first < nextRows.length && !changed.has(nextRows[first]!.messageID)) first++;
      if (first < rowPrefix) rowPrefix = first;
    }
    // Resolve only the changed rows' items; unchanged rows keep their cached items.
    const changedItems: StreamItem[] = [];
    {
      let messageAt = prefix;
      for (let index = rowPrefix; index < nextRows.length; index++) {
        const row = nextRows[index]!;
        let at = messageAt;
        while (at < next.length && next[at]!.id !== row.messageID) at++;
        if (at === next.length) {
          at = 0;
          while (at < next.length && next[at]!.id !== row.messageID) at++;
        }
        messageAt = at;
        const turn = at < next.length ? turnOf[at] : undefined;
        const created = at < next.length ? createdOf[at]! : 0;
        let cached = itemCache.get(row);
        if (!cached || cached.turnId !== turn) {
          cached = { turnId: turn, item: streamItem(row, created, turn) };
          itemCache.set(row, cached);
        }
        changedItems.push(cached.item);
      }
    }
    const previousRowsLength = rows.length;
    rows = nextRows;
    const itemAt = (index: number): StreamItem =>
      index >= rowPrefix ? changedItems[index - rowPrefix]! : itemCache.get(nextRows[index]!)!.item;
    const currentTurn = turnId ?? (snapshot.running ? snapshot.turnId : undefined);
    const boundary = liveHeadBoundary(next, rows, turnOf, currentTurn);
    const same = (left: StreamItem[], right: StreamItem[]) =>
      left.length === right.length && left.every((item, index) => item === right[index]);
    let tail: StreamItem[];
    if (boundary === previousBoundary && rowPrefix >= boundary) {
      tail = snapshot.items;
    } else {
      tail = [];
      for (let index = 0; index < boundary; index++) tail.push(itemAt(index));
      if (same(tail, snapshot.items)) tail = snapshot.items;
    }
    let head: StreamItem[];
    if (boundary === previousBoundary && rowPrefix === nextRows.length && previousRowsLength === nextRows.length) {
      head = snapshot.head;
    } else {
      head = [];
      for (let index = boundary; index < nextRows.length; index++) head.push(itemAt(index));
      if (same(head, snapshot.head)) head = snapshot.head;
    }
    previousBoundary = boundary;
    snapshot = {
      items: tail,
      head,
      running: turnId !== undefined && !failed,
      turnId: failed ? null : (turnId ?? null),
    };
    return snapshot;
  }
  return {
    /** Projects `next` (cheap when nothing changed). */
    update,
    /** The rows of the last `update`. */
    rows: () => rows,
    snapshot: () => snapshot,
  };
}
