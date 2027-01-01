import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { waitFor } from "../../../../test-utils/bun";
import { isProcessRunning } from "../../../../test-utils/process-liveness";
import {
  cleanUpAfterTest,
  spawnTestProcess,
  testDirectory,
} from "../../../cli/tests/helpers/cleanup.js";
import {
  collectProcessTree,
  groupChildrenByParent,
  killProcessTree,
  orderForSignalling,
  type ProcessTree,
} from "./process-tree.js";

// Kills what a test started and everything below it.
afterEach(cleanUpAfterTest);

// One node of a process tree. Level 0 is the owner the test spawns; each level writes its pid to
// `level-<n>.pid` and starts the next level, until `depth`. Levels in `detachedLevels` start in
// their own session, which a process-group kill cannot reach. Each ends by itself after a minute, so
// a level that a failed kill cut off from the test does not stay behind.
const treeNodeSource = `
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const config = JSON.parse(process.env.TREE_FIXTURE);
if (config.ignoreSigterm) process.on("SIGTERM", () => {});
fs.writeFileSync(path.join(config.dir, "level-" + config.level + ".pid"), String(process.pid));
if (config.level < config.depth) {
  const level = config.level + 1;
  spawn(process.execPath, [__filename], {
    stdio: "ignore",
    detached: config.detachedLevels.includes(level),
    env: { ...process.env, TREE_FIXTURE: JSON.stringify({ ...config, level }) },
  });
}
setTimeout(() => process.exit(), 60_000);
`;

interface ProcessTreeOptions {
  /** Number of levels below the owner. */
  depth: number;
  detachedLevels: number[];
  ignoreSigterm: boolean;
}

/** Starts a real process tree and returns its pids by level, owner first. */
async function startProcessTree(options: ProcessTreeOptions): Promise<number[]> {
  const dir = await testDirectory("hoorse-server-process-tree-");
  const script = join(dir, "tree-node.cjs");
  await writeFile(script, treeNodeSource);
  spawnTestProcess(process.execPath, [script], {
    stdio: "ignore",
    env: { ...process.env, TREE_FIXTURE: JSON.stringify({ ...options, dir, level: 0 }) },
  });
  const pids: number[] = [];
  await waitFor(
    async () => {
      pids.length = 0;
      for (let level = 0; level <= options.depth; level += 1)
        pids.push(Number(await readFile(join(dir, `level-${level}.pid`), "utf8")));
      expect(running(pids)).toEqual(pids);
    },
    { timeout: 5_000, interval: 50 },
  );
  return pids;
}

const running = (pids: number[]) => pids.filter((pid) => pid > 1 && isProcessRunning(pid));

/** Signals only the tree's own pids: a wrong one never reaches a process the test did not start. */
const signalOnly = (pids: number[]) => (pid: number, signal: NodeJS.Signals | number) => {
  if (!pids.includes(pid))
    throw new Error(`refused to signal pid ${pid}: the test did not start it`);
  process.kill(pid, signal);
};

type Signalled = Array<{ pid: number; signal: NodeJS.Signals | number }>;

function errnoError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code });
}

describe("collectProcessTree", () => {
  test("maps each level to its direct children, including a setsid grandchild", async () => {
    const pids = await startProcessTree({
      depth: 2,
      detachedLevels: [2],
      ignoreSigterm: false,
    });

    const tree = await collectProcessTree(pids[0]);

    expect(tree).toEqual(
      new Map([
        [pids[0], [pids[1]]],
        [pids[1], [pids[2]]],
        [pids[2], []],
      ]),
    );
  });

  test("returns only the root for a pid that has exited", async () => {
    const exited = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
    const exitedPid = exited.pid!;
    await new Promise<void>((resolve) => exited.once("exit", () => resolve()));

    expect(await collectProcessTree(exitedPid)).toEqual(new Map([[exitedPid, []]]));
  });

  test("does not list the parent of the root", async () => {
    const pids = await startProcessTree({
      depth: 2,
      detachedLevels: [],
      ignoreSigterm: false,
    });

    const tree = await collectProcessTree(pids[1]);

    expect([...tree.keys()]).toEqual([pids[1], pids[2]]);
  });

  for (const pid of [0, -1, 1, 1.5, Number.NaN]) {
    test(`rejects ${pid}, which would signal a group, every process or init's tree`, async () => {
      await expect(collectProcessTree(pid)).rejects.toThrow("pid must be a positive integer");
    });
  }
});

describe("orderForSignalling", () => {
  // A process only sees its own children die, so signalling it before them is what keeps a shell
  // waiting on a child from running its next command.
  test("signals the root, then each level below it", () => {
    // Root 10 with children 11 and 12; 12 has child 13.
    const tree: ProcessTree = new Map([
      [10, [11, 12]],
      [11, []],
      [12, [13]],
      [13, []],
    ]);

    expect(orderForSignalling(tree, 10)).toEqual([10, 11, 12, 13]);
  });

  test("follows the tree, not ascending pid, once a pid has wrapped", () => {
    // Root 5000 started child 300, which started 301: the smaller pids must not come first.
    const tree: ProcessTree = new Map([
      [5000, [300]],
      [300, [301]],
      [301, []],
    ]);

    expect(orderForSignalling(tree, 5000)).toEqual([5000, 300, 301]);
  });
});

describe("groupChildrenByParent", () => {
  test("groups entries by ppid and keeps their other fields", () => {
    const entries = [
      { pid: 2, ppid: 1, label: "a" },
      { pid: 3, ppid: 1, label: "b" },
      { pid: 4, ppid: 2, label: "c" },
    ];

    expect(groupChildrenByParent(entries)).toEqual(
      new Map([
        [1, [entries[0], entries[1]]],
        [2, [entries[2]]],
      ]),
    );
  });
});

describe("killProcessTree", () => {
  test("signals every member of a real tree, each before the processes it started", async () => {
    const pids = await startProcessTree({
      depth: 2,
      detachedLevels: [2],
      ignoreSigterm: false,
    });
    const signalled: Signalled = [];

    await killProcessTree(pids[0], "SIGCONT", {
      signalPid: (pid, signal) => {
        signalled.push({ pid, signal });
      },
    });

    // A chain: each process is signalled before the one it started.
    expect(signalled).toEqual(pids.map((pid) => ({ pid, signal: "SIGCONT" })));
  });

  test("keeps going past a member that already exited", async () => {
    const pids = await startProcessTree({
      depth: 2,
      detachedLevels: [],
      ignoreSigterm: false,
    });
    const reached: number[] = [];

    await killProcessTree(pids[0], "SIGCONT", {
      signalPid: (pid) => {
        reached.push(pid);
        if (pid === pids[1]) throw errnoError("ESRCH");
      },
    });

    expect(reached.sort((a, b) => a - b)).toEqual([...pids].sort((a, b) => a - b));
  });

  // A cleanup must reach every process it captured: one that refuses its signal (EPERM) must not
  // spare the processes after it, which may be the ones a group kill cannot reach.
  test("signals every member even when each one refuses, then rejects with the first refusal", async () => {
    const pids = await startProcessTree({
      depth: 2,
      detachedLevels: [],
      ignoreSigterm: false,
    });
    const first = errnoError("EPERM");
    const reached: number[] = [];

    await expect(
      killProcessTree(pids[0], "SIGCONT", {
        signalPid: (pid) => {
          reached.push(pid);
          throw pid === pids[0] ? first : errnoError("EPERM");
        },
      }),
    ).rejects.toBe(first);

    expect(reached).toEqual(pids);
  });

  test("rejects an unknown signal and leaves the process running", async () => {
    const [owner] = await startProcessTree({
      depth: 0,
      detachedLevels: [],
      ignoreSigterm: false,
    });

    await expect(
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the test passes a signal name the type excludes on purpose; killProcessTree must reject it
      killProcessTree(owner, "SIGNOPE" as NodeJS.Signals, { signalPid: signalOnly([owner]) }),
    ).rejects.toThrow();

    expect(isProcessRunning(owner)).toBe(true);
  });

  test("still signals the root when the process list cannot be read", async () => {
    // A child exists, so a readable `ps` would signal it as well as the root.
    const pids = await startProcessTree({
      depth: 1,
      detachedLevels: [],
      ignoreSigterm: false,
    });
    const reached: number[] = [];
    const originalPath = process.env.PATH;
    process.env.PATH = "/nonexistent-hoorse-path";
    try {
      await killProcessTree(pids[0], "SIGCONT", {
        signalPid: (pid) => {
          reached.push(pid);
        },
      });
    } finally {
      process.env.PATH = originalPath;
    }

    expect(reached).toEqual([pids[0]]);
  });

  test("does not use the output of a ps that failed", async () => {
    const pids = await startProcessTree({
      depth: 1,
      detachedLevels: [],
      ignoreSigterm: false,
    });
    // A killed or failing ps may leave part of a table; only the root is signalled then.
    const fake = await mkdtemp(join(tmpdir(), "hoorse-fake-ps-"));
    await writeFile(join(fake, "ps"), `#!/bin/sh\necho "${pids[1]} ${pids[0]}"\nexit 1\n`, {
      mode: 0o755,
    });
    const reached: number[] = [];
    const originalPath = process.env.PATH;
    process.env.PATH = fake;
    try {
      await killProcessTree(pids[0], "SIGCONT", {
        signalPid: (pid) => {
          reached.push(pid);
        },
      });
    } finally {
      process.env.PATH = originalPath;
      await rm(fake, { recursive: true, force: true });
    }
    expect(reached).toEqual([pids[0]]);
  });

  test("kills a tree whose levels ignore SIGTERM when given SIGKILL", async () => {
    const pids = await startProcessTree({
      depth: 2,
      detachedLevels: [1],
      ignoreSigterm: true,
    });

    await killProcessTree(pids[0], "SIGKILL", { signalPid: signalOnly(pids) });

    await waitFor(() => expect(running(pids)).toEqual([]), {
      timeout: 5_000,
    });
  });

  for (const pid of [0, -1, 1, Number.NaN]) {
    test(`rejects ${pid} without signalling anything`, async () => {
      const signalled: Signalled = [];

      await expect(
        killProcessTree(pid, "SIGKILL", {
          signalPid: (target, signal) => {
            signalled.push({ pid: target, signal });
          },
        }),
      ).rejects.toThrow("pid must be a positive integer");

      expect(signalled).toEqual([]);
    });
  }
});
