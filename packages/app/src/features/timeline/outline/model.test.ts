// resolveActivePromptID: the rail's current prompt, found in transcript order. Message ids do not sort in
// transcript order: an automation prompt is `msg_aut_*`, which sorts after every `msg_2…` id, so an id-order
// scan stops at it and pins the tick to the prompt before it for the rest of the chat.
// stripTicks: on a long chat's strip a point picks the tick drawn nearest. createStripPlace: what its keys and a screen reader move.
// createChatOutlineHoverIntent: the rail opens 150 ms after the pointer rests on a tick, then follows it until it leaves.
import { describe, expect, test } from "nsh/test";
import { createChatOutlineHoverIntent, createStripPlace, resolveActivePromptID, stripTicks, type ChatPrompt } from "./model";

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

/** A hand-driven clock: `advance` runs the callbacks that come due, in order. */
function handClock() {
  let now = 0;
  let nextId = 1;
  const timers = new Map<number, { at: number; run: () => void }>();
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
  return {
    schedule: (run: () => void, delay: number) => {
      timers.set(nextId, { at: now + delay, run });
      return nextId++;
    },
    cancel: (id: number) => void timers.delete(id),
    advance,
    pending: () => timers.size,
  };
}

describe("stripTicks", () => {
  test("a point on a drawn tick picks that tick, at every count whose ticks are a pixel apart", () => {
    const missed: string[] = [];
    for (const pixel of [1, 1 / 2, 1 / 3])
      for (const pane of [341, 433 / 0.8, 777, 1103.5])
        for (let count = 101; count * pixel <= pane * 0.8; count += 23) {
          const height = Math.min(pane * 0.8, count * 8);
          const top = (pane - height) / 2;
          const slot = height / count;
          const ticks = stripTicks({ count, slot, top, pixel });
          for (let index = 0; index < count; index++) {
            // Where a 2 pt pill laid out in its slot is drawn, on whole pixels.
            const drawn = Math.round((top + (index + 0.5) * slot - 1) / pixel) * pixel + 1 - Math.round(top / pixel) * pixel;
            if (Math.abs(ticks.middle(index) - drawn) > 1e-6 || ticks.indexAt(Math.fround(drawn)) !== index) missed.push(`${count} in ${pane} at ${pixel}: ${index}`);
          }
        }
    expect(missed.length).toBe(0);
  });

  test("any point picks a tick drawn nearest to it, and the ends reach the first and the last prompt", () => {
    for (const count of [101, 400, 1283, 5000]) {
      const ticks = stripTicks({ count, slot: 433 / count, top: 54.125, pixel: 1 / 2 });
      const middles = Array.from({ length: count }, (_, index) => ticks.middle(index));
      expect(middles).toEqual(middles.toSorted((a, b) => a - b));
      // The ticks are in order, so the nearest one is the last at or above the point or the one after it.
      let above = 0;
      for (let y = 0; y <= 433; y += 0.25) {
        while (above < count - 1 && middles[above + 1]! <= y) above++;
        const nearest = Math.min(Math.abs(middles[above]! - y), Math.abs((middles[above + 1] ?? Infinity) - y));
        expect(Math.abs(ticks.middle(ticks.indexAt(y)) - y)).toBe(nearest);
      }
      expect(ticks.middle(ticks.indexAt(0))).toBe(ticks.middle(0));
      expect(ticks.indexAt(433)).toBe(count - 1);
    }
  });
});

describe("createStripPlace", () => {
  function strip() {
    const clock = handClock();
    let preview: number | null = null;
    const place = createStripPlace({ last: () => 179, reading: () => 50, preview: (index) => (preview = index), ...clock });
    return { place, clock, preview: () => preview };
  }

  test("a screen reader's step takes its preview down after a while, the last step's time counting", () => {
    const { place, clock, preview } = strip();
    place.stepUnseen(51);
    clock.advance(3_000);
    place.stepUnseen(52);
    clock.advance(3_000);
    expect(preview()).toBe(52);
    clock.advance(1_000);
    expect(preview()).toBeNull();
    // The next step goes on from there.
    expect(place.current()).toBe(52);
    place.pressed(false);
    expect(place.current()).toBe(50);
  });

  test("with the focus on the strip the preview stays, until a press or the focus leaves", () => {
    const { place, clock, preview } = strip();
    place.focusIn();
    place.step(50);
    place.stepUnseen(51);
    clock.advance(10_000);
    expect(preview()).toBe(51);
    place.pressed(true);
    expect([preview(), place.current(), place.hasFocus()]).toEqual([null, 51, true]);
    place.step(52);
    place.focusOut();
    expect([preview(), place.current(), place.hasFocus()]).toEqual([null, 50, false]);
  });
});

describe("createChatOutlineHoverIntent", () => {
  function rail() {
    const clock = handClock();
    const shown: (number | null)[] = [];
    const intent = createChatOutlineHoverIntent({ activate: (index) => shown.push(index), ...clock });
    return { intent, shown, ...clock };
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
