import { afterEach, expect, test } from "bun:test";
import {
  ownServiceHealthTiming,
  ownServiceMonitor,
  ownServiceStalled,
  reportOwnServiceHealth,
  resetOwnServiceHealth,
} from "./own-service-health";
import { captureProblems, captureDiagnostics } from "./fixtures/problems";
import { memoryContext } from "./fixtures/storage";
import { waitFor } from "../../test-utils/bun";

// The monitor's timers chain: a probe's bound starts when the slow timer fires, which a busy host delays.
// A fixed sleep shorter than the chain then ends first, so each positive check waits for its condition.
const within = { timeout: 10_000 };

afterEach(() => {
  Object.assign(ownServiceHealthTiming, { slowMs: 10_000, probeMs: 5_000, intervalMs: 30_000 });
  resetOwnServiceHealth();
});

test("a request left unanswered starts one probe; a failed probe is one problem, a later one recovers it", async () => {
  const problems = captureProblems();
  const diagnostics = captureDiagnostics();
  Object.assign(ownServiceHealthTiming, { slowMs: 10, probeMs: 20, intervalMs: 0 });
  const ctx = memoryContext();
  reportOwnServiceHealth(ctx);
  let reachable = false;
  let probes = 0;
  const monitor = ownServiceMonitor(async (signal) => {
    probes++;
    if (reachable) return;
    // A saturated fetch pool: the probe waits in the queue until its own bound.
    await new Promise((_, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
    );
  });
  const finishes = [monitor.started(), monitor.started(), monitor.started()];
  await waitFor(
    () => expect(problems().map((problem) => problem.code)).toEqual(["own_service.stalled"]),
    within,
  );
  // Three stuck requests share one probe at a time.
  expect(probes).toBe(1);
  const quick = monitor.started();
  quick(true);
  await Bun.sleep(80);
  // The answered request rechecked, and the pool is still full: still one problem.
  expect(problems().map((problem) => problem.code)).toEqual(["own_service.stalled"]);
  reachable = true;
  for (const finish of finishes) finish(true);
  await waitFor(
    () =>
      expect(diagnostics().map((entry) => [entry.code, entry.state])).toEqual([
        ["own_service.stalled", "failed"],
        ["own_service.stalled", "recovered"],
      ]),
    within,
  );
  expect(problems()).toHaveLength(1);
});

test("requests answered before the slow bound never probe", async () => {
  const problems = captureProblems();
  Object.assign(ownServiceHealthTiming, { slowMs: 30, probeMs: 20, intervalMs: 0 });
  const ctx = memoryContext();
  reportOwnServiceHealth(ctx);
  let probes = 0;
  const monitor = ownServiceMonitor(async () => {
    probes++;
  });
  for (let index = 0; index < 5; index++) monitor.started()(true);
  monitor.started()(false);
  await Bun.sleep(60);
  expect(probes).toBe(0);
  expect(problems()).toEqual([]);
});

test("a stalled verdict lapses in a process that stops asking, so peers can be judged again", async () => {
  Object.assign(ownServiceHealthTiming, { slowMs: 1, probeMs: 10, intervalMs: 50 });
  reportOwnServiceHealth(memoryContext());
  const monitor = ownServiceMonitor(
    (signal) =>
      new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
      ),
  );
  monitor.started();
  await waitFor(() => expect(ownServiceStalled()).toBe(true), within);
  // No own-service request since, so no probe renews it.
  await waitFor(() => expect(ownServiceStalled()).toBe(false), within);
});
