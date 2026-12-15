import { expect, test } from "bun:test";
import { problemTransition, type Diagnostic } from "./diagnostics";
import { captureProblems } from "./fixtures/problems";
import { memoryContext } from "./fixtures/storage";
import type { Plugin } from "@opencode/plugin";

/** Problems and the diagnostic transitions a test's transitions emit. */
function capture() {
  const problems = captureProblems();
  const diagnostics: Diagnostic[] = [];
  return { problems, diagnostics, diagnostic: (entry: Diagnostic) => diagnostics.push(entry) };
}

test("diagnostic transitions report failed/recovered and coalesce attempts without copying errors", async () => {
  const ctx = memoryContext();
  const seen = capture();
  const fields = {
    sourceHostID: "source",
    destinationHostID: "destination",
    sessionID: "session",
    operationID: "operation",
    grant: "SENTINEL_GRANT",
  };
  const transition = problemTransition(() => ctx, {
    code: "fixture.health",
    message: "Fixture health failed",
    fields,
    diagnostic: seen.diagnostic,
  });
  for (let attempt = 0; attempt < 3; attempt++)
    await transition.failed(
      "catalog",
      Object.assign(new Error("SENTINEL_SECRET"), { code: "EACCES" }),
    );
  expect(seen.problems()).toHaveLength(1);
  await transition.recovered();
  expect(seen.diagnostics.map(({ state, attempts }) => ({ state, attempts }))).toEqual([
    { state: "failed", attempts: 1 },
    { state: "recovered", attempts: 3 },
  ]);
  const reported = JSON.stringify([seen.problems(), seen.diagnostics]);
  expect(reported).not.toContain("SENTINEL_SECRET");
  expect(reported).not.toContain("SENTINEL_GRANT");
  expect(seen.diagnostics[0]?.operationID).toBe("operation");
});

test("a failure that recovers within its grace is never reported, and one that outlasts it is reported once", async () => {
  const ctx = memoryContext();
  const seen = capture();
  let now = 1_000_000;
  const transition = problemTransition(() => ctx, {
    code: "fixture.health",
    message: "Fixture health failed",
    diagnostic: seen.diagnostic,
    graceMs: 30_000,
    now: () => now,
  });
  // The proxy was starting: refused for 8 s, then up.
  await transition.failed("request", Object.assign(new Error("refused"), { code: "ECONNREFUSED" }));
  now += 8_000;
  await transition.failed("request", Object.assign(new Error("refused"), { code: "ECONNREFUSED" }));
  await transition.recovered();
  expect(seen.problems()).toEqual([]);
  expect(seen.diagnostics).toEqual([]);

  // A failure that lasts: nothing inside the grace, one problem once it is exceeded.
  now += 60_000;
  await transition.failed("request", Object.assign(new Error("refused"), { code: "ECONNREFUSED" }));
  now += 29_000;
  await transition.failed("request", Object.assign(new Error("refused"), { code: "ECONNREFUSED" }));
  expect(seen.problems()).toEqual([]);
  now += 2_000;
  await transition.failed("request", Object.assign(new Error("refused"), { code: "ECONNREFUSED" }));
  now += 30_000;
  await transition.failed("request", Object.assign(new Error("refused"), { code: "ECONNREFUSED" }));
  expect(seen.problems()).toHaveLength(1);
  await transition.recovered();
  expect(seen.diagnostics.map(({ state, attempts }) => ({ state, attempts }))).toEqual([
    { state: "failed", attempts: 3 },
    { state: "recovered", attempts: 4 },
  ]);
});

const hour = 60 * 60_000;
const timeout = Object.assign(new Error("silent"), { name: "TimeoutError" });

function peerTransition(
  ctx: Plugin.Context,
  clock: { now: number },
  diagnostic: (entry: Diagnostic) => void,
) {
  return problemTransition(() => ctx, {
    code: "fixture.peer",
    message: "Fixture peer unreachable",
    diagnostic,
    graceMs: 60_000,
    quietMs: 12 * hour,
    sustainedMs: 30 * 60_000,
    now: () => clock.now,
  });
}

/** A failure observed by a probe once a minute for `minutes`, then a recovery. */
async function outage(
  transition: ReturnType<typeof problemTransition>,
  clock: { now: number },
  minutes: number,
) {
  for (let probe = 0; probe <= minutes; probe++) {
    await transition.failed("events", timeout);
    if (probe < minutes) clock.now += 60_000;
  }
  await transition.recovered();
}

test("a flapping dependency is one reported incident per quiet period, and a lasting one is reported after it", async () => {
  const ctx = memoryContext();
  const seen = capture();
  const clock = { now: 1_000_000 };
  const transition = peerTransition(ctx, clock, seen.diagnostic);
  // A Mac mini that sleeps for ten minutes and wakes for six, all day.
  for (let cycle = 0; cycle < 40; cycle++) {
    await outage(transition, clock, 10);
    clock.now += 6 * 60_000;
  }
  expect(seen.problems()).toHaveLength(1);
  expect(seen.diagnostics.map(({ state }) => state)).toEqual(["failed", "recovered"]);
  // Twelve hours after the first report the next incident is reported again.
  clock.now += 2 * hour;
  await transition.failed("events", timeout);
  clock.now += 61_000;
  await transition.failed("events", timeout);
  expect(seen.problems()).toHaveLength(2);
});

test("inside the quiet period a sustained outage is still reported, and closed when it ends", async () => {
  const ctx = memoryContext();
  const seen = capture();
  const clock = { now: 1_000_000 };
  const transition = peerTransition(ctx, clock, seen.diagnostic);
  // 01:00 a short flap is reported and recovers; 03:00 the host goes away for ten hours.
  await outage(transition, clock, 10);
  clock.now += 2 * hour;
  await outage(transition, clock, 29);
  // A 29-minute outage is still a flap: nothing new.
  expect(seen.problems()).toHaveLength(1);
  clock.now += 30 * 60_000;
  for (let probe = 0; probe < 31; probe++) {
    await transition.failed("events", timeout);
    clock.now += 60_000;
  }
  // Half an hour in, well inside the twelve hours, the outage is reported.
  expect(seen.problems()).toHaveLength(2);
  for (let probe = 0; probe < 10 * 60 - 31; probe++) {
    await transition.failed("events", timeout);
    clock.now += 60_000;
  }
  await transition.recovered();
  expect(seen.problems()).toHaveLength(2);
  expect(seen.diagnostics.map(({ state }) => state)).toEqual([
    "failed",
    "recovered",
    "failed",
    "recovered",
  ]);
});
