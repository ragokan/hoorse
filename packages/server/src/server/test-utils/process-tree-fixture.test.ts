import { spawn } from "node:child_process";
import { afterEach, describe, expect, test } from "bun:test";
import {
  cleanUpProcessTrees,
  createProcessOwnership,
  expectAllStopped,
  ForeignProcessError,
  isProcessRunning,
  ProcessTreeStartError,
  readProcessIdentity,
  startProcessTree,
  withOwnedProcessKill,
  type OwnedHandle,
  type ProcessOwnershipDeps,
  type ProcessSignal,
} from "./process-tree-fixture.js";

afterEach(cleanUpProcessTrees);

// Identity reads answer from a queue per pid, in order; a read nobody scripted fails the test.
function scriptedDeps(identities: Record<number, Array<string | null>>) {
  const kills: Array<[number, ProcessSignal]> = [];
  const reads: number[] = [];
  const deps: ProcessOwnershipDeps = {
    readIdentity: async (pid) => {
      reads.push(pid);
      const queue = identities[pid];
      if (!queue || queue.length === 0) throw new Error(`unscripted identity read for ${pid}`);
      return queue.shift() ?? null;
    },
    kill: (pid, signal) => {
      kills.push([pid, signal]);
    },
  };
  return { deps, kills, reads };
}

function recordingHandle(pid: number): { handle: OwnedHandle; signals: Array<string | undefined> } {
  const signals: Array<string | undefined> = [];
  return {
    handle: {
      pid,
      kill: (signal) => {
        signals.push(signal);
        return true;
      },
    },
    signals,
  };
}

describe("process ownership", () => {
  test("cleanup signals a descendant whose identity still matches the one recorded at registration", async () => {
    const { deps, kills } = scriptedDeps({ 100: ["birth-A", "birth-A"] });
    const ownership = createProcessOwnership(deps);

    await ownership.registerDescendant(100);
    await ownership.cleanUp();

    expect(kills).toEqual([[100, "SIGKILL"]]);
  });

  test("never replaces the identity recorded at registration", async () => {
    // The pid now belongs to a different process, born later, and keeps answering birth-B.
    // Reading it again at a second registration must not adopt it as ours.
    const { deps, kills, reads } = scriptedDeps({ 100: ["birth-A", "birth-B", "birth-B"] });
    const ownership = createProcessOwnership(deps);

    await ownership.registerDescendant(100);
    await ownership.registerDescendant(100);
    await ownership.cleanUp();

    expect(reads).toEqual([100, 100]); // registration once, cleanup once
    expect(kills).toEqual([]);
  });

  test("leaves a pid alone when no process has it at cleanup", async () => {
    const { deps, kills } = scriptedDeps({ 100: ["birth-A", null] });
    const ownership = createProcessOwnership(deps);

    await ownership.registerDescendant(100);
    await ownership.cleanUp();

    expect(kills).toEqual([]);
  });

  test("does not own a descendant that is already gone at registration", async () => {
    const { deps, kills } = scriptedDeps({ 100: [null] });
    const ownership = createProcessOwnership(deps);

    await ownership.registerDescendant(100);

    expect(ownership.isOwned(100)).toBe(false);
    await ownership.cleanUp();
    expect(kills).toEqual([]);
  });

  test("an owner that exits on purpose is neither owned nor signalled", async () => {
    const { deps, kills } = scriptedDeps({});
    const ownership = createProcessOwnership(deps);
    const { handle, signals } = recordingHandle(200);

    ownership.registerOwner(handle, { exitsOnPurpose: true });

    expect(ownership.isOwned(200)).toBe(false);
    expect(() => ownership.signalOwned(200, "SIGCONT")).toThrow(ForeignProcessError);
    await ownership.cleanUp();
    expect(signals).toEqual([]);
    expect(kills).toEqual([]);
  });

  test("registers the owner's handle before anything fallible, so cleanup kills it after a failed identity read", async () => {
    const kills: Array<[number, ProcessSignal]> = [];
    const ownership = createProcessOwnership({
      readIdentity: async () => {
        throw new Error("identity source unavailable");
      },
      kill: (pid, signal) => {
        kills.push([pid, signal]);
      },
    });
    const { handle, signals } = recordingHandle(200);

    ownership.registerOwner(handle, { exitsOnPurpose: false });
    await expect(ownership.registerDescendant(201)).rejects.toThrow("identity source unavailable");

    expect(ownership.isOwned(200)).toBe(true);
    expect(ownership.isOwned(201)).toBe(true); // owned from registration on, though unverifiable
    await ownership.cleanUp();
    expect(signals).toEqual(["SIGKILL"]);
    expect(kills).toEqual([]); // 201 has no recorded identity to check
  });

  test("forwards a signal to an owned pid and refuses every other pid before kill runs", () => {
    const { deps, kills } = scriptedDeps({});
    const ownership = createProcessOwnership(deps);
    ownership.registerOwner(recordingHandle(300).handle, { exitsOnPurpose: false });

    ownership.signalOwned(300, "SIGCONT");
    expect(() => ownership.signalOwned(1, "SIGKILL")).toThrow(ForeignProcessError);
    expect(() => ownership.signalOwned(301, "SIGKILL")).toThrow(ForeignProcessError);

    expect(kills).toEqual([[300, "SIGCONT"]]);
    expect(ownership.takeRefusedPids()).toEqual([1, 301]);
    expect(ownership.takeRefusedPids()).toEqual([]);
  });
});

describe("withOwnedProcessKill", () => {
  test("fails the run when a pid the fixture did not start is signalled, even if the error is swallowed", async () => {
    // A process the fixture never registered. SIGCONT is harmless if the guard ever let it through.
    const foreign = spawn("sleep", ["30"], { stdio: "ignore" });
    try {
      const run = withOwnedProcessKill(async () => {
        try {
          process.kill(foreign.pid!, "SIGCONT");
        } catch {
          // Production code may swallow the refusal; the helper still fails the run.
        }
      });

      await expect(run).rejects.toThrow();
      expect(isProcessRunning(foreign.pid!)).toBe(true);
    } finally {
      foreign.kill("SIGKILL");
    }
  });
});

describe("process identity", () => {
  test("is stable across reads of a live process and null once it is gone", async () => {
    const child = spawn("sleep", ["30"], { stdio: "ignore" });
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    try {
      const first = await readProcessIdentity(child.pid!);
      const second = await readProcessIdentity(child.pid!);
      expect(first).not.toBeNull();
      expect(second).toBe(first);
    } finally {
      child.kill("SIGKILL");
    }
    await exited;

    expect(await readProcessIdentity(child.pid!)).toBeNull();
  });
});

describe("startProcessTree", () => {
  test("cleans up every level that started when a deeper level never does", async () => {
    // Level 2 is never started; level 1 is, and its pid file appears. Both started processes
    // must be dead after the failure, without the test calling cleanup.
    const failure = await startProcessTree({
      depth: 2,
      detachedLevels: [],
      ignoreSigterm: false,
      neverStartLevel: 2,
      readyTimeoutMs: 500,
    }).then(
      () => null,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(ProcessTreeStartError);
    const { startedPids, message } = failure as ProcessTreeStartError;
    expect(message).toContain("tree did not start every level in time");
    expect(startedPids).toHaveLength(2); // the owner and level 1
    await expectAllStopped(startedPids, "a level that started survived the failed startup");
  });

  test("cleanup kills every level of a started tree, including a setsid grandchild", async () => {
    const { pids } = await startProcessTree({
      depth: 2,
      detachedLevels: [2],
      ignoreSigterm: false,
    });
    await cleanUpProcessTrees();

    await expectAllStopped(pids, "cleanup left a level");
  });
});
