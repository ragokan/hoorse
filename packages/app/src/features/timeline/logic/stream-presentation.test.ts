import { expect, test } from "nsh/test";
import type { StreamItem } from "./stream-types";
import { createStreamPresentation } from "./stream-presentation";

const at = new Date(0);
const tool = (id: string) =>
  ({ kind: "tool_call", id, timestamp: at, payload: { source: "agent", data: { callId: id, name: "bash", status: "completed", error: undefined, detail: { type: "shell", command: "ls" } } } }) as StreamItem;
const reply = (id: string) => ({ kind: "assistant_message", id, text: id, timestamp: at }) as StreamItem;
const user = (id: string) => ({ kind: "user_message", id, text: id, timestamp: at }) as StreamItem;

// Which row a call shows under. A page of older history, or a rewrite of the start, regroups only the start, and the
// answer for every call must still be the one a fresh pass would give, however many such passes came before.
test("a call whose group the start dropped is no longer shown under it, and many rewrites of the start keep every answer", () => {
  // Two groups the rewrites never touch: t4+t5 (retained history) and t7+t8 (the last row, which the live index covers).
  const shared = [user("u"), reply("r"), tool("t4"), tool("t5"), user("u2"), reply("r2"), tool("t7"), tool("t8")];
  const present = createStreamPresentation();
  const hostOf = (presented: ReturnType<typeof present>, id: string) => presented.readingRowReplacements.get(id);
  let presented = present({ tail: [tool("t1"), tool("t2"), tool("t3"), ...shared], head: [], isTurnActive: false });
  expect([hostOf(presented, "t2"), hostOf(presented, "t3"), hostOf(presented, "t5"), hostOf(presented, "t8")]).toEqual(["t1", "t1", "t4", "t7"]);
  presented = present({ tail: [reply("r0"), ...shared], head: [], isTurnActive: false });
  expect([hostOf(presented, "t1"), hostOf(presented, "t2"), hostOf(presented, "t3"), hostOf(presented, "t5"), hostOf(presented, "t8")]).toEqual([undefined, undefined, undefined, "t4", "t7"]);

  // Twenty more rewrites (the host index folds its layers after sixteen): an odd one puts a group of two calls at the start,
  // an even one a reply; only the latest group's second call shows under a host.
  const seen: string[] = [];
  for (let pass = 1; pass <= 20; pass++) {
    const front = pass % 2 === 1 ? [tool(`a${pass}`), tool(`b${pass}`)] : [reply(`x${pass}`)];
    for (const row of front) seen.push(row.id);
    presented = present({ tail: [...front, ...shared], head: [], isTurnActive: false });
    for (const id of seen) expect([pass, id, hostOf(presented, id)]).toEqual([pass, id, id === `b${pass}` ? `a${pass}` : undefined]);
    expect([hostOf(presented, "t5"), hostOf(presented, "t8")]).toEqual(["t4", "t7"]);
  }
});
