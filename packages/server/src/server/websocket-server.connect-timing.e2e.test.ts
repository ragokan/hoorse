import { waitFor } from "../../../../test-utils/bun.js";
import { createLogger } from "./logger.js";
import { afterEach, expect, test } from "bun:test";
import { createTestHoorseDaemon, type TestHoorseDaemon } from "./test-utils/hoorse-daemon.js";
import { BunWebSocket } from "./test-utils/bun-websocket.js";
import { resolveDaemonVersion } from "./daemon-version.js";

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).toReversed()) await step();
});

// The daemon runs in this process and times connects with the same performance.now() as this file.
// Each record carries the moment it was written, so a test checks the daemon's timings against what
// the client saw on one clock instead of against a wall-time budget a loaded machine can miss.
async function daemonWithRecords() {
  const records: Record<string, unknown>[] = [];
  const daemon: TestHoorseDaemon = await createTestHoorseDaemon({
    logger: createLogger(
      { level: "info" },
      {
        write: (line: string) =>
          void records.push({ ...JSON.parse(line), writtenAt: performance.now() }),
      },
    ),
  });
  cleanup.push(() => daemon.close());
  return { daemon, records };
}

async function connect(port: number, clientId: string, helloAfterMs: number) {
  const startedAt = performance.now();
  const socket = new BunWebSocket(`ws://127.0.0.1:${port}/ws`);
  cleanup.push(() => socket.terminate());
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  // The phone's JavaScript thread is busy: the socket is open and the hello comes late.
  await Bun.sleep(helloAfterMs);
  const sentAt = performance.now();
  socket.send(
    JSON.stringify({
      type: "hello",
      clientId,
      clientType: "mobile",
      protocolVersion: 2,
      appVersion: resolveDaemonVersion(),
    }),
  );
  return { startedAt, sentAt };
}

async function connectedRecord(records: Record<string, unknown>[]) {
  await waitFor(
    () => {
      expect(records.some((record) => record.msg === "Client connected via hello")).toBe(true);
    },
    { timeout: 15_000 },
  );
  return records.find((record) => record.msg === "Client connected via hello")!;
}

test("a hello the client held back for over a second is logged at info with the wait, never as a warning", async () => {
  const { daemon, records } = await daemonWithRecords();
  const { startedAt, sentAt } = await connect(daemon.port, "late-hello", 1250);
  const connected = await connectedRecord(records);
  const slow = records.filter((record) => record.msg === "ws_slow_connect");
  expect(slow).toHaveLength(1);
  expect(slow[0]).toMatchObject({ level: 30, clientId: "late-hello", resumed: false });
  expect(Number(slow[0].helloWaitMs)).toBeGreaterThanOrEqual(1200);
  expect(Number(connected.helloWaitMs)).toBeGreaterThanOrEqual(1200);
  // The held second is the hello's: admission starts after the client sent it.
  expect(Number(slow[0].admissionMs)).toBeLessThanOrEqual(
    Math.ceil(Number(connected.writtenAt) - sentAt),
  );
  expect(Number(connected.helloWaitMs) + Number(connected.admissionMs)).toBeLessThanOrEqual(
    Math.ceil(Number(connected.writtenAt) - startedAt) + 1,
  );
  expect(
    records.filter((record) => record.msg === "ws_slow_connect" && Number(record.level) >= 40),
  ).toEqual([]);
}, 30_000);

test("a hello that arrives at once leaves no slow-connect record, and its timings are still on the connect line", async () => {
  const { daemon, records } = await daemonWithRecords();
  const { startedAt } = await connect(daemon.port, "prompt-hello", 0);
  const connected = await connectedRecord(records);
  expect(typeof connected.helloWaitMs).toBe("number");
  expect(typeof connected.admissionMs).toBe("number");
  // Both timings fall inside the client's own connect, not before it.
  expect(Number(connected.helloWaitMs) + Number(connected.admissionMs)).toBeLessThanOrEqual(
    Math.ceil(Number(connected.writtenAt) - startedAt) + 1,
  );
  expect(records.filter((record) => record.msg === "ws_slow_connect")).toEqual([]);
}, 30_000);
