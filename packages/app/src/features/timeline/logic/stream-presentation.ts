import { frontChange, madeInFront } from "../../../core/model/prepend";
import { agentMessageEvent } from "./agent-message-contract";
import { prepareToolCallHistory, prepareToolCallHistoryInFront, projectToolCallHistory, type PreparedToolCallHistory, type ToolCallDetailProjection, type ToolCallHistoryMemo } from "./projection";
import type { StreamItem } from "./stream-types";
import type { ReadingRowReplacements } from "./reading-anchor";

interface PresentationInput {
  tail: StreamItem[];
  head: StreamItem[];
  isTurnActive: boolean;
}

export interface StreamPresentation extends ToolCallDetailProjection {
  readingRowReplacements: ReadingRowReplacements;
}

function groupedRowHosts(
  rows: readonly StreamItem[],
  groups: ToolCallDetailProjection["groupsByHostId"],
): ReadonlyMap<string, string> {
  const hosts = new Map<string, string>();
  for (const row of rows) {
    const group = groups.get(row.id);
    if (!group) continue;
    for (const call of group.run.calls) {
      if (call.id !== row.id) hosts.set(call.id, row.id);
    }
  }
  return hosts;
}

/**
 * Which row a call shows under (`call id → host id`), kept in layers: a history grouped again at its start adds a layer of what
 * its start changed instead of copying every call, and the layers become one again now and then.
 */
interface HostIndex {
  added: ReadonlyMap<string, string>;
  removed: ReadonlySet<string>;
  parent: HostIndex | undefined;
  depth: number;
}

const MAX_HOST_LAYERS = 16;

function hostOf(index: HostIndex, id: string): string | undefined {
  for (let layer: HostIndex | undefined = index; layer; layer = layer.parent) {
    const host = layer.added.get(id);
    if (host !== undefined) return host;
    if (layer.removed.has(id)) return undefined;
  }
  return undefined;
}

function flattenHosts(index: HostIndex): HostIndex {
  const layers: HostIndex[] = [];
  for (let layer: HostIndex | undefined = index; layer; layer = layer.parent) layers.push(layer);
  const added = new Map<string, string>();
  for (let at = layers.length - 1; at >= 0; at--) {
    for (const id of layers[at]!.removed) added.delete(id);
    for (const [id, host] of layers[at]!.added) added.set(id, host);
  }
  return { added, removed: new Set(), parent: undefined, depth: 0 };
}

/** The hosts of a history grouped again at its start: the calls of the groups it dropped leave, those of the ones it made come. */
function hostsInFront(
  index: HostIndex,
  groups: ToolCallDetailProjection["groupsByHostId"],
  grouped: { front: readonly StreamItem[]; dropped: readonly StreamItem[]; groupsByHostId: ToolCallDetailProjection["groupsByHostId"] },
): HostIndex {
  const added = new Map<string, string>();
  const removed = new Set<string>();
  for (const row of grouped.dropped) {
    const group = groups.get(row.id);
    if (group) for (const call of group.run.calls) if (call.id !== row.id) removed.add(call.id);
  }
  for (const row of grouped.front) {
    const group = grouped.groupsByHostId.get(row.id);
    if (group) for (const call of group.run.calls) if (call.id !== row.id) added.set(call.id, row.id);
  }
  const layer: HostIndex = { added, removed, parent: index, depth: index.depth + 1 };
  return layer.depth < MAX_HOST_LAYERS ? layer : flattenHosts(layer);
}

// Count raw parts before hiding empty disclosures. Cache retained rows independently from the
// live head; only empty thought hosts need their group checked when that head changes.
function createThoughtVisibility() {
  let source: StreamItem[] | undefined;
  let visible: StreamItem[] = [];
  let emptyHosts: [string, ReturnType<ToolCallDetailProjection["groupsByHostId"]["get"]>][] = [];
  return (rows: StreamItem[], groups: ToolCallDetailProjection["groupsByHostId"]) => {
    if (source === rows && emptyHosts.every(([id, group]) => groups.get(id) === group))
      return visible;
    source = rows;
    emptyHosts = [];
    const next = rows.filter((item) => {
      if (item.kind !== "thought" || item.text.trim()) return true;
      const group = groups.get(item.id);
      emptyHosts.push([item.id, group]);
      return (
        group?.run.calls.some((call) => call.kind !== "thought" || !!call.text.trim()) ?? false
      );
    });
    if (next.length === rows.length) visible = rows;
    else if (next.length !== visible.length || next.some((item, index) => item !== visible[index]))
      visible = next;
    return visible;
  };
}

export function createStreamPresentation() {
  const visibleTail = createThoughtVisibility();
  const visibleHead = createThoughtVisibility();

  let historySource: StreamItem[] | undefined;
  let historyRows: StreamItem[] = [];
  let preparedTail: StreamItem[] | undefined;
  let preparedHistory: PreparedToolCallHistory = prepareToolCallHistory([]);
  // A page of older history regroups the whole retained history; the runs it did not touch keep their host and group.
  const runMemo: ToolCallHistoryMemo = new Map();
  let historyGroupHosts: HostIndex = { added: new Map(), removed: new Set(), parent: undefined, depth: 0 };

  // A tail update hands over every row again, so the presented rows are kept by the identity of
  // what they were built from. Unchanged ones keep theirs, and so keep their memo.
  const agentRowCache = new WeakMap<StreamItem, StreamItem>();

  /** An agent's message shows as a row, not a bubble: its text and sender, with its group or note. */
  function presentRow(item: StreamItem): StreamItem {
    if (item.kind !== "tool_call" || item.payload.source !== "agent") return item;
    const message = item.payload.data.agentMessage;
    if (!message) return item;
    let row = agentRowCache.get(item);
    if (!row) {
      const group = message.group ? { finishGroup: message.group } : {};
      const note = message.note ? { agentNote: message.note } : {};
      row = {
        kind: "user_message",
        id: item.id,
        turnId: item.turnId,
        messageId: item.messageId,
        timestamp: item.timestamp,
        text: message.text,
        sender: message.sender,
        agentEvent: agentMessageEvent(message),
        ...group,
        ...note,
      };
      agentRowCache.set(item, row);
    }
    return row;
  }

  return (input: PresentationInput): StreamPresentation => {
    // Retained history is not reprojected or regrouped on each live text update.
    // A page of older history changes the start of the list: only the start is presented and grouped again.
    let rowsBefore: StreamItem[] = [];
    let front: ReturnType<typeof frontChange>;
    if (historySource !== input.tail) {
      rowsBefore = historyRows;
      front = historySource ? frontChange(historySource, input.tail) : undefined;
      historyRows = front
        ? madeInFront(
            input.tail.slice(0, front.nextFront).map(presentRow).concat(rowsBefore.slice(front.previousFront)),
            rowsBefore,
            front.previousFront,
            front.nextFront,
          )
        : input.tail.map(presentRow);
      historySource = input.tail;
    }
    const head = input.head.map(presentRow);
    if (preparedTail !== historyRows) {
      const grouped =
        front && preparedTail === rowsBefore
          ? prepareToolCallHistoryInFront({ tail: historyRows, previous: rowsBefore, ...front, history: preparedHistory, memo: runMemo })
          : undefined;
      if (grouped) {
        historyGroupHosts = hostsInFront(historyGroupHosts, preparedHistory.groupsByHostId, grouped);
        preparedHistory = grouped;
      } else {
        preparedHistory = prepareToolCallHistory(historyRows, runMemo);
        historyGroupHosts = { added: groupedRowHosts(preparedHistory.tail, preparedHistory.groupsByHostId), removed: new Set(), parent: undefined, depth: 0 };
      }
      preparedTail = historyRows;
    }
    const projection = projectToolCallHistory({ head, preparedHistory, isTurnActive: input.isTurnActive });
    // Only the trailing retained group can absorb head rows. Reuse the retained
    // index across streaming updates rather than walking the full history again.
    const last = projection.tail.at(-1);
    const liveGroupHosts = groupedRowHosts(
      last ? [last, ...projection.head] : projection.head,
      projection.groupsByHostId,
    );
    const retainedGroupHosts = historyGroupHosts;
    return {
      ...projection,
      tail: visibleTail(projection.tail, projection.groupsByHostId),
      head: visibleHead(projection.head, projection.groupsByHostId),
      readingRowReplacements: {
        get(id) {
          const groupHost = liveGroupHosts.get(id) ?? hostOf(retainedGroupHosts, id) ?? id;
          return groupHost === id ? undefined : groupHost;
        },
      },
    };
  };
}
