import { expect, test } from "bun:test";
import {
  cpuTime,
  machineId,
  parseIdentity,
  parseSample,
  remoteSnapshot,
  RemoteMachines,
} from "./remote.js";
import { exitReason, REMOTE_SCRIPT, type SshChild } from "./ssh.js";

const IDENTITY = `@@uname
Darwin
@@uuid
      "IOPlatformUUID" = "0E476AE9-C9A8-55C5-9422-9F554CFE8CB9"
@@product
      "product-name" = <"Mac mini (M6)">
@@sysctl
hw.model: Mac18,5
hw.memsize: 17179869184
hw.logicalcpu: 12
`;

function sample({ user = "0:02.86", system = "0:01.07", top = true } = {}) {
  return `@@clock
1796655202
@@sysctl
kern.boottime: { sec = 1796651437, usec = 191589 } Mon Dec  7 16:50:37 2026
vm.loadavg: { 1.86 2.87 2.45 }
vm.swapusage: total = 2048.00M  used = 604.25M  free = 1443.75M  (encrypted)
hw.memsize: 17179869184
@@vm
Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                    60207.
Pages speculative:                             13897.
Pages wired down:                             102666.
"Translation faults":                       30667512.
File-backed pages:                            642214.
Pages occupied by compressor:                  74113.
@@df
Filesystem   1024-blocks      Used Available Capacity  Mounted on
/dev/disk3s5   239311296 127110356  86797380    60%    /System/Volumes/Data
@@ps
    1  18176   0:04.93   0:16.02 Mon Dec  7 16:50:40 2026     /sbin/launchd
  578 167072   ${user}   ${system} Mon Dec  7 16:50:51 2026     /Applications/Ardia.app/Contents/MacOS/Ardia
  814  84624   0:00.27   0:00.07 Mon Dec  7 16:50:54 2026     /Applications/Ardia.app/Contents/Frameworks/Helpers/Chromium Helper (Renderer).app/Contents/MacOS/Chromium Helper (Renderer)
  116    944   0:00.01   0:00.01 Mon Dec  7 16:50:47 2026     endpointsecurityd
 1795      0   0:00.00   0:00.00 Mon Dec  7 17:02:06 2026     <defunct>
@@top
${
  top
    ? `Processes: 650 total, 4 running, 646 sleeping, 2687 threads
2026/12/07 17:51:11
PhysMem: 12G used (1575M wired, 1247M compressor), 3062M unused.

PID    MEM
1      12M
578    153M
814    1248K+
`
    : ""
}`;
}

test("reads a Mac's identity and refuses another OS", () => {
  expect(parseIdentity("buildbox", IDENTITY)).toEqual({
    id: machineId("0e476ae9-c9a8-55c5-9422-9f554cfe8cb9"),
    model: "Mac mini (M6)",
    cores: 12,
  });
  expect(machineId("0E476AE9-C9A8-55C5-9422-9F554CFE8CB9")).toMatch(/^[a-f0-9]{32}$/);
  expect(() => parseIdentity("box", "@@uname\nLinux\n@@uuid\n@@product\n@@sysctl\n")).toThrow(
    "Machine reads Macs; box runs Linux",
  );
});

test("parses one sample the way the native read reports it", () => {
  const { hardware, load, processes } = parseSample(sample(), 0);
  expect(load).toEqual([1.86, 2.87, 2.45]);
  expect(hardware).toEqual({
    uptime: 3765,
    memory: {
      total: 17179869184,
      used: 17179869184 - (60207 + 642214) * 16384,
      wired: 102666 * 16384,
      compressed: 74113 * 16384,
    },
    disk: { total: 239311296 * 1024, used: 127110356 * 1024, free: 114893762560 },
    swap: { total: 2048 * 1024 ** 2, used: 604.25 * 1024 ** 2 },
  });
  expect([...processes.keys()]).toEqual([1, 578, 814, 116]);
  expect(processes.get(578)?.memory).toBe(153 * 1024 ** 2);
  expect(processes.get(814)).toMatchObject({
    name: "Chromium Helper (Renderer)",
    memory: 1248 * 1024,
  });
  expect(processes.get(116)).toMatchObject({
    name: "endpointsecurityd",
    path: "",
    memory: 944 * 1024,
  });
  expect(() => parseSample("@@clock\n1\n", 0)).toThrow("Could not read the boot time");
});

test("a sample without top's section reads each process's resident size and says so", () => {
  const identity = parseIdentity("buildbox", IDENTITY);
  const sections = parseSample(sample({ top: false }), 0);
  expect(sections.processes.get(578)?.memory).toBe(167072 * 1024);
  expect(sections.processes.get(814)?.memory).toBe(84624 * 1024);
  const resident = remoteSnapshot({
    identity,
    current: sections,
    previous: undefined,
    sort: "memory",
  });
  expect(resident.residentMemory).toBe(true);
  expect(resident.groups.find((group) => group.name === "Ardia")?.memory).toBe(
    (167072 + 84624) * 1024,
  );
  // With top's footprints the snapshot carries no flag.
  const footprints = remoteSnapshot({
    identity,
    current: parseSample(sample(), 0),
    previous: undefined,
    sort: "memory",
  });
  expect(footprints).not.toHaveProperty("residentMemory");
});

test("reads ps CPU times in nanoseconds", () => {
  expect(cpuTime("0:04.93")).toBe(4_930_000_000n);
  expect(cpuTime("293:05.53")).toBe(17_585_530_000_000n);
});

test("derives machine and app CPU from two samples", () => {
  const identity = parseIdentity("buildbox", IDENTITY);
  const previous = parseSample(sample(), 0);
  const first = remoteSnapshot({ identity, current: previous, previous: undefined, sort: "cpu" });
  expect(first.cpu.total).toBeNull();
  expect(first.model).toBe("Mac mini (M6)");
  const current = parseSample(sample({ user: "0:03.16", system: "0:01.13" }), 3000);
  const snapshot = remoteSnapshot({ identity, current, previous, sort: "cpu" });
  expect(snapshot.cpu.user).toBeCloseTo((100 * 0.3) / (3 * 12));
  expect(snapshot.cpu.system).toBeCloseTo((100 * 0.06) / (3 * 12));
  const ardia = snapshot.groups.find((group) => group.name === "Ardia");
  expect(ardia).toMatchObject({
    processCount: 2,
    iconKey: null,
    memory: 153 * 1024 ** 2 + 1248 * 1024,
  });
  expect(ardia?.cpu).toBeCloseTo(12);
  expect(snapshot.groups.map((group) => group.name)).toContain("macOS (system)");
});

test("reports ssh's last error line as the reason", () => {
  const timedOut = "ssh: connect to host 100.64.0.10 port 22: Operation timed out\n";
  expect(exitReason("box", 255, timedOut)).toBe(
    "box: connect to host 100.64.0.10 port 22: Operation timed out",
  );
  expect(exitReason("box", 255, "Warning: x\nuser@box: Permission denied (publickey).\n\n")).toBe(
    "box: user@box: Permission denied (publickey).",
  );
  expect(exitReason("box", 0, "")).toBe("Lost the SSH session to box (exit 0)");
});

// A command answered "hang" gets no reply.
type Answer = string;

class FakeSsh implements SshChild {
  readonly commands: string[] = [];
  ended = false;
  killed = false;
  readonly stdout: ReadableStream<Uint8Array<ArrayBuffer>>;
  readonly stderr: ReadableStream<Uint8Array<ArrayBuffer>>;
  readonly exited: Promise<number>;
  private out!: ReadableStreamDefaultController<Uint8Array>;
  private err!: ReadableStreamDefaultController<Uint8Array>;
  private exit!: (code: number) => void;
  private done = false;

  constructor(private readonly answer: (command: string) => Answer) {
    this.stdout = new ReadableStream({ start: (controller) => void (this.out = controller) });
    this.stderr = new ReadableStream({ start: (controller) => void (this.err = controller) });
    this.exited = new Promise((resolve) => (this.exit = resolve));
  }

  readonly stdin = {
    write: (chunk: string) => {
      if (chunk === REMOTE_SCRIPT) return chunk.length;
      const command = chunk.trim();
      this.commands.push(command);
      const answer = this.answer(command);
      if (answer !== "hang") queueMicrotask(() => this.send(answer + "@@end\n"));
      return chunk.length;
    },
    flush: () => 0,
    end: () => {
      this.ended = true;
      this.finish(0);
      return 0;
    },
    start: () => {},
    ref: () => {},
    unref: () => {},
  };

  kill() {
    this.killed = true;
    this.finish(143);
  }

  send(text: string) {
    if (!this.done) this.out.enqueue(new TextEncoder().encode(text));
  }

  finish(code: number, stderr = "") {
    if (this.done) return;
    this.done = true;
    if (stderr) this.err.enqueue(new TextEncoder().encode(stderr));
    this.out.close();
    this.err.close();
    this.exit(code);
  }
}

function machines(
  answer: (command: string) => Answer,
  options: {
    destinations?: string[];
    idleMs?: number;
    timeoutMs?: number;
    now?: () => number;
  } = {},
) {
  const spawned: FakeSsh[] = [];
  const remote = new RemoteMachines({
    destinations: () => options.destinations ?? ["buildbox"],
    spawn: () => {
      const child = new FakeSsh(answer);
      spawned.push(child);
      return child;
    },
    idleMs: options.idleMs ?? 60_000,
    timeoutMs: options.timeoutMs ?? 40,
    retryMs: 1000,
    ...(options.now ? { now: options.now } : {}),
  });
  return { remote, spawned };
}

function answers(command: string): Answer {
  return command === "identity" ? IDENTITY : sample();
}

test("reuses one session for every read and closes it when the last watcher leaves", async () => {
  const { remote, spawned } = machines(answers);
  const one = {};
  const two = {};
  const first = await remote.snapshot("buildbox", one, "memory");
  expect(first.reason).toBeNull();
  expect(first.snapshot?.model).toBe("Mac mini (M6)");
  await remote.snapshot("buildbox", two, "memory");
  await remote.snapshot("buildbox", one, "cpu");
  expect(spawned).toHaveLength(1);
  expect(spawned[0].commands).toEqual(["identity", "sample", "sample", "sample"]);
  remote.release(one);
  expect(spawned[0].ended).toBe(false);
  remote.release(two);
  expect(spawned[0].ended).toBe(true);
  await remote.snapshot("buildbox", one, "memory");
  expect(spawned).toHaveLength(2);
  remote.close();
  expect(spawned[1].ended).toBe(true);
});

test("coalesces concurrent samples while keeping each watcher's baseline", async () => {
  let now = 0;
  const samples = [
    sample(),
    sample({ user: "0:03.16", system: "0:01.13" }),
    sample({ user: "0:03.22", system: "0:01.13" }),
  ];
  let sampleIndex = 0;
  const { remote, spawned } = machines(
    (command) =>
      command === "identity" ? IDENTITY : samples[Math.min(sampleIndex++, samples.length - 1)],
    { now: () => now },
  );
  const one = {};
  const two = {};
  const [first, second] = await Promise.all([
    remote.snapshot("buildbox", one, "cpu"),
    remote.snapshot("buildbox", two, "cpu"),
  ]);
  expect(first.snapshot?.cpu.total).toBeNull();
  expect(second.snapshot?.cpu.total).toBeNull();
  expect(spawned[0].commands).toEqual(["identity", "sample"]);

  now = 3000;
  const nextOnOne = await remote.snapshot("buildbox", one, "cpu");
  expect(nextOnOne.snapshot?.cpu.user).toBeCloseTo((100 * 0.3) / (3 * 12));

  now = 6000;
  const nextOnTwo = await remote.snapshot("buildbox", two, "cpu");
  expect(spawned[0].commands).toEqual(["identity", "sample", "sample", "sample"]);
  expect(nextOnTwo.snapshot?.cpu.user).toBeCloseTo((100 * 0.36) / (6 * 12));
  remote.close();
});

test("closes a session nobody reads, and lists a known machine without connecting", async () => {
  const { remote, spawned } = machines(answers, { idleMs: 20 });
  const id = machineId("0E476AE9-C9A8-55C5-9422-9F554CFE8CB9");
  expect(await remote.list()).toEqual([{ id, name: "buildbox", remote: "buildbox" }]);
  expect(spawned[0].commands).toEqual(["identity"]);
  await Bun.sleep(60);
  expect(spawned[0].ended).toBe(true);
  expect(await remote.list()).toEqual([{ id, name: "buildbox", remote: "buildbox" }]);
  expect(spawned).toHaveLength(1);
});

test("a read that times out closes its session and reconnects next time", async () => {
  let hang = true;
  const { remote, spawned } = machines((command) =>
    command === "sample" && hang ? "hang" : answers(command),
  );
  const watcher = {};
  const result = await remote.snapshot("buildbox", watcher, "memory");
  expect(result).toEqual({ snapshot: null, reason: "buildbox did not answer within 1 s" });
  expect(spawned[0].ended).toBe(true);
  hang = false;
  expect((await remote.snapshot("buildbox", watcher, "memory")).snapshot).not.toBeNull();
  expect(spawned).toHaveLength(2);
});

test("a slow sample isn't cut off as idle while it is in flight", async () => {
  const { remote, spawned } = machines(
    (command) => (command === "sample" ? "hang" : answers(command)),
    { idleMs: 20, timeoutMs: 400 },
  );
  const reading = remote.snapshot("buildbox", {}, "memory");
  await Bun.sleep(80);
  expect(spawned[0].ended).toBe(false);
  spawned[0].send(sample() + "@@end\n");
  const result = await reading;
  expect(result.reason).toBeNull();
  expect(result.snapshot?.model).toBe("Mac mini (M6)");
  remote.close();
});

test("an unreachable machine reports why and backs off without blocking", async () => {
  let now = 0;
  const spawned: FakeSsh[] = [];
  const remote = new RemoteMachines({
    destinations: () => ["buildbox"],
    spawn: () => {
      const child = new FakeSsh(() => "hang");
      spawned.push(child);
      queueMicrotask(() =>
        child.finish(255, "ssh: connect to host 100.64.0.10 port 22: Operation timed out\n"),
      );
      return child;
    },
    timeoutMs: 5000,
    retryMs: 1000,
    now: () => now,
  });
  const offline = {
    snapshot: null,
    reason: "buildbox: connect to host 100.64.0.10 port 22: Operation timed out",
  };
  expect(await remote.snapshot("buildbox", {}, "memory")).toEqual(offline);
  expect(await remote.list()).toEqual([{ id: null, name: "buildbox", remote: "buildbox" }]);
  expect(spawned).toHaveLength(1);
  now = 1500;
  expect(await remote.snapshot("buildbox", {}, "memory")).toEqual(offline);
  expect(spawned).toHaveLength(2);
  remote.close();
});

test("refuses a destination the config doesn't name and closes a removed one", async () => {
  let destinations = ["buildbox"];
  const spawned: FakeSsh[] = [];
  const remote = new RemoteMachines({
    destinations: () => destinations,
    spawn: () => {
      const child = new FakeSsh(answers);
      spawned.push(child);
      return child;
    },
  });
  expect(await remote.snapshot("elsewhere", {}, "memory")).toEqual({
    snapshot: null,
    reason: "elsewhere is not one of this host's machines",
  });
  expect(spawned).toHaveLength(0);
  await remote.snapshot("buildbox", {}, "memory");
  destinations = [];
  expect(await remote.list()).toEqual([]);
  expect(spawned[0].ended).toBe(true);
  remote.close();
});
