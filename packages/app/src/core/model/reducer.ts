// The V2 session timeline reducer: one OpenCode event → the next immutable timeline state.
// It follows OpenCode's own client store (@opencode/client `handleEvent`), rewritten without
// mutation: a changed message is a new object (and its changed content block), every other message
// keeps its identity, so per-message row caches (rows.ts) stay valid. Fetch side effects of
// `handleEvent` (re-reading a session or message) are the store's job; see `needsMessageResync`.
import type {
  AssistantContent,
  AssistantMessage,
  AssistantTool,
  CompactionMessage,
  InboxItem,
  MessageInfo,
  OpenCodeEvent,
  SessionInfo,
} from "../types";
import { isRecord } from "@hoorse/protocol/guards";

export interface TimelineState {
  /** Oldest → newest, as OpenCode's store keeps them (pending inbox prompts materialized). */
  readonly messages: readonly MessageInfo[];
  /** Inbox items not delivered yet (queued prompts). */
  readonly pending: readonly InboxItem[];
  readonly info?: SessionInfo;
}

export const EMPTY_TIMELINE: TimelineState = { messages: [], pending: [] };

/** `SessionMessage.ID.fromEvent`: a message an event creates is named after the event. */
export function messageIDFromEvent(eventID: string | undefined): string {
  const id = eventID ?? `evt_${Date.now().toString(16)}${Math.random().toString(36).slice(2, 10)}`;
  return `msg_${id.startsWith("evt_") ? id.slice(4) : id}`;
}

/** The session an event is about, when it names one. */
export function eventSessionID(event: OpenCodeEvent): string | undefined {
  const data = event.data as Record<string, unknown> | undefined;
  if (!data || typeof data !== "object") return undefined;
  if (event.type === "experimental.job.updated") {
    const info = data.info as Record<string, unknown> | undefined;
    return typeof info?.sessionID === "string" ? info.sessionID : undefined;
  }
  if (typeof data.sessionID === "string") return data.sessionID;
  const form = data.form as Record<string, unknown> | undefined;
  return typeof form?.sessionID === "string" ? form.sessionID : undefined;
}

/** Session ids whose info a discovery event changes in place (no re-read needed). */
export const INFO_EVENTS = new Set([
  "session.renamed",
  "session.metadata.updated",
  "session.archived",
  "session.usage.updated",
  "session.agent.selected",
  "session.model.selected",
  "session.permissions",
  "session.revert.staged",
  "session.revert.cleared",
  "session.revert.committed",
]);
/** Events after which the app re-reads the session record. */
export const REREAD_EVENTS = new Set([
  "session.created",
  "session.unarchived",
  "session.moved",
  "session.forked",
  "session.viewed",
  "session.renamed",
  "session.execution.started",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  // An external model/agent switch is patched from the payload at once; the re-read still
  // runs, so a payload this build cannot use cannot stick.
  "session.model.selected",
  "session.agent.selected",
  // A committed revert re-reads the record even for a cached session with no open timeline
  // (its timeline, when live, re-reads the head page and inbox itself).
  "session.revert.committed",
]);

/**
 * Another client's switch is already in the event: show it at once, instead of leaving the
 * composer's last choice on screen until the re-read answers. The re-read still runs, so a
 * payload this build cannot use cannot stick (see patchExternalSelection).
 */
export function patchExternalSelection(info: SessionInfo, type: string, data: Record<string, any>): SessionInfo {
  if (type === "session.model.selected" && isRecord(data.model)) {
    const { providerID, id, variant } = data.model;
    if (typeof providerID === "string" && typeof id === "string") {
      return { ...info, model: { providerID, id, ...(typeof variant === "string" ? { variant } : {}) } };
    }
    return info;
  }
  if (type === "session.agent.selected" && typeof data.agent === "string") return { ...info, agent: data.agent };
  return info;
}

// ---- immutable helpers ----

function replaceAt<T>(list: readonly T[], index: number, value: T): T[] {
  const next = list.slice();
  next[index] = value;
  return next;
}

function indexOf(messages: readonly MessageInfo[], id: string): number {
  return messages.findLastIndex((message) => message.id === id);
}

function append(messages: readonly MessageInfo[], item: MessageInfo): readonly MessageInfo[] {
  return indexOf(messages, item.id) >= 0 ? messages : [...messages, item];
}

function upsert(messages: readonly MessageInfo[], item: MessageInfo): readonly MessageInfo[] {
  const at = indexOf(messages, item.id);
  return at < 0 ? [...messages, item] : replaceAt(messages, at, item);
}

function editAssistant(
  messages: readonly MessageInfo[],
  messageID: string,
  fn: (assistant: AssistantMessage) => AssistantMessage,
): readonly MessageInfo[] {
  const at = indexOf(messages, messageID);
  const item = messages[at];
  if (!item || item.type !== "assistant") return messages;
  const next = fn(item);
  return next === item ? messages : replaceAt(messages, at, next);
}

function editContent(
  assistant: AssistantMessage,
  find: (part: AssistantContent) => boolean,
  fn: (part: AssistantContent) => AssistantContent,
): AssistantMessage {
  const content = assistant.content;
  for (let i = content.length - 1; i >= 0; i--) {
    if (!find(content[i]!)) continue;
    const next = fn(content[i]!);
    return next === content[i] ? assistant : { ...assistant, content: replaceAt(content, i, next) };
  }
  return assistant;
}

/** The assistant message's last content part `find` matches, through `fn`. */
function editPart(
  messages: readonly MessageInfo[],
  messageID: string,
  find: (part: AssistantContent) => boolean,
  fn: (part: AssistantContent) => AssistantContent,
) {
  return editAssistant(messages, messageID, (assistant) => editContent(assistant, find, fn));
}

function activeAssistantIndex(messages: readonly MessageInfo[]): number {
  return messages.findLastIndex((item) => item.type === "assistant" && !item.time.completed);
}

function clearActiveRetry(messages: readonly MessageInfo[], completedAt?: number): readonly MessageInfo[] {
  const at = activeAssistantIndex(messages);
  if (at < 0) return messages;
  const current = messages[at] as AssistantMessage;
  if (current.retry === undefined && completedAt === undefined) return messages;
  const next: AssistantMessage = { ...current, retry: undefined };
  if (completedAt !== undefined) next.time = { ...current.time, completed: completedAt };
  return replaceAt(messages, at, next);
}

function withMessages(state: TimelineState, messages: readonly MessageInfo[]): TimelineState {
  return messages === state.messages ? state : { ...state, messages };
}

function withInfo(state: TimelineState, patch: Partial<SessionInfo> | ((info: SessionInfo) => SessionInfo)): TimelineState {
  if (!state.info) return state;
  const info = typeof patch === "function" ? patch(state.info) : { ...state.info, ...patch };
  return { ...state, info };
}

function inboxRow(item: InboxItem): MessageInfo | undefined {
  if (item.type === "user") return { id: item.id, type: "user", ...item.payload, time: { created: item.time.created } } as MessageInfo;
  if (item.type === "synthetic")
    return { id: item.id, type: "synthetic", ...item.payload, time: { created: item.time.created } } as MessageInfo;
  return undefined;
}

/** OpenCode's `admitLocal`: record a pending inbox item and show it as a message. */
export function admitInboxItem(state: TimelineState, item: InboxItem): TimelineState {
  const at = state.pending.findIndex((entry) => entry.id === item.id);
  const pending = at < 0 ? [...state.pending, item] : replaceAt(state.pending, at, item);
  const row = item.type === "compaction" ? undefined : inboxRow(item);
  return { ...state, pending, messages: row ? upsert(state.messages, row) : state.messages };
}

function removePending(state: TimelineState, inboxID: string): TimelineState {
  if (!state.pending.some((entry) => entry.id === inboxID)) return state;
  return { ...state, pending: state.pending.filter((entry) => entry.id !== inboxID) };
}

function tokensOf(data: Record<string, any>) {
  return data.tokens;
}

/**
 * Applies one event to a session's timeline. Events about other sessions, and events this
 * reducer does not know, return `state` unchanged (same object).
 */
export function applySessionEvent(state: TimelineState, event: OpenCodeEvent, sessionID: string): TimelineState {
  const data = (event.data ?? {}) as Record<string, any>;
  if (eventSessionID(event) !== sessionID) return state;
  const created = event.created ?? Date.now();
  const messages = state.messages;
  type Reasoning = Extract<AssistantContent, { type: "reasoning" }>;
  const onAssistant = (fn: (assistant: AssistantMessage) => AssistantMessage) =>
    withMessages(state, editAssistant(messages, data.assistantMessageID, fn));
  const onTool = (fn: (tool: AssistantTool) => AssistantTool) =>
    withMessages(state, editPart(messages, data.assistantMessageID, (part) => part.type === "tool" && part.id === data.id, (part) => fn(part as AssistantTool)));
  const onText = (fn: (text: string) => string) =>
    withMessages(state, editPart(messages, data.assistantMessageID, (part) => part.type === "text", (part) => ({ ...part, text: fn((part as { text: string }).text) }) as AssistantContent));
  const onReasoning = (fn: (part: Reasoning) => AssistantContent) =>
    withMessages(state, editPart(messages, data.assistantMessageID, (part) => part.type === "reasoning" && !part.time?.completed, (part) => fn(part as Reasoning)));
  /** Appends a row made from the event: its id, `fields`, then its time. */
  const note = (base: TimelineState, fields: Record<string, unknown>) =>
    withMessages(base, append(base.messages, { id: messageIDFromEvent(event.id), ...fields, time: { created } } as MessageInfo));
  /** A closed tool call: `state`, the executed flag and native fields merged, its completion time. */
  const closeTool = (tool: AssistantTool, toolState: AssistantTool["state"]): AssistantTool => ({
    ...tool,
    state: toolState,
    executed: data.executed || tool.executed === true,
    ...(data.native ? { native: { ...tool.native, ...data.native } } : {}),
    time: { ...tool.time, completed: created },
  });
  switch (event.type) {
    case "session.usage.updated":
      return withInfo(state, { cost: data.cost, tokens: data.tokens });
    case "session.agent.selected": {
      const previous = state.info?.agent;
      return note(withInfo(state, { agent: data.agent }), { type: "agent-switched", agent: data.agent, previous });
    }
    case "session.model.selected": {
      const previous = data.previous ?? state.info?.model;
      return note(withInfo(state, { model: data.model }), { type: "model-switched", model: data.model, previous });
    }
    case "session.renamed":
      return withInfo(state, { title: data.title });
    case "session.permissions":
      return withInfo(state, { permissions: data.permissions });
    case "session.metadata.updated":
      return withInfo(state, { metadata: data.metadata });
    case "session.archived":
      return withInfo(state, (info) => ({ ...info, time: { ...info.time, archived: created } }));
    case "session.unarchived":
      return withInfo(state, (info) => {
        const { archived: _archived, ...time } = info.time;
        return { ...info, time };
      });
    case "session.moved": {
      const current = state.info;
      if (!current) return state;
      const previous = { location: { ...current.location }, projectID: current.projectID, subpath: current.subpath };
      const next = withInfo(state, { location: data.location, projectID: data.projectID, subpath: data.subpath });
      return note(next, { type: "location-switched", location: data.location, projectID: data.projectID, subpath: data.subpath, previous });
    }
    case "session.inbox.delivered": {
      const admitted = state.pending.some((entry) => entry.id === data.inboxID);
      const next = removePending(state, data.inboxID);
      const at = indexOf(next.messages, data.inboxID);
      const existing = next.messages[at];
      if (!existing || !admitted) return next;
      const moved = { ...existing, time: { ...existing.time, created } } as MessageInfo;
      const list = next.messages.slice();
      list.splice(at, 1);
      list.push(moved);
      return { ...next, messages: list };
    }
    case "session.inbox.delivery.changed": {
      const at = state.pending.findIndex((entry) => entry.id === data.inboxID);
      if (at < 0) return state;
      return { ...state, pending: replaceAt(state.pending, at, { ...state.pending[at]!, delivery: data.delivery }) };
    }
    case "session.inbox.cancelled": {
      const next = removePending(state, data.inboxID);
      const at = indexOf(next.messages, data.inboxID);
      if (at < 0) return next;
      const list = next.messages.slice();
      list.splice(at, 1);
      return { ...next, messages: list };
    }
    case "session.inbox.enqueued": {
      if (!data.item) return state;
      const item = {
        id: data.inboxID,
        sessionID: data.sessionID,
        time: { created },
        ...data.item,
      } as InboxItem;
      return admitInboxItem(state, item);
    }
    case "session.instructions.updated": {
      if (data.text === undefined) return state;
      return note(state, {
        type: "system",
        text: data.text,
        description: `Instructions updated: ${Object.keys(data.delta ?? {}).join(", ")}`,
        metadata: event.metadata,
      });
    }
    case "session.synthetic":
      return note(state, { type: "synthetic", text: data.text, description: data.description, metadata: data.metadata });
    case "session.shell.started":
      return note(state, {
        type: "shell",
        shellID: data.shell.id,
        command: data.shell.command,
        status: data.shell.status,
        exit: data.shell.exit,
        metadata: data.shell.metadata?.background === true ? { ...event.metadata, background: true } : event.metadata,
      });
    case "session.shell.ended": {
      const at = messages.findLastIndex((item) => item.type === "shell" && item.shellID === data.shell.id);
      const item = messages[at];
      if (item?.type !== "shell") return state;
      const ended = { ...item, status: data.shell.status, exit: data.shell.exit, output: data.output, time: { ...item.time, completed: created } };
      return withMessages(state, replaceAt(messages, at, ended));
    }
    case "session.step.started": {
      const at = indexOf(messages, data.assistantMessageID);
      const existing = messages[at];
      if (existing?.type === "assistant") {
        const next: AssistantMessage = {
          ...existing,
          agent: data.agent,
          model: data.model,
          retry: undefined,
          error: undefined,
          finish: undefined,
          rawFinish: undefined,
          native: undefined,
          time: { created: data.started },
          ...(data.snapshot ? { snapshot: { ...existing.snapshot, start: data.snapshot } } : {}),
        };
        return withMessages(state, replaceAt(messages, at, next));
      }
      const closed = clearActiveRetry(messages, created);
      return withMessages(
        state,
        append(closed, {
          id: data.assistantMessageID,
          type: "assistant",
          agent: data.agent,
          model: data.model,
          metadata: event.metadata,
          content: [],
          snapshot: data.snapshot ? { start: data.snapshot } : undefined,
          time: { created: data.started },
        }),
      );
    }
    case "session.step.streamed":
      return onAssistant((a) => ({ ...a, time: { ...a.time, streamed: created } }));
    case "session.step.first-token":
      return onAssistant((a) => ({ ...a, time: { ...a.time, firstToken: created } }));
    case "session.step.ended":
      return onAssistant((a) => ({
        ...a,
        time: { ...a.time, completed: created },
        finish: data.finish,
        rawFinish: data.rawFinish,
        native: data.native,
        cost: data.cost,
        tokens: tokensOf(data),
        ...(data.snapshot ? { snapshot: { ...a.snapshot, end: data.snapshot } } : {}),
      }));
    case "session.step.failed":
      return onAssistant((a) => ({
        ...a,
        time: { ...a.time, completed: created },
        finish: data.finish ?? "error",
        rawFinish: data.rawFinish,
        native: data.native,
        error: data.error,
        retry: undefined,
        ...(data.cost !== undefined && data.tokens !== undefined ? { cost: data.cost, tokens: data.tokens } : {}),
      }));
    case "session.text.started":
      return onAssistant((a) => ({ ...a, content: [...a.content, { type: "text", text: "" }] }));
    case "session.text.delta":
      return onText((text) => text + data.delta);
    case "session.text.ended":
      return onText(() => data.text);
    case "session.tool.input.started": {
      const tool: AssistantTool = { type: "tool", id: data.id, name: data.name, time: { created }, state: { status: "streaming", input: "" } };
      return onAssistant((a) => ({ ...a, content: [...a.content, tool] }));
    }
    case "session.tool.input.delta":
      return onTool((tool) => (tool.state.status === "streaming" ? { ...tool, state: { status: "streaming", input: tool.state.input + data.delta } } : tool));
    case "session.tool.input.ended":
      return onTool((tool) => (tool.state.status === "streaming" ? { ...tool, state: { status: "streaming", input: data.text } } : tool));
    case "session.tool.called":
      return onTool((tool) => ({
        ...tool,
        time: { ...tool.time, ran: created },
        executed: data.executed,
        native: data.native,
        state: { status: "running", input: data.input, metadata: {} },
      }));
    case "session.tool.progress":
      return onTool((tool) => (tool.state.status === "running" ? { ...tool, state: { ...tool.state, metadata: data.metadata } } : tool));
    case "session.tool.success":
      return onTool((tool) => {
        if (tool.state.status !== "running") return tool;
        return closeTool(tool, { status: "completed", input: tool.state.input, metadata: data.metadata, content: [...(data.content ?? [])] });
      });
    case "session.tool.failed":
      return onTool((tool) => {
        if (tool.state.status !== "streaming" && tool.state.status !== "running") return tool;
        const input = typeof tool.state.input === "string" ? {} : tool.state.input;
        return closeTool(tool, { status: "error", error: data.error, input, metadata: data.metadata, content: data.content });
      });
    case "session.reasoning.started":
      return onAssistant((a) => ({ ...a, content: [...a.content, { type: "reasoning", text: "", native: data.native, time: { created } }] }));
    case "session.reasoning.delta":
      return onReasoning((part) => ({ ...part, text: part.text + data.delta }));
    case "session.reasoning.ended":
      return onReasoning((part) => ({
        ...part,
        text: data.text,
        time: { created: part.time?.created ?? created, completed: created },
        ...(data.native !== undefined ? { native: data.native } : {}),
      }));
    case "session.retry.scheduled":
      return onAssistant((a) => ({ ...a, retry: { attempt: data.attempt, at: data.at, error: data.error } }));
    case "session.compaction.started": {
      const next = data.inputID ? removePending(state, data.inputID) : state;
      return withMessages(
        next,
        append(next.messages, {
          id: data.inputID ?? messageIDFromEvent(event.id),
          type: "compaction",
          status: "running",
          reason: data.reason,
          summary: "",
          time: { created },
        }),
      );
    }
    case "session.execution.succeeded":
    case "session.execution.failed":
    case "session.execution.interrupted": {
      const cleared = clearActiveRetry(messages);
      if (event.type === "session.execution.interrupted" && data.reason === "shutdown")
        return withMessages(state, cleared);
      const outcome = event.type.slice("session.execution.".length);
      return note(withMessages(state, cleared), { type: "idle", outcome, ...(event.type === "session.execution.failed" ? { error: data.error } : {}) });
    }
    case "session.revert.staged":
      return withInfo(state, { revert: data.revert });
    case "session.revert.cleared":
      return withInfo(state, { revert: undefined });
    case "session.revert.committed":
      // Never applied to the replica here (OpenCode 2.5.1 needs a snapshot): the client
      // reducer's cut filtered pending by id comparison, and queued/
      // automation IDs do not sort in transcript order. The timeline re-reads the head page
      // and inbox and clears the stage in that same landing update, so the staged notice and
      // the not-yet-removed messages are never observed inconsistently.
      return state;
    case "session.compaction.delta": {
      const at = messages.findLastIndex((item) => item.type === "compaction" && item.status === "running");
      const item = messages[at];
      if (item?.type !== "compaction" || item.status !== "running") return state;
      return withMessages(state, replaceAt(messages, at, { ...item, summary: item.summary + data.text }));
    }
    case "session.compaction.ended": {
      const at = messages.findLastIndex((item) => item.type === "compaction" && item.status === "running");
      const current = messages[at];
      const completed = {
        status: "completed" as const,
        reason: data.reason,
        model: data.model,
        native: data.native,
        summary: data.text,
        cost: data.cost,
        tokens: data.tokens,
      };
      if (current?.type === "compaction")
        return withMessages(state, replaceAt(messages, at, { ...current, ...completed } as CompactionMessage));
      return note(state, { type: "compaction", ...completed });
    }
    case "session.compaction.failed": {
      const next = data.inputID ? removePending(state, data.inputID) : state;
      const at = next.messages.findLastIndex((item) => item.type === "compaction" && item.status === "running");
      const current = next.messages[at];
      const failed = {
        id: current?.id ?? data.inputID ?? messageIDFromEvent(event.id),
        type: "compaction",
        status: "failed",
        reason: data.reason,
        error: data.error,
        metadata: current?.type === "compaction" ? current.metadata : event.metadata,
        cost: data.cost,
        tokens: data.tokens,
        time: current?.type === "compaction" ? current.time : { created },
      } as CompactionMessage;
      if (current?.type === "compaction") return withMessages(next, replaceAt(next.messages, at, failed));
      return withMessages(next, append(next.messages, failed));
    }
  }
  return state;
}

/** Whether a tool call is still open: after an execution ends, re-read the messages then. */
export function hasOpenTools(messages: readonly MessageInfo[]): boolean {
  return messages.some(
    (item) =>
      item.type === "assistant" &&
      item.content.some((part) => part.type === "tool" && (part.state.status === "streaming" || part.state.status === "running")),
  );
}

/**
 * Replaces the newest messages with a freshly read latest page (oldest first), keeping older
 * loaded messages that come before it. Unchanged messages keep their identity. When the page's
 * first message is not loaded there is no place to cut at, so a loaded message is older when it
 * was created before that one: IDs do not sort in transcript order (queued prompts keep their
 * admission IDs, automation prompts are msg_aut_*). A page that holds none of the loaded messages
 * may not touch them at all (more arrived than it holds), so nothing older is kept: kept, the
 * ones between would be missing for good. They load again as older history.
 */
export function replaceLatest(current: readonly MessageInfo[], page: readonly MessageInfo[]): readonly MessageInfo[] {
  if (page.length === 0) return current.length === 0 ? current : [];
  const pageIDs = new Set(page.map((item) => item.id));
  const first = page[0]!;
  const anchor = current.findIndex((item) => item.id === first.id);
  const older =
    anchor >= 0
      ? current.slice(0, anchor).filter((item) => !pageIDs.has(item.id))
      : current.some((item) => pageIDs.has(item.id))
        ? current.filter((item) => !pageIDs.has(item.id) && item.time.created < first.time.created)
        : [];
  const byID = new Map(current.map((item) => [item.id, item] as const));
  const fresh = page.map((item) => {
    const existing = byID.get(item.id);
    return existing && JSON.stringify(existing) === JSON.stringify(item) ? existing : item;
  });
  const next = [...older, ...fresh];
  return next.length === current.length && next.every((item, index) => item === current[index]) ? current : next;
}

/** Puts an older page (oldest first) before the loaded messages, skipping ones already there. */
export function prependOlder(current: readonly MessageInfo[], page: readonly MessageInfo[]): readonly MessageInfo[] {
  const have = new Set(current.map((item) => item.id));
  const older = page.filter((item) => !have.has(item.id));
  return older.length ? [...older, ...current] : current;
}
