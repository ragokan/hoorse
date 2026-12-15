import { agentMessageEvent } from "./agent-message-contract";
import { prepareToolCallHistory, projectToolCallHistory, type PreparedToolCallHistory, type ToolCallDetailProjection } from "./projection";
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
  let historyGroupHosts: ReadonlyMap<string, string> = new Map();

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
    if (historySource !== input.tail) {
      historyRows = input.tail.map(presentRow);
      historySource = input.tail;
    }
    const head = input.head.map(presentRow);
    if (preparedTail !== historyRows) {
      preparedHistory = prepareToolCallHistory(historyRows);
      historyGroupHosts = groupedRowHosts(preparedHistory.tail, preparedHistory.groupsByHostId);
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
          const groupHost = liveGroupHosts.get(id) ?? retainedGroupHosts.get(id) ?? id;
          return groupHost === id ? undefined : groupHost;
        },
      },
    };
  };
}
