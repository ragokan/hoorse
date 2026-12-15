import { expect, test } from "bun:test";
import {
  cpuDelta,
  groupProcesses,
  processCpu,
  processIdentity,
  type ProcessSample,
} from "./grouping.js";

const noOwner = () => null;
const identityTimebase = { numer: 1, denom: 1 };
const idle = { user: 0, system: 0, idle: 0, nice: 0 };

test("groups helpers, extensions, aliases and macOS services", () => {
  const identity = (name: string, path = "") => processIdentity({ name, path }, noOwner)?.name;
  expect(
    identity(
      "Chrome Helper",
      "/Applications/Chrome.app/Contents/Frameworks/Helper.app/Contents/MacOS/Helper",
    ),
  ).toBe("Chrome");
  expect(identity("AutoFill (Hoorse)", "/System/Library/Frameworks/AutoFill")).toBe(
    "macOS (system)",
  );
  expect(identity("hoorse")).toBe("Hoorse");
  for (const alias of ["opencode", "opencode-bin", "opencode-pty", "oci", "cc-proxy"])
    expect(identity(alias)).toBe("OpenCode");
  expect(identity("claude")).toBe("Claude Code");
  expect(identity("2.1.30", "/home/user/.local/share/claude/versions/2.1.30")).toBe("Claude Code");
  expect(identity("Safari", "/System/Applications/Safari.app/Contents/MacOS/Safari")).toBe(
    "Safari",
  );
  expect(identity("Helper", "/System/Library/Foo.app/Contents/MacOS/Helper")).toBe("Foo");
  for (const path of ["/usr/libexec/t", "/usr/sbin/t", "/sbin/t", "/usr/bin/t"])
    expect(identity("t", path)).toBe("macOS (system)");
  for (const process of ["kernel_task", "launchd", "WindowServer"])
    expect(identity(process)).toBe("macOS (system)");
  const path =
    "/Library/SystemExtensions/UUID/io.tailscale.ipn.macsys.network-extension.systemextension/Contents/MacOS/extension";
  const owner = (id: string) =>
    id === "io.tailscale.ipn.macsys.network-extension" ? "/Applications/Tailscale.app" : null;
  expect(processIdentity({ name: "extension", path }, owner)).toEqual(
    processIdentity(
      { name: "Tailscale", path: "/Applications/Tailscale.app/Contents/MacOS/Tailscale" },
      noOwner,
    ),
  );
  expect(processIdentity({ name: "extension", path }, owner)?.name).toBe("Tailscale");
});

test("memoizes bundle ids for the same bundle path", () => {
  const digest = Bun.CryptoHasher.prototype.digest;
  let hashes = 0;
  Bun.CryptoHasher.prototype.digest = function (
    this: Bun.CryptoHasher,
    ...args: Parameters<typeof digest>
  ) {
    hashes += 1;
    return digest.apply(this, args);
  } as typeof digest;
  try {
    const bundle = "/Applications/Memoized.app";
    const first = processIdentity(
      { name: "Memoized", path: bundle + "/Contents/MacOS/Memoized" },
      noOwner,
    );
    const second = processIdentity(
      { name: "Helper", path: bundle + "/Contents/Frameworks/Helper.app/Contents/MacOS/Helper" },
      noOwner,
    );
    expect(second?.id).toBe(first?.id);
    expect(hashes).toBe(1);
  } finally {
    Bun.CryptoHasher.prototype.digest = digest;
  }
});

test("uses one-core process percentages, including when PID identity changes", () => {
  const first = { pid: 7, name: "test", path: "", started: 111n, time: 1_000_000_000n, memory: 2 };
  const later = { ...first, time: 7_000_000_000n };
  expect(processCpu(later, first, 3000, identityTimebase)).toBe(200);
  expect(processCpu({ ...later, started: 112n }, first, 3000, identityTimebase)).toBeNull();
  expect(processCpu(later, undefined, 3000, identityTimebase)).toBeNull();
  expect(processCpu(first, later, 3000, identityTimebase)).toBeNull();
  expect(processCpu(later, first, 0, identityTimebase)).toBeNull();
});

test("converts Mach absolute process time to nanoseconds before computing CPU", () => {
  const started = 111n;
  const first = { pid: 7, name: "busy", path: "", started, time: 300_000_000n, memory: 2 };
  const later = { ...first, time: first.time + 24_000_000n };
  const arm64Timebase = { numer: 125, denom: 3 };

  expect(processCpu(later, first, 1000, arm64Timebase)).toBe(100);
  expect(processCpu(later, first, 1000, identityTimebase)).toBe(2.4);
});

test("measures total host CPU across all cores and handles wrapped ticks", () => {
  expect(cpuDelta(idle, undefined)).toEqual({ user: null, system: null, total: null });
  expect(cpuDelta(idle, idle)).toEqual({ user: null, system: null, total: null });
  const first = { user: 0xffffffff - 4, system: 5, idle: 100, nice: 0 };
  const later = { user: 4, system: 15, idle: 180, nice: 1 };
  expect(cpuDelta(later, first)).toEqual({ user: 10, system: 10, total: 20 });
});

test("ranks the whole host before applying group and process limits", () => {
  const samples = new Map<number, ProcessSample>();
  for (let pid = 1; pid <= 60; pid++) {
    const name = pid <= 16 ? "Hoorse" : "app " + pid;
    const time = pid === 17 ? 900_000_000n : 100n;
    samples.set(pid, { pid, name, path: "", started: 1n, time, memory: pid });
  }
  const first = new Map([...samples].map(([pid, process]) => [pid, { ...process, time: 0n }]));
  const current = { at: 1000, ticks: idle, processes: samples };
  const previous = { at: 0, ticks: idle, processes: first };
  const base = { current, previous, timebase: identityTimebase, extensionOwner: noOwner };
  const memory = groupProcesses({ ...base, sort: "memory" });
  expect(memory.groups).toHaveLength(30);
  expect(memory.groups[0]).toMatchObject({ name: "Hoorse", memory: 136, processCount: 16 });
  expect(memory.groups[0].processes).toHaveLength(12);
  expect(memory.other).toMatchObject({ groupCount: 15, processCount: 15, memory: 360 });
  const cpu = groupProcesses({ ...base, sort: "cpu" });
  expect(cpu.groups[0]).toMatchObject({ name: "app 17", cpu: 90 });
  expect(cpu.groups).toHaveLength(30);
  expect(cpu.other?.groupCount).toBe(15);
});

test("keeps same-named bundles separate and orders tied process rows by PID", () => {
  const paths = ["/Applications/Tools.app", "/opt/Tools.app"];
  const groups = groupFixture(
    [50, "Tools", paths[0] + "/Contents/MacOS/Tools"],
    [44, "Tools", paths[1] + "/Contents/MacOS/Tools"],
    [40, "Tools", paths[0] + "/Contents/MacOS/Tools"],
  );
  expect(groups.map(({ name, bundle }) => [name, bundle])).toEqual(
    paths.map((path) => ["Tools", path]),
  );
  expect(new Set(groups.map(({ id }) => id)).size).toBe(2);
  expect(groups[0].processes.map(({ pid }) => pid)).toEqual([40, 50]);
  expect(groups.every(({ id }) => !id.includes("/"))).toBe(true);
});

type FixtureRow = [pid: number, name: string, path: string];

function groupFixture(...rows: FixtureRow[]) {
  return groupFixtureWithOwner(noOwner, ...rows);
}

function groupFixtureWithOwner(
  extensionOwner: (id: string) => string | null,
  ...rows: FixtureRow[]
) {
  const processes = new Map<number, ProcessSample>();
  for (const [pid, name, path] of rows) {
    processes.set(pid, { pid, name, path, started: 1n, time: 0n, memory: 10 });
  }
  return groupProcesses({
    current: { at: 1000, processes },
    previous: undefined,
    sort: "memory",
    timebase: identityTimebase,
    extensionOwner,
  }).groups;
}

test("groups the reviewer's Sharing Helper (Editor) with the only Editor.app", () => {
  const groups = groupFixture(
    [20, "Sharing Helper (Editor)", "/Library/Application Support/Sharing Helper"],
    [10, "Editor", "/Applications/Editor.app/Contents/MacOS/Editor"],
  );
  expect(
    groups.map(({ name, bundle, processCount, memory }) => ({
      name,
      bundle,
      processCount,
      memory,
    })),
  ).toEqual([{ name: "Editor", bundle: "/Applications/Editor.app", processCount: 2, memory: 20 }]);
  expect(groups[0].processes.map(({ pid }) => pid)).toEqual([10, 20]);
});

test("matches a unique (App) suffix to a standalone group without an alias", () => {
  const groups = groupFixture(
    [20, "Worker ( aPP )", "/usr/local/lib/AppWorker"],
    [10, "App", "/usr/local/bin/App"],
  );
  expect(groups).toHaveLength(1);
  expect(groups[0]).toMatchObject({ id: "app", name: "App", bundle: null, processCount: 2 });
});

test("uses bundle and vendor paths to resolve two Tools.app groups, leaving uncertain helpers separate", () => {
  const alpha = "/Applications/Alpha/Tools.app";
  const beta = "/Applications/Beta/Tools.app";
  const groups = groupFixture(
    [52, "Worker (Tools)", "/Applications/Beta/Helpers/Worker"],
    [54, "Remote Helper (Tools)", "/Applications/Beta Labs/Helpers/Remote"],
    [55, "Sidecar (Tools)", "/Applications/Beta/ToolsHelper.app/Contents/MacOS/Sidecar"],
    [50, "Sync Worker (Tools)", alpha + "/Contents/Frameworks/Helper.app/Contents/MacOS/Worker"],
    [31, "Tools", beta + "/Contents/MacOS/Tools"],
    [32, "Tools", alpha + "/Contents/MacOS/Tools"],
    [53, "No Path (Tools)", ""],
  );
  const tools = groups.filter(({ name }) => name === "Tools");
  expect(tools).toHaveLength(2);
  expect(tools[0].id).not.toBe(tools[1].id);
  const pids = (bundle: string) =>
    tools.find((group) => group.bundle === bundle)?.processes.map(({ pid }) => pid);
  expect(pids(alpha)).toEqual([32, 50]);
  expect(pids(beta)).toEqual([31, 52]);
  expect(groups.filter(({ name }) => name !== "Tools").map(({ name }) => name)).toEqual([
    "No Path (Tools)",
    "Remote Helper (Tools)",
    "ToolsHelper",
  ]);
  expect(groups.find(({ name }) => name === "ToolsHelper")?.processes[0].pid).toBe(55);
});

test("does not use the shared Applications root to guess ownership", () => {
  const groups = groupFixture(
    [10, "Tools", "/Applications/Tools.app/Contents/MacOS/Tools"],
    [20, "Tools", "/Applications/Vendor/Tools.app/Contents/MacOS/Tools"],
    [30, "Worker (Tools)", "/Applications/Unknown/Worker"],
  );
  expect(groups.map(({ processCount }) => processCount)).toEqual([1, 1, 1]);
  expect(groups.find(({ name }) => name === "Worker (Tools)")?.processes[0].pid).toBe(30);
});

test("keeps the system AutoFill (Hoorse) helper with macOS despite its suffix", () => {
  const groups = groupFixture(
    [
      20,
      "AutoFill (Hoorse)",
      "/System/Library/Frameworks/AuthenticationServices.framework/Support/AutoFill",
    ],
    [10, "Hoorse", "/Applications/Hoorse.app/Contents/MacOS/Hoorse"],
  );
  expect(groups).toHaveLength(2);
  expect(groups.find(({ id }) => id === "hoorse")?.processes.map(({ pid }) => pid)).toEqual([10]);
  expect(groups.find(({ id }) => id === "system")?.processes.map(({ pid }) => pid)).toEqual([20]);
});

test("does not resolve a tie between bundles in the same vendor directory", () => {
  const groups = groupFixture(
    [10, "Tools", "/Applications/Vendor/Tools.app/Contents/MacOS/Tools"],
    [20, "TOOLS", "/Applications/Vendor/TOOLS.app/Contents/MacOS/TOOLS"],
    [30, "Worker (Tools)", "/Applications/Vendor/Helpers/Worker"],
  );
  expect(groups.map(({ processCount }) => processCount)).toEqual([1, 1, 1]);
  expect(groups.find(({ name }) => name === "Worker (Tools)")?.processes[0].pid).toBe(30);
});

test("keeps Helium's renderer in its outer bundle even when Renderer.app is running", () => {
  const groups = groupFixture(
    [
      21,
      "Helium Helper (Renderer)",
      "/Applications/Helium.app/Contents/Frameworks/Helium Helper (Renderer).app/Contents/MacOS/Helium Helper (Renderer)",
    ],
    [20, "Renderer", "/Applications/Renderer.app/Contents/MacOS/Renderer"],
    [10, "Helium", "/Applications/Helium.app/Contents/MacOS/Helium"],
  );
  expect(groups).toHaveLength(2);
  expect(groups.find(({ name }) => name === "Helium")?.processes.map(({ pid }) => pid)).toEqual([
    10, 21,
  ]);
  expect(groups.find(({ name }) => name === "Renderer")?.processes.map(({ pid }) => pid)).toEqual([
    20,
  ]);
});

test("gives the outer app precedence over a nested app and a known alias suffix", () => {
  const groups = groupFixture(
    [
      10,
      "Worker (Hoorse)",
      "/Applications/Editor.app/Contents/Helpers/Worker (Hoorse).app/Contents/MacOS/Worker",
    ],
    [20, "Hoorse", "/Applications/Hoorse.app/Contents/MacOS/Hoorse"],
    [30, "Editor", "/Applications/Editor.app/Contents/MacOS/Editor"],
  );
  expect(groups.map(({ name, processCount }) => [name, processCount])).toEqual([
    ["Editor", 2],
    ["Hoorse", 1],
  ]);
});

test.each([
  "/Applications",
  "/Users/testuser/Applications",
  "/Applications/Utilities",
  "/System/Applications",
  "/usr/local",
  "/opt/homebrew",
  "/Users/testuser",
  "/Volumes/Backup/Applications",
])("does not infer a vendor from %s", (root) => {
  const groups = groupFixture(
    [10, "Tools", "/opt/vendor/Tools.app/Contents/MacOS/Tools"],
    [20, "Tools", root + "/Tools.app/Contents/MacOS/Tools"],
    [30, "Worker (Tools)", root + "/Unrelated/Worker"],
  );
  expect(groups.map(({ processCount }) => processCount)).toEqual([1, 1, 1]);
  expect(groups.find(({ processes }) => processes[0].pid === 30)?.name).not.toBe("Tools");
});

test("still infers the owner of an unowned suffix helper outside any app", () => {
  const groups = groupFixture(
    [20, "Helper (OCI)", "/opt/vendor/Helpers/Worker"],
    [10, "opencode", "/usr/local/bin/opencode"],
  );
  expect(groups).toHaveLength(1);
  expect(groups[0].name).toBe("OpenCode");
  expect(groups[0].processes.map(({ pid }) => pid)).toEqual([10, 20]);
});

test("checks aliases and system paths before extension links, then extension links before suffixes", () => {
  const owner = (id: string) => (id === "vendor.worker" ? "/Applications/Editor.app" : null);
  const groups = groupFixtureWithOwner(
    owner,
    [10, "Hoorse", "/Applications/Hoorse.app/Contents/MacOS/Hoorse"],
    [
      20,
      "Worker (Hoorse)",
      "/Library/SystemExtensions/vendor.worker.systemextension/Contents/MacOS/Worker",
    ],
    [30, "oci", "/Library/SystemExtensions/vendor.worker.systemextension/Contents/MacOS/oci"],
    [40, "Worker (Hoorse)", "/System/Library/Extensions/vendor.worker.appex/Contents/MacOS/Worker"],
  );
  const byPid = new Map(
    groups.flatMap(({ name, processes }) => processes.map(({ pid }) => [pid, name])),
  );
  expect(byPid).toEqual(
    new Map([
      [10, "Hoorse"],
      [20, "Editor"],
      [30, "OpenCode"],
      [40, "macOS (system)"],
    ]),
  );
});

test("keeps distinct outer bundles even if their basenames share an explicit alias", () => {
  const groups = groupFixture(
    [10, "Hoorse", "/Applications/Hoorse.app/Contents/MacOS/Hoorse"],
    [20, "Hoorse", "/Users/testuser/Applications/Hoorse.app/Contents/MacOS/Hoorse"],
  );
  expect(groups).toHaveLength(2);
  expect(groups[0].id).not.toBe(groups[1].id);
  expect(groups.map(({ processCount }) => processCount)).toEqual([1, 1]);
});
