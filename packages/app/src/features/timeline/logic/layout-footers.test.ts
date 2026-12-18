// The layout rows of a chat keep the objects they had when only what is below them changes: a prompt that starts a
// new turn leaves the rows of the turns above it alone, so their footers (copy, fork, stats) are not built again.
import { expect, test } from "nsh/test";
import { createNativeHistoryStream } from "../../../core/model/history-placeholders";
import { olderPageMessages } from "../../session/dev/older-page-fixture";
import { createStreamLayout, type StreamLayoutItem } from "./layout";
import { createStreamPresentation } from "./stream-presentation";
import { WEB_STREAM_STRATEGY } from "./stream-strategy";
import { createStreamTurnTiming } from "./turn-time";

/** The stages a stream view runs, with the state it keeps between updates. */
function stages() {
  const chat = createNativeHistoryStream("ses_layout_footers");
  const present = createStreamPresentation();
  const deriveTiming = createStreamTurnTiming();
  const layout = createStreamLayout();
  return (messages: ReturnType<typeof olderPageMessages>) => {
    const snapshot = chat.update(messages);
    const presented = present({ tail: snapshot.items, head: snapshot.head, isTurnActive: snapshot.running });
    const timing = deriveTiming({ isTurnActive: snapshot.running, tail: presented.tail, head: presented.head }).byItemId;
    return layout({ strategy: WEB_STREAM_STRATEGY, isTurnActive: snapshot.running, history: presented.tail, liveHead: presented.head, timingByItemId: timing });
  };
}

test("a prompt that starts a turn leaves the layout rows of the turns above it as they were", () => {
  const all = olderPageMessages(Date.UTC(2026, 0, 1), 30, "runs");
  const run = stages();
  const settled = run(all);
  const rowsOf = (laid: ReturnType<typeof run>) => new Map([...laid.history, ...laid.liveHead].map((row) => [row.item.id, row]));
  const before = rowsOf(settled);
  const footers = [...before.values()].filter((row) => row.completedFooter !== null).length;
  expect(footers).toBeGreaterThan(10);
  const prompt = { id: "msg_zz_prompt", type: "user", text: "Next, please.", time: { created: all[all.length - 1]!.time.created + 60_000 } } as (typeof all)[number];
  const started = run([...all, prompt]);
  const after = rowsOf(started);
  const changed: StreamLayoutItem[] = [];
  for (const [id, row] of before) if (after.get(id) !== row) changed.push(row);
  // The last turn's rows change: its footer leaves the end of the list for its own row, and the prompt is their neighbor.
  expect(changed.length).toBeLessThanOrEqual(3);
});
