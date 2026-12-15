import { expect, test } from "bun:test";
import { startService } from "./fixture-service.js";
import { callTool } from "./fixture-tools.js";
import { callRPC } from "./fixture-rpc.js";
import { eventually } from "../../test-utils/fixtures";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { problems, rootSession } from "./subagent-fixture.js";

// Bun caps a process at 256 in-flight fetches (BUN_CONFIG_MAX_HTTP_REQUESTS) and queues the rest.
// An event stream holds its slot for as long as it is open, so a stream per watched child let a
// busy host fill every slot: then no plugin RPC that reads its own server could finish, nor
// OpenCode's own fetches. The fixture lowers the cap so a few children reach it.
async function answersWithin(ms: number, call: Promise<unknown>) {
  const timeout = Symbol("timeout");
  const result = await Promise.race([call, Bun.sleep(ms).then(() => timeout)]);
  return result !== timeout;
}

test("watched local children share one own-service event stream and leave fetch capacity for RPCs", async () => {
  const children = 10;
  const service = await startService({
    problems: true,
    workerPermissions: [{ action: "shell", resource: "*", effect: "ask" }],
    countEventSubscriptions: true,
    env: { BUN_CONFIG_MAX_HTTP_REQUESTS: "10" },
  });
  try {
    const parent = await rootSession(service);
    // Every child stops at a permission request: running, watched, and with no model call open.
    for (let index = 0; index < children; index++)
      service.worker[index] = {
        toolCalls: [{ name: "shell", args: { command: `printf child-${index}` } }],
      };
    expect(
      await answersWithin(5_000, callRPC(service, "sessions.pending.list", { sessions: [] })),
    ).toBe(true);
    const baseline = (await service.eventSubscriptions()).open;
    for (let index = 0; index < children; index++) {
      const launch = callTool(service.client, parent.id, "subagent", {
        agent: "worker",
        description: `Waiting child ${index}`,
        prompt: "Ask for the shell tool",
        permanent: true,
      });
      // Before the fix the launch that takes the last slot never returns.
      if (!(await answersWithin(20_000, launch)))
        throw new Error(
          `Launch ${index} stalled with ${JSON.stringify(await service.eventSubscriptions())} own-service event streams open`,
        );
    }
    await eventually(async () => {
      const launched = (await service.client.session.list({ parentID: parent.id })).data;
      expect(launched).toHaveLength(children);
      for (const child of launched)
        expect(await service.client.permission.list({ sessionID: child.id })).toHaveLength(1);
    }, 20_000);
    const counts = await service.eventSubscriptions();
    expect(counts.open).toBeLessThanOrEqual(baseline + 1);
    expect(
      await answersWithin(5_000, callRPC(service, "sessions.pending.list", { sessions: [] })),
    ).toBe(true);
    expect(await problems(service, "own_service.stalled")).toHaveLength(0);
  } finally {
    await service.close();
  }
}, 90_000);

test("watched children in different folders share the one own-service event stream", async () => {
  // OpenCode evaluates a fresh plugin copy per Location, each with its own own-service client.
  const service = await startService({ recordEventStreams: true });
  // Children stay running on a held model reply: no permission notice wakes a parent, which would
  // take the scripted turn meant for the next launch.
  const hold = Promise.withResolvers<void>();
  try {
    const parents: { id: string }[] = [];
    for (const name of ["alpha", "beta"]) {
      const directory = join(service.directory, name);
      await mkdir(directory);
      parents.push(await service.client.session.create({ location: { directory } }));
    }
    let index = 0;
    for (const parent of parents)
      for (let launched = 0; launched < 2; launched++) {
        service.worker[index] = { text: "Held child", responseGate: hold.promise };
        index++;
        await callTool(service.client, parent.id, "subagent", {
          agent: "worker",
          description: `Running child ${index}`,
          prompt: "Wait for the held reply",
          permanent: true,
        });
      }
    await eventually(async () => {
      const active = await service.client.session.active();
      for (const parent of parents) {
        const children = (await service.client.session.list({ parentID: parent.id })).data;
        expect(children).toHaveLength(2);
        for (const child of children) expect(active[child.id]).toBeDefined();
      }
      const own = (await service.eventStreams()).filter(([key]) => key.startsWith("own:"));
      expect(own.reduce((sum, [, subscribers]) => sum + subscribers, 0)).toBe(4);
    }, 30_000);
    const own = (await service.eventStreams()).filter(([key]) => key.startsWith("own:"));
    expect(own.map(([, subscribers]) => subscribers)).toEqual([4]);
  } finally {
    hold.resolve();
    await service.close();
  }
}, 120_000);
