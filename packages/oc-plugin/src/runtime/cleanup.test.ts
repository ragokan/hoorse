import { expect, test } from "bun:test";
import { Effect, Fiber } from "effect";
import { createCleanup } from "./cleanup";
import { fiberFailureProblems, setFiberFailureReporter } from "./fiber-failures";
import { captureProblems } from "./fixtures/problems";

// A forked fiber that fails while the plugin runs is reported when it fails. `close` also surfaces
// retained failures as one AggregateError, which can be days later. These cover the live report.
test("interruption, a foreground run and a closed owner are not background failures", async () => {
  const reports: unknown[] = [];
  const unregister = setFiberFailureReporter((failure) => reports.push(failure));
  const cleanup = createCleanup();
  try {
    const running = cleanup.fork(Effect.never);
    await expect(cleanup.run(Effect.fail(new Error("returned to the caller")))).rejects.toThrow();
    await Effect.runPromise(Fiber.interrupt(running));
    await cleanup.close();
    expect(reports).toEqual([]);
  } finally {
    unregister();
  }
});

test("a failing reporter cannot change how the fiber's failure is retained", async () => {
  const unregister = setFiberFailureReporter(() => {
    throw new Error("reporter failed");
  });
  const cleanup = createCleanup();
  try {
    const failure = new Error("retained for close");
    const fiber = cleanup.fork(Effect.die(failure));
    await Effect.runPromiseExit(Fiber.await(fiber));
    await expect(cleanup.close()).rejects.toMatchObject({ errors: [failure] });
  } finally {
    unregister();
  }
});

test("when the newest folder closes, the ones still open keep reporting", async () => {
  const reports: string[] = [];
  const older = setFiberFailureReporter(() => reports.push("older"));
  const newer = setFiberFailureReporter(() => reports.push("newer"));
  const cleanup = createCleanup();
  const fail = () =>
    Effect.runPromiseExit(Fiber.await(cleanup.fork(Effect.fail(new Error("background")))));
  try {
    await fail();
    newer();
    await fail();
    older();
    await fail();
    expect(reports).toEqual(["newer", "older"]);
  } finally {
    newer();
    older();
    await cleanup.close().catch(() => {});
  }
});

test("a background failure becomes one reported problem per kind per interval, without its message", async () => {
  const problems = captureProblems();
  let now = 1_000_000;
  const report = fiberFailureProblems({ now: () => now });
  const unregister = setFiberFailureReporter(report);
  const cleanup = createCleanup();
  try {
    for (let cycle = 0; cycle < 3; cycle++) {
      const fiber = cleanup.fork(
        Effect.fail(Object.assign(new Error("PRIVATE_BODY"), { code: "ECONNRESET" })),
      );
      await Effect.runPromiseExit(Fiber.await(fiber));
    }
    await Bun.sleep(10);
    expect(problems()).toMatchObject([
      {
        code: "background_task_failed",
        message: "A background plugin task failed (reason=ECONNRESET).",
      },
    ]);
    now += 11 * 60_000;
    const fiber = cleanup.fork(Effect.die(new Error("PRIVATE_BODY")));
    await Effect.runPromiseExit(Fiber.await(fiber));
    await Bun.sleep(10);
    expect(problems().map((problem) => problem.message)).toEqual([
      "A background plugin task failed (reason=ECONNRESET).",
      "A background plugin task died (reason=unknown_error).",
    ]);
    expect(JSON.stringify(problems())).not.toContain("PRIVATE_BODY");
  } finally {
    unregister();
    await cleanup.close().catch(() => {});
  }
});

test("the plugin's owner names the plugin in its errors", async () => {
  const cleanup = createCleanup();
  await cleanup.close();
  expect(() => cleanup.fork(Effect.void)).toThrow("Plugin scope is closed");
});
