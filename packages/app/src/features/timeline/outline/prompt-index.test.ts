// visiblePromptIndex: a staged revert hides prompts from the boundary's place in the transcript
// (OpenCode 2.5.1 #68219). IDs do not sort in transcript order: a queued prompt keeps its admission
// ID and can sort before a reply delivered ahead of it, so ID order alone would hide that reply too.
import { describe, expect, test } from "nsh/test";
import type { ChatPromptIndex } from "./model";
import { visiblePromptIndex } from "./prompt-index";

const index = (ids: string[]): ChatPromptIndex => ({
  epoch: "e",
  prompts: ids.map((messageID) => ({ messageID, timestamp: "2026-01-01T00:00:00.000Z", preview: messageID })),
});
const ids = (value: ChatPromptIndex | null) => value?.prompts.map((prompt) => prompt.messageID);

describe("visiblePromptIndex", () => {
  test("a staged revert at a queued prompt keeps the reply delivered before it", () => {
    const value = visiblePromptIndex(index(["msg_1", "msg_2", "msg_4", "msg_3", "msg_5"]), [], { messageID: "msg_3" });
    expect(ids(value)).toEqual(["msg_1", "msg_2", "msg_4"]);
  });

  test("a staged revert past an automation prompt cuts at the boundary", () => {
    const value = visiblePromptIndex(index(["msg_001", "msg_aut_1_1", "msg_003", "msg_004"]), [], { messageID: "msg_004" });
    expect(ids(value)).toEqual(["msg_001", "msg_aut_1_1", "msg_003"]);
  });

  // The boundary can be a reply, not a prompt. The
  // queued prompt msg_0003 was admitted earlier (lower ID) but sits after the reply in the
  // transcript, so an ID-order cut would keep it; the transcript cut hides it.
  test("a staged revert at an assistant boundary cuts at its place in the transcript", () => {
    const transcript = ["msg_0001", "msg_0002", "msg_0004", "msg_0003", "msg_0005"];
    const value = visiblePromptIndex(index(["msg_0001", "msg_0003"]), [], { messageID: "msg_0004" }, transcript);
    expect(ids(value)).toEqual(["msg_0001"]);
  });

  test("a prompt the transcript has not loaded sits before a loaded boundary", () => {
    const transcript = ["msg_0001", "msg_0002", "msg_0004"];
    const value = visiblePromptIndex(index(["msg_0000", "msg_0001"]), [], { messageID: "msg_0004" }, transcript);
    expect(ids(value)).toEqual(["msg_0000", "msg_0001"]);
  });

  test("a boundary outside the index falls back to ID order", () => {
    const value = visiblePromptIndex(index(["msg_1", "msg_2", "msg_4", "msg_3", "msg_5"]), [], { messageID: "msg_25" });
    expect(ids(value)).toEqual(["msg_1", "msg_2"]);
  });
});
