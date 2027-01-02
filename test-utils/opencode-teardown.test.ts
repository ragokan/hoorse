// How a service and what it started are stopped: the guardian and OpenCode's own teardown.
import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { openCodeEnvironment, startOpenCode } from "./opencode.js";
import { startFakeModel } from "./opencode-model.js";
import { waitFor } from "./bun.js";
import { signalGroup, spawnTestProcess } from "./opencode-process.js";
import { groupMembers } from "./process-groups.js";
import { alive, fixturePID } from "./opencode-fixture-pids.js";
import { removeAfter } from "./remove-after.js";
import { stopping } from "./closing.js";

test("the guardian bounds TERM-resistant process-group teardown and exits itself", async () => {
  const root = await mkdtemp(join(tmpdir(), "opencode-guardian-resistant-"));
  using _removal = removeAfter(root);
  await using child = stopping(
    await spawnTestProcess(
      {
        binary: "/bin/sh",
        args: ["-c", "trap '' TERM; printf ready; while :; do sleep 30; done"],
        stdio: false,
      },
      { env: openCodeEnvironment(root), cwd: root },
    ),
  );
  await new Promise<void>((resolve) => child.stdout.once("data", () => resolve()));
  expect(alive(child.pid)).toBe(true);
  await child.stop();
  expect(alive(child.pid)).toBe(false);
  expect(alive(child.owner.pid!)).toBe(false);
  await waitFor(() => expect(() => process.kill(-child.pid, 0)).toThrow(), { timeout: 5000 });
}, 30_000);

test("the guarded process ends within seconds when its guardian is SIGKILLed", async () => {
  const root = await mkdtemp(join(tmpdir(), "opencode-guardian-killed-"));
  const child = await spawnTestProcess(
    {
      binary: "/bin/sh",
      args: ["-c", "trap '' TERM; printf ready; while :; do sleep 30; done"],
      stdio: false,
    },
    { env: openCodeEnvironment(root), cwd: root },
  );
  try {
    await new Promise<void>((resolve) => child.stdout.once("data", () => resolve()));
    expect(alive(child.pid)).toBe(true);
    // No handler of the guardian's runs: only what the guarded process carries can end it.
    process.kill(child.owner.pid!, "SIGKILL");
    await waitFor(() => expect(alive(child.pid)).toBe(false), { timeout: 8000 });
    await waitFor(() => expect(() => process.kill(-child.pid, 0)).toThrow(), { timeout: 5000 });
  } finally {
    signalGroup(child.pid, "SIGKILL");
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

test.each([false, true])(
  "stop lets native teardown kill a TERM-resistant shell process group (managed=%s)",
  async (managed) => {
    await using cleanup = new AsyncDisposableStack();
    const root = await mkdtemp(join(tmpdir(), "opencode-resistant-"));
    cleanup.defer(() => rm(root, { recursive: true, force: true }));
    const pidFile = join(root, "pid");
    const teardown = join(root, "teardown");
    await mkdir(join(root, "plugin"));
    await writeFile(
      join(root, "plugin/server.mjs"),
      `import {writeFile} from 'node:fs/promises';
export default {id:'slow-teardown',setup(){return async()=>{await new Promise(resolve=>setTimeout(resolve,3200));await writeFile(${JSON.stringify(teardown)},'finished');};}};`,
    );
    const model = startFakeModel({
      turns: [
        {
          toolCalls: [
            {
              name: "shell",
              args: {
                command: `trap '' TERM; printf '%s' $$ > '${pidFile}'; while :; do sleep 30; done`,
                description: "Wait for teardown",
              },
            },
          ],
        },
      ],
    });
    cleanup.defer(() => model.stop());
    const service = await startOpenCode({
      managed,
      config: model.config,
      plugins: [pathToFileURL(join(root, "plugin")).href],
    });
    cleanup.defer(() => service.stop());
    const session = await service.client.session.create({
      location: { directory: service.directory },
      permissions: [{ action: "*", resource: "*", effect: "allow" }],
    });
    await service.client.session.prompt({ sessionID: session.id, text: "Start resistant shell" });
    // The model's turn, OpenCode's tool call and the shell's start take 0.2-0.4 s on a loaded host and
    // over 1 s on a busier one.
    await waitFor(async () => expect(await Bun.file(pidFile).exists()).toBe(true), {
      timeout: 20_000,
    });
    const pid = fixturePID(await Bun.file(pidFile).text());
    cleanup.defer(() => signalGroup(pid, "SIGKILL"));
    expect(alive(pid)).toBe(true);
    await service.stop();
    expect(await Bun.file(teardown).text()).toBe("finished");
    await waitFor(() => expect(alive(pid)).toBe(false), { timeout: 5_000 });
    // The shell's exit says nothing about its group: a member can still be exiting, and that would
    // fail the cleanup's group kill.
    await waitFor(() => expect(groupMembers([pid])).toEqual([]), { timeout: 5_000 });
    expect(alive(service.pid)).toBe(false);
  },
  60_000,
);
