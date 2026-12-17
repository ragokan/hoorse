import { expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { type Fixture } from "./fixture-service.js";
import { sharedServices } from "./shared-service.js";
import { callRPC, toolValue } from "./fixture-rpc.js";
import { callTool } from "./fixture-tools.js";
import {
  expectIdleWithJob,
  holdingJob,
  rootSession,
  runningJobs,
  settled,
} from "./subagent-fixture.js";
import { eventually } from "../../test-utils/fixtures";

const shared = sharedServices();

/**
 * A session that starts a background shell job and ends its turn is idle to `session.active`: native
 * wakes it only when the job finishes. The tree must stay running until then, or Hoorse pushes
 * "finished" for a root whose children are still working.
 */
const done = { settlement: "subtree-v1", running: false, settled: true };
const running = { settlement: "subtree-v1", running: true, settled: false };

async function finishedRoot(service: Fixture) {
  const root = await rootSession(service);
  await service.client.session.prompt({ sessionID: root.id, text: "Say hello" });
  await settled(service, root.id);
  return root;
}

const settlement = (service: Fixture, sessionID: string) =>
  callRPC(service, "sessions.settlement", { sessionID });

test("a native child with a running background job keeps its root running until the job ends", async () => {
  const service = await shared();
  try {
    const root = await finishedRoot(service);
    const child = await service.client.session.create({
      parentID: root.id,
      location: { directory: service.directory },
    });
    // Control: the tree is settled while the child has nothing to do.
    expect(await settlement(service, root.id)).toEqual(done);

    const job = holdingJob(service, "child");
    await callTool(service.client, child.id, "shell", job.args);
    // Ending its turn reports the child idle to the root, which wakes for one turn of its own.
    await settled(service, root.id);
    await expectIdleWithJob(service, child.id);
    expect(await settlement(service, root.id)).toEqual(running);

    await job.release();
    await eventually(async () => expect(await settlement(service, root.id)).toEqual(done));
    expect(await runningJobs(service, child.id)).toEqual([]);
  } finally {
    await shared.release(service);
  }
}, 60_000);

test("a background job on the root itself is running work", async () => {
  const service = await shared();
  try {
    const root = await finishedRoot(service);
    expect(await settlement(service, root.id)).toEqual(done);
    const job = holdingJob(service, "root");
    await callTool(service.client, root.id, "shell", job.args);
    await expectIdleWithJob(service, root.id);
    expect(await settlement(service, root.id)).toEqual(running);

    await job.release();
    await eventually(async () => expect(await settlement(service, root.id)).toEqual(done));
  } finally {
    await shared.release(service);
  }
}, 60_000);

test("a background Code Mode job on an idle descendant keeps the tree running", async () => {
  const service = await shared({ fullCodeMode: true });
  const release = Promise.withResolvers<void>();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch() {
      await release.promise;
      return new Response("done");
    },
  });
  try {
    const root = await finishedRoot(service);
    const child = await service.client.session.create({
      parentID: root.id,
      location: { directory: service.directory },
    });
    const script = await callTool(service.client, child.id, "execute", {
      code: `return await (await fetch(${JSON.stringify(server.url.toString())})).text();`,
      background: true,
    });
    expect(script.status).toBe("completed");
    // The wording is OpenCode's (2.4.5 says "started in the background"); the job ID is the contract.
    expect(script).toMatchObject({ metadata: { jobID: expect.any(String) } });
    const [job] = await service.client.experimental.job.list({
      sessionID: child.id,
      kind: "codemode",
    });
    expect(job).toMatchObject({ sessionID: child.id, kind: "codemode", status: "running" });
    expect((await service.client.session.active())[child.id]).toBeUndefined();
    expect(await settlement(service, root.id)).toEqual(running);
    release.resolve();
    await eventually(async () => expect(await settlement(service, root.id)).toEqual(done));
    expect(await runningJobs(service, child.id)).toEqual([]);
  } finally {
    release.resolve();
    await server.stop(true);
    await shared.release(service);
  }
}, 60_000);

test("the job list is global: a child that moved to another folder still holds its root", async () => {
  const service = await shared();
  try {
    const root = await finishedRoot(service);
    const child = await service.client.session.create({
      parentID: root.id,
      location: { directory: service.directory },
    });
    const elsewhere = join(service.directory, "elsewhere");
    await mkdir(elsewhere);
    await service.client.session.move({
      sessionID: child.id,
      directory: elsewhere,
      delivery: "queue",
    });
    await service.client.experimental.session.wait({ sessionID: child.id });
    expect((await service.client.session.get({ sessionID: child.id })).location.directory).toBe(
      elsewhere,
    );
    const job = holdingJob(service, "moved");
    await callTool(service.client, child.id, "shell", job.args);
    await settled(service, root.id);
    await expectIdleWithJob(service, child.id);
    expect(await settlement(service, root.id)).toEqual(running);

    await job.release();
    await eventually(async () => expect(await settlement(service, root.id)).toEqual(done));
  } finally {
    await shared.release(service);
  }
}, 60_000);

test("a local subagent_status reads a child with only a background job as running", async () => {
  const service = await shared();
  try {
    const root = await finishedRoot(service);
    const child = await service.client.session.create({
      parentID: root.id,
      location: { directory: service.directory },
    });
    const job = holdingJob(service, "status");
    await callTool(service.client, child.id, "shell", job.args);
    await settled(service, root.id);
    await expectIdleWithJob(service, child.id);
    const read = async () =>
      toolValue(
        await callTool(service.client, root.id, "subagent_status", { sessionID: child.id }),
      );
    expect(await read()).toMatchObject({ running: true });
    expect(await read()).not.toHaveProperty("jobsUnavailable");
    await job.release();
    await eventually(async () => expect(await read()).toMatchObject({ running: false }));
  } finally {
    await shared.release(service);
  }
}, 60_000);
