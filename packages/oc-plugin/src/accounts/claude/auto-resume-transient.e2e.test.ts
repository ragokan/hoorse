import { expect, test } from "bun:test";
import { isRecord } from "../../shared/record";
import type { OpenCodeService } from "../../../test-utils/opencode";
import { startTransientRecovery } from "./fixtures/transient";
import { pluginRPC } from "./fixtures/provenance";
import { until } from "./isolated";
import { POOL_RESUME_NAME, POOL_RESUME_PROMPT } from "./pool-resume";

interface Probe {
  failures: number;
  connections: number[];
  calls: {
    sessionID?: string;
    event?: { type: string; created: number };
    started: number;
    finished?: number;
    rejected?: boolean;
  }[];
  pointer: { scheduleID: string; wakeID?: string } | null;
  scan: { keys: string[]; visited: string[] } | null;
}
function isProbe(value: unknown): value is Probe {
  return (
    isRecord(value) &&
    typeof value.failures === "number" &&
    Array.isArray(value.connections) &&
    value.connections.every((n) => typeof n === "number") &&
    Array.isArray(value.calls) &&
    value.calls.every(
      (call) =>
        isRecord(call) &&
        typeof call.started === "number" &&
        (call.sessionID === undefined || typeof call.sessionID === "string") &&
        (call.finished === undefined || typeof call.finished === "number") &&
        (call.rejected === undefined || typeof call.rejected === "boolean") &&
        (call.event === undefined ||
          (isRecord(call.event) &&
            typeof call.event.type === "string" &&
            typeof call.event.created === "number")),
    ) &&
    (value.pointer === null ||
      (isRecord(value.pointer) &&
        typeof value.pointer.scheduleID === "string" &&
        (value.pointer.wakeID === undefined || typeof value.pointer.wakeID === "string"))) &&
    (value.scan === null ||
      (isRecord(value.scan) &&
        [value.scan.keys, value.scan.visited].every(
          (list) => Array.isArray(list) && list.every((key) => typeof key === "string"),
        )))
  );
}
async function probe(service: OpenCodeService) {
  const value = await pluginRPC(service, "fixture.transient.probe");
  if (!isProbe(value)) throw new Error("Invalid transient probe");
  return value;
}

for (const fault of ["read"] as const) {
  test(`review A2-R: final native success ${fault} failure retries without later child activity`, async () => {
    const service = await startTransientRecovery();
    try {
      const parent = await service.client.session.create({
        location: { directory: service.directory },
      });
      const child = await service.client.session.create({
        location: { directory: service.directory },
        parentID: parent.id,
        model: { providerID: "hoorse-test", id: "worker" },
      });
      await service.client.session.prompt({
        sessionID: child.id,
        text: "Finish the original task",
      });
      await until(async () => service.model.requests.some((request) => request.model === "worker"));
      const row = await service.client.experimental.automation.create({
        sessionID: child.id,
        name: POOL_RESUME_NAME,
        trigger: { type: "at", at: new Date(Date.now() + 2000).toISOString() },
        action: { type: "prompt", prompt: POOL_RESUME_PROMPT },
      });
      await pluginRPC(service, "fixture.transient.seed", {
        sessionID: child.id,
        scheduleID: row.id,
        fault,
      });
      service.original.resolve();
      await until(
        async () =>
          service.model.requests.filter((request) => request.model === "worker").length === 2,
      );

      // The fake provider holds the success response, not a reconciliation RPC.
      // Native FIFO has delivered the wake's admission and start; their RPCs,
      // the original failure and startup scan must finish before success exists.
      await until(async () => {
        const snapshot = await probe(service);
        const calls = snapshot.calls.filter((call) => call.sessionID === child.id);
        return (
          snapshot.pointer?.wakeID !== undefined &&
          snapshot.calls.every((call) => call.finished !== undefined) &&
          calls.filter((call) => call.event?.type === "session.execution.started").length === 1 &&
          calls.some((call) => call.event?.type === "session.execution.failed") &&
          calls.some((call) => call.event?.type === "session.inbox.enqueued")
        );
      });
      const barrier = await probe(service);
      expect(barrier.connections).toHaveLength(1);
      expect(barrier.failures).toBe(0);
      expect(
        barrier.calls.some(
          (call) =>
            call.sessionID === child.id && call.event?.type === "session.execution.succeeded",
        ),
      ).toBe(false);
      const before = barrier.calls.filter((call) => call.sessionID === child.id);
      expect(before.map((call) => call.event?.type)).toEqual([
        "session.execution.failed",
        "session.inbox.enqueued",
        "session.execution.started",
      ]);
      expect(before.every((call) => call.finished !== undefined)).toBe(true);
      expect(
        (await service.client.experimental.automation.get({ automationID: row.id })).status,
      ).toBe("done");
      console.log("A2-R consumed-before-success barrier", JSON.stringify({ fault, calls: before }));

      const notices = async () =>
        (
          await service.client.message.list({ sessionID: parent.id, type: "synthetic" })
        ).data.filter(
          (message) =>
            message.metadata?.source === "subagent" &&
            message.metadata?.state === "completed" &&
            message.metadata?.childID === child.id,
        );
      expect(await notices()).toHaveLength(0);
      service.success.resolve();
      await until(async () => (await probe(service)).failures === 1);
      await until(
        async () =>
          (await service.client.session.get({ sessionID: child.id })).outcome === "succeeded",
      );
      const history = await service.client.session.context({ sessionID: child.id });
      expect(history.filter((message) => message.metadata?.automation)).toHaveLength(1);

      // Read-only probes cannot heal ownership. Only the existing subscription's
      // failed-RPC backoff, reconnect and startup scan may perform another pass.
      let recovered = false;
      try {
        await until(
          async () => (await probe(service)).pointer === null && (await notices()).length === 1,
          6000,
        );
        recovered = true;
      } catch {
        // Assert the witness below so red identifies the stranded final event.
      }
      const after = await probe(service);
      const childCalls = after.calls.filter((call) => call.sessionID === child.id);
      const final = childCalls.find((call) => call.event?.type === "session.execution.succeeded");
      console.log(
        "A2-R final-event retry witness",
        JSON.stringify({ fault, recovered, after, notices: (await notices()).length }),
      );
      expect(childCalls.slice(before.length).map((call) => call.event?.type)).toEqual([
        "session.execution.succeeded",
      ]);
      expect(after.failures).toBe(1);
      expect(recovered).toBe(true);
      expect(final?.rejected).toBe(true);
      expect(after.connections).toHaveLength(2);
      expect(after.connections[1] - final!.finished!).toBeGreaterThanOrEqual(900);
      expect(
        after.calls.some(
          (call) =>
            !call.sessionID && call.started >= after.connections[1] && call.finished !== undefined,
        ),
      ).toBe(true);
      expect(after.pointer).toBeNull();
      expect(await notices()).toHaveLength(1);
      expect(JSON.stringify(await notices())).toContain(
        "Recovered at the final native success event",
      );
      expect(await service.client.experimental.automation.list({ sessionID: child.id })).toEqual(
        [],
      );
      expect(await service.client.session.context({ sessionID: child.id })).toEqual(history);
      expect(service.model.requests.filter((request) => request.model === "worker")).toHaveLength(
        2,
      );
    } finally {
      await service.close();
    }
  }, 60_000);
}

test("review A2-R: a scan completes later healthy entries then rejects unexpected failures, but not Forbidden", async () => {
  const service = await startTransientRecovery();
  try {
    await pluginRPC(service, "fixture.transient.scan_prepare");
    let rejected = false;
    try {
      await pluginRPC(service, "fixture.transient.scan");
    } catch {
      rejected = true;
    }
    const after = await probe(service);
    expect(after.scan?.visited).toEqual(["a-unexpected", "b-disabled", "c-healthy"]);
    expect(after.scan?.keys).toContain("claude/auto-resume/a-unexpected");
    expect(after.scan?.keys).toContain("claude/auto-resume/b-disabled");
    expect(after.scan?.keys).not.toContain("claude/auto-resume/c-healthy");
    expect(rejected).toBe(true);
    await pluginRPC(service, "fixture.transient.scan_prepare", { forbiddenOnly: true });
    await expect(pluginRPC(service, "fixture.transient.scan")).resolves.toEqual({});
    expect((await probe(service)).scan).toEqual({
      keys: ["claude/auto-resume/b-disabled"],
      visited: ["b-disabled", "c-healthy"],
    });
  } finally {
    await service.close();
  }
}, 30_000);
