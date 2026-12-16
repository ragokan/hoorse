// HostStore.sessionIsDone reads the shared minute clock only when a session's 24-hour quiet
// threshold could still pass; marked and absent sessions stay out of the clock's subscription.
import { describe, expect, test } from "nsh/test";
import { createFixtureCore, fixtureIds } from "../fixtures";
import { sleep, until } from "../fixtures/test-helpers";
import { sessionDoneStay } from "../model/status";

describe("HostStore.sessionIsDone minute clock", () => {
  test("skips the clock for absent and marked sessions, but still reads it for an idle session", async () => {
    const intervals: unknown[] = [];
    const realSetInterval = globalThis.setInterval;
    globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => {
      intervals.push(args);
      return realSetInterval(...args);
    }) as typeof setInterval;
    try {
      const core = createFixtureCore({ now: Date.now(), streamDelayMs: 1 });
      const host = core.host("local")!;
      await until(() => host.phase() === "ready", "the fixture host to sync");
      await until(() => host.doneSupported(), "the marks snapshot");
      expect(intervals.length).toBe(0);

      expect(host.sessionIsDone("ses_missing")).toBe(false);
      expect(intervals.length).toBe(0);

      const session = host.session(fixtureIds.idle)!;
      await host.api.applyMark(fixtureIds.idle, { op: "done.set", stay: sessionDoneStay(session) });
      await sleep(20);
      expect(host.sessionIsDone(fixtureIds.idle)).toBe(true);
      expect(intervals.length).toBe(0);

      // An unmarked session still needs the clock for the 24-hour quiet boundary.
      expect(host.sessionIsDone(fixtureIds.working)).toBe(false);
      expect(intervals.length).toBe(1);
      core.dispose();
    } finally {
      globalThis.setInterval = realSetInterval;
    }
  });
});
