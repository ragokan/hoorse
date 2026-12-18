// resolveActivePromptID: the rail's current prompt, found in transcript order. Message ids do not sort in
// transcript order: an automation prompt is `msg_aut_*`, which sorts after every `msg_2…` id, so an id-order
// scan stops at it and pins the tick to the prompt before it for the rest of the chat.
// createChatOutlineHoverIntent: the rail opens 150 ms after the pointer rests on a tick, then follows it until it leaves.
import { describe, expect, test } from "nsh/test";
import { createChatOutlineHoverIntent, resolveActivePromptID, type ChatPrompt } from "./model";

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

describe("createChatOutlineHoverIntent", () => {
  /** A hand-driven clock: `advance` runs the callbacks that come due, in order. */
  function rail() {
    let now = 0;
    let nextId = 1;
    const timers = new Map<number, { at: number; run: () => void }>();
    const shown: (number | null)[] = [];
    const intent = createChatOutlineHoverIntent({
      activate: (index) => shown.push(index),
      schedule: (run, delay) => {
        timers.set(nextId, { at: now + delay, run });
        return nextId++;
      },
      cancel: (id) => void timers.delete(id),
    });
    const advance = (ms: number) => {
      const until = now + ms;
      for (;;) {
        const due = [...timers].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        now = due[1].at;
        timers.delete(due[0]);
        due[1].run();
      }
      now = until;
    };
    return { intent, shown, advance, pending: () => timers.size };
  }

  test("resting on a tick opens the rail after 150 ms, on the tick the pointer is at then", () => {
    const { intent, shown, advance } = rail();
    intent.enter({ x: 0, y: 0 });
    intent.pointAt(1);
    advance(149);
    expect(shown).toEqual([]);
    intent.pointAt(2);
    advance(1);
    expect(shown).toEqual([2]);
  });

  test("once open it follows the pointer at once, and leaving closes it and asks for the delay again", () => {
    const { intent, shown, advance } = rail();
    intent.enter({ x: 0, y: 0 });
    intent.pointAt(1);
    advance(150);
    intent.pointAt(3);
    intent.pointAt(4);
    expect(shown).toEqual([1, 3, 4]);
    intent.leave();
    expect(shown).toEqual([1, 3, 4, null]);
    intent.enter({ x: 0, y: 0 });
    intent.pointAt(2);
    expect(shown).toEqual([1, 3, 4, null]);
    advance(150);
    expect(shown).toEqual([1, 3, 4, null, 2]);
  });

  test("leaving before the delay cancels it; a closed rail never opens afterwards", () => {
    const { intent, shown, advance, pending } = rail();
    intent.enter({ x: 0, y: 0 });
    intent.pointAt(1);
    intent.leave();
    expect(pending()).toBe(0);
    advance(500);
    expect(shown).toEqual([null]);
  });

  test("crossing the rail sideways starts the delay again; moving along it, or barely sideways, does not", () => {
    const { intent, shown, advance } = rail();
    intent.enter({ x: 0, y: 0 });
    intent.pointAt(1);
    advance(100);
    intent.move({ x: 1, y: 40 });
    intent.move({ x: 3, y: 41 });
    advance(50);
    expect(shown).toEqual([1]);

    const sideways = rail();
    sideways.intent.enter({ x: 0, y: 0 });
    sideways.intent.pointAt(1);
    sideways.advance(100);
    sideways.intent.move({ x: 12, y: 2 });
    sideways.advance(100);
    expect(sideways.shown).toEqual([]);
    sideways.advance(50);
    expect(sideways.shown).toEqual([1]);

    // A sideways step is measured from where the pointer last was, not from where it came in.
    const along = rail();
    along.intent.enter({ x: 0, y: 0 });
    along.intent.pointAt(1);
    along.advance(100);
    along.intent.move({ x: 0, y: 60 });
    along.intent.move({ x: 8, y: 60 });
    along.advance(100);
    expect(along.shown).toEqual([]);
    along.advance(50);
    expect(along.shown).toEqual([1]);
  });

  test("disposing drops a pending open", () => {
    const { intent, shown, advance, pending } = rail();
    intent.enter({ x: 0, y: 0 });
    intent.pointAt(1);
    intent.dispose();
    expect(pending()).toBe(0);
    advance(500);
    expect(shown).toEqual([]);
  });
});
