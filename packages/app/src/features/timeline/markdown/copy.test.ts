import { expect, test } from "nsh/test";
import { MOTION } from "../../../ui/motion";
import { copyStateLabel, createCopyFeedback } from "./copy";

/** The timers the feedback sets, held until the test fires them (the confirmation lasts 1.5 s). */
function withTimers(body: (timers: { delays: () => number[]; fire: () => void }) => Promise<void>) {
  const real = { set: globalThis.setTimeout, clear: globalThis.clearTimeout };
  const pending = new Map<number, { run: () => void; ms: number }>();
  let id = 0;
  globalThis.setTimeout = ((run: () => void, ms: number) => (pending.set(++id, { run, ms }), id)) as never;
  globalThis.clearTimeout = ((handle: number) => void pending.delete(handle)) as never;
  const fire = () => {
    for (const [handle, timer] of [...pending]) {
      pending.delete(handle);
      timer.run();
    }
  };
  return body({ delays: () => [...pending.values()].map((timer) => timer.ms), fire }).finally(() => {
    globalThis.setTimeout = real.set;
    globalThis.clearTimeout = real.clear;
  });
}

test("each state has its label; the idle one is the caller's", () => {
  expect(["idle", "copying", "copied", "failed"].map((state) => copyStateLabel(state as "idle", "Copy turn"))).toEqual(["Copy turn", "Copying", "Copied", "Copy failed. Try again"]);
});

test("copy: copying while it runs, copied, then idle when the confirmation time is up; nothing to copy is idle at once", () =>
  withTimers(async (timers) => {
    const feedback = createCopyFeedback();
    let release!: (value: boolean) => void;
    const running = feedback.run(() => new Promise<boolean>((resolve) => (release = resolve)));
    expect(feedback.state()).toBe("copying");
    release(true);
    await running;
    expect(feedback.state()).toBe("copied");
    expect(timers.delays()).toEqual([MOTION.codeCopied]);
    timers.fire();
    expect(feedback.state()).toBe("idle");

    await feedback.run(async () => false);
    expect(feedback.state()).toBe("idle");
    expect(timers.delays()).toEqual([]);
  }));

test("a failed copy stays failed (no timer) until the next press", () =>
  withTimers(async (timers) => {
    const feedback = createCopyFeedback();
    await feedback.run(async () => {
      throw new Error("refused");
    });
    expect(feedback.state()).toBe("failed");
    expect(timers.delays()).toEqual([]);
    await feedback.run(async () => true);
    expect(feedback.state()).toBe("copied");
  }));

test("a press while copied starts over: the earlier confirmation timer is cleared, so it cannot cut the new one short", () =>
  withTimers(async (timers) => {
    const feedback = createCopyFeedback();
    await feedback.run(async () => true);
    await feedback.run(async () => true);
    expect(timers.delays()).toEqual([MOTION.codeCopied]);
    await feedback.run(async () => false);
    expect(timers.delays()).toEqual([]);
    expect(feedback.state()).toBe("idle");
  }));
