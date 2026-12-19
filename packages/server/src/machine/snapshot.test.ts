import { expect, mock, test } from "bun:test";
import type { CpuTicks, ProcessSample } from "./grouping.js";

let now = 0;
let sampleCpuCalls = 0;
let iconSourceCalls = 0;
let iconResolver: (bundle: string) => {
  bundle: string;
  path: string;
  revision: string;
  kind: "icns";
} | null = () => null;

const actualIcons = await import("./icons.js");
const actualIconKey = actualIcons.iconKey;
const actualIconRetry = actualIcons.MACHINE_ICON_RETRY;
await mock.module("./icons.js", () => ({
  iconKey: actualIconKey,
  MACHINE_ICON_RETRY: actualIconRetry,
  findIconSource: async (bundle: string) => {
    iconSourceCalls += 1;
    return iconResolver(bundle);
  },
}));

let fakeMachine: unknown;
await mock.module("./darwin.js", () => ({ darwinMachine: () => fakeMachine }));

const { MachineConnection } = await import("./snapshot.js");

function processEntry(pid: number, name: string, path: string): ProcessSample {
  return { pid, name, path, started: 1n, time: 0n, memory: 1024 };
}

function installMachine(options: {
  ticks: CpuTicks[];
  processes?: ProcessSample[];
  names?: (bundle: string) => string[];
}): void {
  sampleCpuCalls = 0;
  fakeMachine = {
    timebase: { numer: 1, denom: 1 },
    sampleCpu() {
      sampleCpuCalls += 1;
      const ticks = options.ticks[Math.min(sampleCpuCalls - 1, options.ticks.length - 1)];
      const processes = new Map<number, ProcessSample>();
      for (const process of options.processes ?? []) processes.set(process.pid, process);
      return { at: now, ticks, processes };
    },
    sampleHardware() {
      return {
        model: "Test Mac",
        cores: 4,
        uptime: 120,
        memory: { total: 1024, used: 128, wired: 64, compressed: 32 },
        disk: { total: 2048, used: 512, free: 1536 },
        swap: { total: 1024, used: 0 },
      };
    },
    loadAverage: () => [0, 0, 0],
    extensionOwner: () => null,
    bundleIconNames: options.names ?? (() => ["Icon"]),
    hardwareUuid: () => "0E476AE9-C9A8-55C5-9422-9F554CFE8CB9",
  };
}

// Constructing the cache does no I/O, and these tests never read an icon.
const icons = new actualIcons.MachineIconCache("/nonexistent-home");

test("coalesces local samples across connections while keeping each baseline", async () => {
  now = 0;
  iconSourceCalls = 0;
  iconResolver = (bundle) => ({
    bundle,
    path: bundle + "/Contents/Resources/Icon.icns",
    revision: "rev-1",
    kind: "icns",
  });
  installMachine({
    ticks: [
      { user: 0, system: 0, idle: 0, nice: 0 },
      { user: 10, system: 0, idle: 90, nice: 0 },
      { user: 12, system: 0, idle: 188, nice: 0 },
    ],
    processes: [processEntry(10, "Demo", "/Applications/Demo.app/Contents/MacOS/Demo")],
  });
  const one = new MachineConnection(icons, () => now);
  const two = new MachineConnection(icons, () => now);

  const [first, second] = await Promise.all([one.snapshot("cpu"), two.snapshot("cpu")]);
  expect(sampleCpuCalls).toBe(1);
  expect(first?.cpu.total).toBeNull();
  expect(second?.cpu.total).toBeNull();

  now = 3000;
  const nextOnOne = await one.snapshot("cpu");
  expect(sampleCpuCalls).toBe(2);
  expect(nextOnOne?.cpu.total).toBeCloseTo(10);

  now = 6000;
  const nextOnTwo = await two.snapshot("cpu");
  expect(sampleCpuCalls).toBe(3);
  expect(nextOnTwo?.cpu.total).toBeCloseTo(6);

  expect(iconSourceCalls).toBe(2);
});

test("caches bundle icon sources for ten seconds, including missing ones", async () => {
  now = 0;
  iconSourceCalls = 0;
  iconResolver = (bundle) =>
    bundle.includes("One.app")
      ? {
          bundle,
          path: bundle + "/Contents/Resources/Icon.icns",
          revision: "rev-1",
          kind: "icns",
        }
      : null;
  installMachine({
    ticks: [{ user: 0, system: 0, idle: 1, nice: 0 }],
    processes: [
      processEntry(10, "One", "/Applications/One.app/Contents/MacOS/One"),
      processEntry(20, "Two", "/Applications/Two.app/Contents/MacOS/Two"),
    ],
  });
  const connection = new MachineConnection(icons, () => now);

  const first = await connection.snapshot("cpu");
  expect(iconSourceCalls).toBe(2);
  expect(first?.groups.find((group) => group.name === "One")?.iconKey).not.toBeNull();
  expect(first?.groups.find((group) => group.name === "Two")?.iconKey).toBeNull();

  now = 5000;
  await connection.snapshot("cpu");
  expect(iconSourceCalls).toBe(2);

  now = 11_000;
  await connection.snapshot("cpu");
  expect(iconSourceCalls).toBe(4);
});
