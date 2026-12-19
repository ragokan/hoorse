import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { startOpenCode } from "../../test-utils/opencode";
import { startFakeModel } from "../../test-utils/opencode-model";
import { eventually, requests } from "../../test-utils/fixtures";

// The gate delays the final real native list read, after the revision check.
// Session execution, schedule admission, archive writes and revisions are not mocked.
test("a real native schedule admitted during confirmation prevents automatic archive", async () => {
  // Shared scratch root under /tmp (a GitHub runner does not pre-create it).
  await mkdir("/tmp/opencode", { recursive: true });
  const root = await mkdtemp("/tmp/opencode/archive-confirmation-native-");
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const resumed = Promise.withResolvers<void>();
  const gate = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch() {
      entered.resolve();
      await release.promise;
      return new Response("released");
    },
  });
  const src = join(import.meta.dir, "..");
  await Bun.write(
    join(root, "server.mjs"),
    `
import nativePlugin, {setup} from ${JSON.stringify(join(src, "index.ts"))};
import {archive} from ${JSON.stringify(join(src, "delegation/archive-tree.ts"))};
import {ArchiveError} from ${JSON.stringify(join(src, "delegation/archive-error.ts"))};
import {ownService} from ${JSON.stringify(join(src, "delegation/service.ts"))};
import {AsyncLocalStorage} from "node:async_hooks";
export default {...nativePlugin, async setup(ctx) {
  const client = await ownService();
  const list = client.experimental.automation.list;
  const confirmation = new AsyncLocalStorage();
  client.experimental.automation.list = async (input, options) => {
    const state = confirmation.getStore();
    if (state?.sessionID === input.sessionID && ++state.reads === 2)
      await fetch(${JSON.stringify(`http://127.0.0.1:${gate.port}/`)});
    return list(input, options);
  };
  const automatic = (afterMs = 0) => ({...ctx, options: {...ctx.options, autoArchiveAfterMs: afterMs}});
  return setup({...ctx, options: {...ctx.options, autoArchiveAfterMs: 86400000}}, {rpc: [{
    methods: {
      "test.confirmation.seed": {input: {type: "object", additionalProperties: true}, output: {}},
      "test.confirmation.inspect": {input: {type: "object", additionalProperties: true}, output: {}},
      "test.confirmation.confirm": {input: {type: "object", additionalProperties: true}, output: {}}
    }, handlers: {
      async "test.confirmation.seed"({sessionID, parentID}) {
        await ctx.storage.set("delegation/edge/operation", {version: 1,
          parentSessionID: parentID,
          messageID: "message", callID: "call", sessionID, operationID: "operation",
          inputDigest: "digest", inputID: "input",
          logicalDepth: 1,
          group: null, kind: "native", createdAt: 1});
        return {};
      },
      async "test.confirmation.inspect"({sessionID, afterMs}, {signal}) {
        try {
          return await archive({ctx: automatic(afterMs), target: await client.session.get({sessionID}), mode: "automatic", signal});
        } catch (error) {
          if (error instanceof ArchiveError) return {status: "held", code: error.code};
          throw error;
        }
      },
      async "test.confirmation.confirm"({sessionID, expectedTreeRevision}, {signal}) {
        try {
          const target = await client.session.get({ sessionID });
          return await confirmation.run({ sessionID, reads: 0 }, () =>
            archive({ctx: automatic(), target, mode: "automatic", expectedTreeRevision, signal}));
        } catch (error) {
          if (error instanceof ArchiveError) return {status: "held", code: error.code};
          throw error;
        }
      }
    }
  }]});
}};`,
  );
  const model = startFakeModel({
    turns: [
      { text: "Parent acknowledged the failure" },
      { text: "Parent acknowledged the recovery" },
    ],
    scripts: {
      "archive-child": [
        { error: { message: "Scripted terminal failure", status: 400 } },
        { text: "Resumed successfully", responseGate: resumed.promise },
      ],
    },
  });
  let service: Awaited<ReturnType<typeof startOpenCode>> | undefined;
  let confirming: Promise<unknown> | undefined;
  try {
    service = await startOpenCode({
      plugins: [root],
      config: {
        ...model.config,
        permissions: [{ action: "*", resource: "*", effect: "allow" }],
      },
    });
    const api = requests(service);
    await api.json("/api/info");
    const location = { directory: service.directory };
    const parent = await service.client.session.create({ location });
    const child = await service.client.session.create({
      location,
      parentID: parent.id,
      model: { providerID: "hoorse-test", id: "archive-child" },
    });
    const reports = async () =>
      (await service!.client.session.context({ sessionID: parent.id })).filter(
        (message) =>
          message.metadata?.source === "subagent" && message.metadata.childID === child.id,
      );
    await service.client.session.prompt({ sessionID: child.id, text: "Fail once" });
    await service.client.experimental.session.wait({ sessionID: child.id });
    expect((await service.client.session.get({ sessionID: child.id })).outcome).toBe("failed");
    await eventually(async () =>
      expect((await reports()).map((message) => message.metadata?.state)).toEqual(["error"]),
    );
    await service.client.experimental.session.wait({ sessionID: parent.id });
    expect((await service.client.session.get({ sessionID: parent.id })).outcome).toBe("succeeded");
    await api.rpc(service.directory, "test.confirmation.seed", {
      sessionID: child.id,
      parentID: parent.id,
    });
    const inspect = () =>
      api.rpc(service!.directory, "test.confirmation.inspect", { sessionID: child.id });
    const inspected = await inspect();
    expect(inspected.status).toBe("confirmation-required");
    expect(typeof inspected.expectedTreeRevision).toBe("string");
    confirming = api.rpc(service.directory, "test.confirmation.confirm", {
      sessionID: child.id,
      expectedTreeRevision: inspected.expectedTreeRevision,
    });
    await Promise.race([
      entered.promise,
      confirming.then((result) => {
        throw new Error(`Archive finished before its final guard: ${JSON.stringify(result)}`);
      }),
    ]);
    const schedule = await service.client.experimental.automation.create({
      sessionID: child.id,
      name: "Resume later",
      trigger: { type: "at", at: "in 1 hour" },
      action: { type: "prompt", prompt: "Resume later" },
    });
    expect(schedule.status).toBe("active");
    release.resolve();
    const result = await confirming;
    expect(
      (await service.client.session.get({ sessionID: child.id })).time.archived,
    ).toBeUndefined();
    expect(result).toMatchObject({ status: "held", code: "automatic_archive_held" });
    expect(
      (await service.client.experimental.automation.list({ sessionID: child.id })).some(
        (s) => s.status === "active",
      ),
    ).toBe(true);

    // An ordinary failed-child resume schedule keeps holding on later attempts.
    expect(
      await api.rpc(service.directory, "test.confirmation.inspect", { sessionID: child.id }),
    ).toMatchObject({ status: "held", code: "automatic_archive_held" });
    const failedIdle = (await service.client.session.get({ sessionID: child.id })).time.idle!;
    await service.client.experimental.automation.delete({ automationID: schedule.id });
    await service.client.session.prompt({ sessionID: child.id, text: "Resume now" });
    await eventually(async () =>
      expect((await service!.client.session.active())[child.id]).toBeDefined(),
    );
    // Rescheduling while the previous terminal outcome remains visible cannot
    // turn that old outcome/idle into fresh automatic-archive eligibility.
    const replacement = await service.client.experimental.automation.create({
      sessionID: child.id,
      name: "Retry if necessary",
      trigger: { type: "at", at: "in 1 hour" },
      action: { type: "prompt", prompt: "Retry if necessary" },
    });
    expect(
      await api.rpc(service.directory, "test.confirmation.inspect", { sessionID: child.id }),
    ).toMatchObject({ status: "held", code: "automatic_archive_held" });
    await service.client.experimental.automation.delete({ automationID: replacement.id });
    expect(
      await api.rpc(service.directory, "test.confirmation.inspect", { sessionID: child.id }),
    ).toMatchObject({ status: "held", code: "automatic_archive_held" });
    resumed.resolve();
    await service.client.experimental.session.wait({ sessionID: child.id });
    const completed = await service.client.session.get({ sessionID: child.id });
    expect(completed.outcome).toBe("succeeded");
    expect(completed.time.idle!).toBeGreaterThan(failedIdle);
    await eventually(async () =>
      expect((await reports()).map((message) => message.metadata?.state)).toEqual([
        "error",
        "completed",
      ]),
    );
    await service.client.experimental.session.wait({ sessionID: parent.id });
    expect((await service.client.session.get({ sessionID: parent.id })).outcome).toBe("succeeded");
    expect(
      model.requests.filter(
        (request) => request.kind === "primary" && request.model === "archive-child",
      ),
    ).toHaveLength(2);
    expect(
      model.requests.filter(
        (request) => request.kind === "primary" && request.model === "scripted",
      ),
    ).toHaveLength(2);
    expect(
      await api.rpc(service.directory, "test.confirmation.inspect", {
        sessionID: child.id,
        afterMs: 600_000,
      }),
    ).toMatchObject({ status: "held", code: "automatic_archive_held" });
    expect(completed.time.archived).toBeUndefined();
    // Background archive skips busy admission locks; a subsequent sweep retries.
    await eventually(async () => {
      const fresh = await inspect();
      expect(fresh.status).toBe("confirmation-required");
      expect(
        await api.rpc(service!.directory, "test.confirmation.confirm", {
          sessionID: child.id,
          expectedTreeRevision: fresh.expectedTreeRevision,
        }),
      ).toMatchObject({ status: "archived" });
    });
  } finally {
    release.resolve();
    resumed.resolve();
    await confirming?.catch(() => {});
    await service?.stop();
    await model.stop();
    await gate.stop(true);
    await rm(root, { recursive: true, force: true });
  }
}, 35_000);
