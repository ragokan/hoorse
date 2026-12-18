import { madeInFront } from "../../../core/model/prepend";
import { isTurnTrigger, isTurnBoundary } from "./turn-membership";
import type { ToolCallDetail } from "../../../core/index";
import { genuiBuild } from "./genui-registry";
import { isQuestionCard } from "./question-model";
import {
  isAgentMessageRow,
  type AgentMessageRowItem,
  type StreamItem,
  type ToolCallItem,
  type ThoughtItem,
} from "./stream-types";

export interface ToolCallDescriptor {
  detail: ToolCallDetail;
  name: string;
  status: "executing" | "running" | "completed" | "failed" | "canceled";
  error: unknown;
  metadata?: Record<string, unknown>;
}

/** What a collapsed group can hold: the work an agent did, and the messages other agents sent it. */
export type GroupableItem = ToolCallItem | ThoughtItem | AgentMessageRowItem;

export interface ToolCallRun {
  id: string;
  calls: readonly GroupableItem[];
  latest: GroupableItem;
  isSealed: boolean;
}

export interface GroupedHistory<TGroup> {
  tail: StreamItem[];
  groupsByHostId: Map<string, TGroup>;
  pendingCalls: readonly GroupableItem[];
}

export interface GroupedToolCalls<TGroup> {
  tail: StreamItem[];
  head: StreamItem[];
  groupsByHostId: ToolCallGroupLookup<TGroup>;
  historyGroupUpdatesByHostId: ToolCallGroupLookup<TGroup>;
}

interface ToolCallGroupLookup<TGroup> {
  readonly size: number;
  get(id: string): TGroup | undefined;
  has(id: string): boolean;
}

const EMPTY_GROUPS = new Map<string, never>();

export function describeToolCall(item: ToolCallItem): ToolCallDescriptor {
  if (item.payload.source === "agent") {
    const { data } = item.payload;
    return {
      detail: data.detail,
      name: data.name,
      status: data.status,
      error: data.error,
      metadata: data.metadata,
    };
  }

  const { data } = item.payload;
  return {
    detail: {
      type: "unknown",
      input: data.arguments ?? null,
      output: data.result ?? null,
    },
    name: data.toolName,
    status: data.status,
    error: data.error,
  };
}

function isGroupable(item: StreamItem): item is GroupableItem {
  if (isAgentMessageRow(item)) return true;
  // Reasoning stays closed (Always expand reasoning is off), so every thought groups with the tool calls.
  if (item.kind === "thought") return true;
  if (item.kind !== "tool_call" || isTurnTrigger(item)) {
    return false;
  }
  if (isQuestionCard(item)) return false;
  // Trustme's GenUI cards always show on their own, never folded into a tool-call group.
  if (genuiBuild()?.isTool(describeToolCall(item).name)) return false;
  // A needs_user call is its own block, never folded into a tool call group.
  if (item.kind === "tool_call" && describeToolCall(item).name.trim().toLowerCase() === "needs_user") return false;
  return true;
}

function createRun(calls: readonly GroupableItem[], isSealed: boolean): ToolCallRun {
  const first = calls[0];
  const latest = calls.at(-1);
  if (!first || !latest) {
    throw new Error("Cannot group an empty tool call run");
  }
  return { id: first.id, calls, latest, isSealed };
}

/**
 * The row that stands for a group takes the latest call's shape, so it spaces and renders like a
 * tool row. Messages from agents are rows of their own kind, so a group holding other work is
 * shaped by that, and a group of only messages by its latest.
 */
function createHost(run: ToolCallRun): GroupableItem {
  if (run.calls.length === 1) {
    return run.latest;
  }
  const shape = run.calls.findLast((call) => !isAgentMessageRow(call)) ?? run.latest;
  return { ...shape, id: run.id };
}

/** Whether the item is still working, which only a tool call or a thought can be. */
export function isRunning(call: GroupableItem): boolean {
  if (call.kind === "user_message") return false;
  if (call.kind === "thought") return call.status !== "ready";
  const status = describeToolCall(call).status;
  return status === "running" || status === "executing";
}

/**
 * A multi-call run's host row and group from the last pass, by the run's first call. A page of older history leaves
 * every run it does not touch with the same calls, so those keep their host and group (and with them the rows built
 * from them) instead of being rebuilt with the whole history.
 */
export type ToolCallRunMemo<TGroup> = Map<string, { calls: readonly GroupableItem[]; host: GroupableItem; group: TGroup }>;

function appendRun<TGroup>(input: {
  calls: readonly GroupableItem[];
  isSealed: boolean;
  output: StreamItem[];
  groups: Map<string, TGroup>;
  buildGroup: (run: ToolCallRun) => TGroup;
  previous?: ToolCallRunMemo<TGroup>;
  memo?: ToolCallRunMemo<TGroup>;
}): void {
  if (input.calls.length === 0) {
    return;
  }
  const kept = input.previous?.get(input.calls[0]!.id);
  if (kept && kept.calls.length === input.calls.length && kept.calls.every((call, index) => call === input.calls[index])) {
    input.output.push(kept.host);
    input.groups.set(kept.host.id, kept.group);
    input.memo!.set(kept.host.id, kept);
    return;
  }
  const run = createRun(input.calls, input.isSealed);
  const host = createHost(run);
  input.output.push(host);
  if (run.calls.length > 1) {
    const group = input.buildGroup(run);
    input.groups.set(host.id, group);
    input.memo?.set(host.id, { calls: input.calls, host, group });
  }
}

/** Test hook: rows put through the grouping of runs. */
export const groupingWork = { rows: 0 };

/** The runs of calls in a list of rows, one row at a time: a run is closed by the first row that does not continue it. */
function startRuns<TGroup>(input: {
  buildGroup: (run: ToolCallRun) => TGroup;
  previous?: ToolCallRunMemo<TGroup>;
  memo?: ToolCallRunMemo<TGroup>;
}) {
  const output: StreamItem[] = [];
  const groups = new Map<string, TGroup>();
  let pending: GroupableItem[] = [];
  const closeRun = () =>
    appendRun({ calls: pending, isSealed: true, output, groups, buildGroup: input.buildGroup, previous: input.previous, memo: input.memo });
  return {
    output,
    groups,
    pending: () => pending,
    continuesRun: (item: StreamItem) => isGroupable(item) && !isTurnBoundary(pending.at(-1) ?? null, item),
    add(item: StreamItem) {
      groupingWork.rows += 1;
      if (isGroupable(item) && !isTurnBoundary(pending.at(-1) ?? null, item)) {
        pending.push(item);
        return;
      }
      closeRun();
      pending = [];
      if (isGroupable(item)) pending.push(item);
      else output.push(item);
    },
    end: closeRun,
  };
}

export function prepareGroupedHistory<TGroup>(input: {
  tail: StreamItem[];
  buildGroup: (run: ToolCallRun) => TGroup;
  /** Kept between passes by the caller: read for the runs that did not change, then rewritten for this pass. */
  memo?: ToolCallRunMemo<TGroup>;
}): GroupedHistory<TGroup> {
  const previous = input.memo && new Map(input.memo);
  input.memo?.clear();
  const runs = startRuns({ buildGroup: input.buildGroup, previous, memo: input.memo });
  for (const item of input.tail) runs.add(item);
  runs.end();
  return {
    tail: runs.groups.size > 0 ? runs.output : input.tail,
    groupsByHostId: runs.groups,
    pendingCalls: runs.pending(),
  };
}

/**
 * `prepareGroupedHistory` of `tail` when it differs from `previous` (the list `history` was made from) only at the start: the
 * first `nextFront` rows of `tail` stand where the first `previousFront` of `previous` stood. The start is grouped again,
 * through the run that crosses into the rows both lists share, up to the first place where a run ends in both lists. The
 * rest of `history` stays as it was. `front` is what the start made, `dropped` what it replaced. Undefined when no run ends
 * in both lists: group the whole list.
 */
export function prepareGroupedHistoryInFront<TGroup extends { run: ToolCallRun }>(input: {
  tail: StreamItem[];
  nextFront: number;
  previous: StreamItem[];
  previousFront: number;
  history: GroupedHistory<TGroup>;
  buildGroup: (run: ToolCallRun) => TGroup;
  memo: ToolCallRunMemo<TGroup>;
}): (GroupedHistory<TGroup> & { front: StreamItem[]; dropped: StreamItem[] }) | undefined {
  const { tail, nextFront, previous, previousFront, history, memo } = input;
  // The runs of the shared rows are not new: the memo is read for them before it is written for the start.
  const runs = startRuns({ buildGroup: input.buildGroup, previous: memo, memo });
  for (let index = 0; index < nextFront; index++) runs.add(tail[index]!);
  const entries = history.tail;
  const rowsOf = (entry: StreamItem) => history.groupsByHostId.get(entry.id)?.run.calls.length ?? 1;
  // `entry` is the first entry of `history` that starts at `row` or later (the old rows before `row` are the entries before it).
  let entry = 0;
  let row = 0;
  for (let taken = 0; ; taken++) {
    const at = previousFront + taken;
    if (at === previous.length) return undefined;
    while (row < at) row += rowsOf(entries[entry++]!);
    const next = tail[nextFront + taken]!;
    if (row === at && !(runs.pending().length > 0 && runs.continuesRun(next))) break;
    runs.add(next);
  }
  runs.end();
  const front = runs.output;
  const dropped = entries.slice(0, entry);
  const groups = runs.groups;
  const dropping = new Set(dropped.map((item) => item.id));
  for (const [id, group] of history.groupsByHostId) if (!dropping.has(id)) groups.set(id, group);
  for (const id of dropping) if (!groups.has(id)) memo.delete(id);
  const output = madeInFront(front.concat(entries.slice(entry)), entries, entry, front.length);
  return {
    tail: groups.size > 0 ? output : tail,
    groupsByHostId: groups,
    pendingCalls: history.pendingCalls,
    front,
    dropped,
  };
}

export function groupLiveToolCalls<TGroup>(input: {
  history: GroupedHistory<TGroup>;
  head: StreamItem[];
  isTurnActive: boolean;
  buildGroup: (run: ToolCallRun) => TGroup;
}): GroupedToolCalls<TGroup> {
  const head: StreamItem[] = [];
  const liveGroups = new Map<string, TGroup>();
  let pending = [...input.history.pendingCalls];
  let hostPlacement: "history" | "head" | null = pending.length > 0 ? "history" : null;
  let pendingIncludesHead = false;

  const flush = (isSealed: boolean) => {
    if (pending.length === 0) {
      return;
    }
    const run = createRun(pending, isSealed);
    if (hostPlacement === "head") {
      head.push(createHost(run));
    }
    const needsLiveGroup = hostPlacement === "head" || pendingIncludesHead || !isSealed;
    if (run.calls.length > 1 && needsLiveGroup) {
      liveGroups.set(run.id, input.buildGroup(run));
    }
    pending = [];
    hostPlacement = null;
    pendingIncludesHead = false;
  };

  for (const item of input.head) {
    if (isTurnBoundary(pending.at(-1) ?? null, item)) flush(true);
    if (isGroupable(item)) {
      if (pending.length === 0) {
        hostPlacement = "head";
      }
      pending.push(item);
      pendingIncludesHead = true;
      continue;
    }
    flush(true);
    head.push(item);
  }
  // Tool calls live in retained tail rather than the streaming head. The agent
  // lifecycle snapshot can still be idle while a newly received tool call is
  // already running, so its direct timeline status is the authoritative start
  // signal. The lifecycle state continues to keep completed calls live between
  // sequential tool updates.
  const trailingRunIsActive = input.isTurnActive || pending.some(isRunning);
  flush(!trailingRunIsActive);

  if (liveGroups.size === 0) {
    return {
      tail: input.history.tail,
      head: input.head,
      groupsByHostId: input.history.groupsByHostId,
      historyGroupUpdatesByHostId: EMPTY_GROUPS,
    };
  }
  const groupsByHostId = new Map(input.history.groupsByHostId);
  let historyGroupUpdatesByHostId: Map<string, TGroup> | null = null;
  for (const [id, group] of liveGroups) {
    groupsByHostId.set(id, group);
    const isHistoryHost =
      input.history.groupsByHostId.has(id) || input.history.pendingCalls[0]?.id === id;
    if (isHistoryHost) {
      historyGroupUpdatesByHostId ??= new Map();
      historyGroupUpdatesByHostId.set(id, group);
    }
  }
  return {
    tail: input.history.tail,
    head,
    groupsByHostId,
    historyGroupUpdatesByHostId: historyGroupUpdatesByHostId ?? EMPTY_GROUPS,
  };
}
