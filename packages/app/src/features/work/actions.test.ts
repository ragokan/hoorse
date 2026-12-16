// The Work card's need jumps reach the timeline's registries: a dock need scrolls the card's own stream to
// its end, a message need jumps the stream to the message and its tool call.
//   nsh test src/features/work/actions.test.ts
import { expect, test } from "nsh/test";
import { registerStreamEnd, registerStreamJumper } from "../timeline/jump";
import { jumpToNeed } from "./actions";
import type { Need } from "./needs";

const need = (jump: Need["jump"]): Need => ({ key: "need_k", kind: "needs_user", sessionID: "ses_a", title: "Pick one", since: 0, jump });

test("a dock need scrolls the card's own session to its end and no other", () => {
  let own = 0;
  let other = 0;
  const offOwn = registerStreamEnd({ hostId: "h", sessionId: "ses_a" }, () => {
    own++;
  });
  const offOther = registerStreamEnd({ hostId: "h", sessionId: "ses_b" }, () => {
    other++;
  });
  try {
    jumpToNeed("h", "ses_a", need({ kind: "dock" }));
    expect([own, other]).toEqual([1, 0]);
  } finally {
    offOwn();
    offOther();
  }
});

test("a message need of the card's session jumps its stream to the message and the call", async () => {
  const jumps: [string, string | undefined][] = [];
  const off = registerStreamJumper({ hostId: "h", sessionId: "ses_a" }, async (messageID, callID) => {
    jumps.push([messageID, callID]);
    return true;
  });
  try {
    jumpToNeed("h", "ses_a", need({ kind: "message", sessionID: "ses_a", messageID: "msg_1", callID: "call_1" }));
    await Promise.resolve();
    expect(jumps).toEqual([["msg_1", "call_1"]]);
  } finally {
    off();
  }
});
