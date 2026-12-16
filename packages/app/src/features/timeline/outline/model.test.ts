// resolveActivePromptID: the rail's current prompt, found in transcript order. Message ids do not sort in
// transcript order: an automation prompt is `msg_aut_*`, which sorts after every `msg_2…` id, so an id-order
// scan stops at it and pins the tick to the prompt before it for the rest of the chat.
import { describe, expect, test } from "nsh/test";
import { resolveActivePromptID, type ChatPrompt } from "./model";

const prompts = (ids: string[]): ChatPrompt[] =>
  ids.map((messageID) => ({ messageID, timestamp: "2026-01-01T00:00:00.000Z", preview: messageID }));

// A session shaped like a real one: ordinary prompts, an automation prompt, then more ordinary prompts, each
// followed by a reply. `msg_aut_…` sorts after `msg_2…` as a string.
const TRANSCRIPT = [
  "msg_2001", "msg_2002", // prompt 1, reply
  "msg_2003", "msg_2004", // prompt 2, reply
  "msg_aut_2005_1", "msg_2006", // the automation prompt, reply
  "msg_2007", "msg_2008", // prompt 4, reply
  "msg_2009", "msg_2010", // prompt 5, reply
];
const PROMPTS = prompts(["msg_2001", "msg_2003", "msg_aut_2005_1", "msg_2007", "msg_2009"]);

describe("resolveActivePromptID", () => {
  test("no anchor, no prompt", () => {
    expect(resolveActivePromptID(PROMPTS, null, TRANSCRIPT)).toBeNull();
  });

  test("a message after an automation prompt marks its own turn's prompt, not the one before the automation", () => {
    expect(resolveActivePromptID(PROMPTS, "msg_2008", TRANSCRIPT)).toBe("msg_2007");
    expect(resolveActivePromptID(PROMPTS, "msg_2010", TRANSCRIPT)).toBe("msg_2009");
    expect(resolveActivePromptID(PROMPTS, "msg_2007", TRANSCRIPT)).toBe("msg_2007");
  });

  test("the automation prompt and its reply mark the automation prompt", () => {
    expect(resolveActivePromptID(PROMPTS, "msg_aut_2005_1", TRANSCRIPT)).toBe("msg_aut_2005_1");
    expect(resolveActivePromptID(PROMPTS, "msg_2006", TRANSCRIPT)).toBe("msg_aut_2005_1");
  });

  test("messages before the automation prompt keep marking their prompts", () => {
    expect(resolveActivePromptID(PROMPTS, "msg_2002", TRANSCRIPT)).toBe("msg_2001");
    expect(resolveActivePromptID(PROMPTS, "msg_2004", TRANSCRIPT)).toBe("msg_2003");
  });

  test("every message of the transcript marks the nearest prompt at or before it", () => {
    const expected = ["msg_2001", "msg_2001", "msg_2003", "msg_2003", "msg_aut_2005_1", "msg_aut_2005_1", "msg_2007", "msg_2007", "msg_2009", "msg_2009"];
    expect(TRANSCRIPT.map((id) => resolveActivePromptID(PROMPTS, id, TRANSCRIPT))).toEqual(expected);
  });

  // The loaded history is the transcript's tail: the prompts before it are in the index, not in the transcript.
  test("a turn whose prompt is not loaded marks the newest prompt that is not loaded", () => {
    const tail = TRANSCRIPT.slice(3);
    expect(resolveActivePromptID(PROMPTS, "msg_2004", tail)).toBe("msg_2003");
    expect(resolveActivePromptID(PROMPTS, "msg_aut_2005_1", tail)).toBe("msg_aut_2005_1");
    expect(resolveActivePromptID(PROMPTS, "msg_2006", tail)).toBe("msg_aut_2005_1");
  });

  test("a turn before every prompt of the index marks nothing", () => {
    expect(resolveActivePromptID(PROMPTS.slice(2), "msg_2002", TRANSCRIPT.slice(1))).toBeNull();
  });

  // Without the transcript (it is not loaded yet, or the anchor is a row the transcript does not list), ids still order the prompts.
  test("an anchor outside the transcript falls back to id order", () => {
    const ordinary = prompts(["msg_2001", "msg_2003", "msg_2007"]);
    expect(resolveActivePromptID(ordinary, "msg_2004")).toBe("msg_2003");
    expect(resolveActivePromptID(ordinary, "msg_2000")).toBeNull();
    expect(resolveActivePromptID(ordinary, "msg_2009", [])).toBe("msg_2007");
  });
});
