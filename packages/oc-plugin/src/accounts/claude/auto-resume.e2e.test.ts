import { expect, test } from "bun:test";
import { isRecord } from "../../shared/record";
import { join } from "node:path";
import {
  call,
  childNotices,
  fireAfterRestart,
  fixture,
  pointer,
  POOL_REFUSAL_429,
  reconcile,
  refuse,
  reopen,
  rows,
  state,
} from "./auto-resume-fixture";
import { until } from "./isolated";
import { POOL_RESUME_NAME, POOL_RESUME_PROMPT } from "./pool-resume";
import { startFakeModel, type ModelTurn } from "../../../test-utils/opencode-model";
import { addAbortListener } from "node:events";
import { POOL_HOLD_NAME } from "../../delegation/pool-hold";

test("pool refusal creates one native auto-resume at reset plus buffer even with duplicate hooks", async () => {
  const service = await fixture({ duplicate: true });
  try {
    await service.fail();
    const id = await service.create();
    const before = Date.now();
    const row = await refuse(service, id);
    expect(row.name).toBe(POOL_RESUME_NAME);
    expect(row.action.prompt).toBe(POOL_RESUME_PROMPT);
    expect(row.nextDueAt).toBeGreaterThanOrEqual(before + 3_798_000 + 60_000);
    expect(row.nextDueAt).toBeLessThanOrEqual(Date.now() + 3_798_000 + 90_000);
    expect(await Bun.file(join(service.root, "refusals")).text()).toBe("attempt\n");
    const deadline = row.nextDueAt;
    await reopen(service);
    expect(
      (await rows(service, id)).filter((r) => r.status === "active").map((r) => r.nextDueAt),
    ).toEqual([deadline]);
  } finally {
    await service.cleanup();
  }
}, 60_000);

test("native recovery completes automatically with exactly one fake Claude request and cleans ownership", async () => {
  const service = await fixture();
  try {
    await service.fail();
    const id = await service.create();
    const row = await refuse(service, id);
    await service.recover();
    await fireAfterRestart(service, row.id);
    await until(
      async () => (await service.call(`/api/session/${id}`)).data.outcome === "succeeded",
    );
    await until(async () => (await rows(service, id)).every((r) => r.status !== "active"));
    expect(await service.records(".prompts")).toHaveLength(1);
    const history = await service.client.session.context({ sessionID: id });
    // OpenCode 2.6.0 delivers the wake as a synthetic message.
    const wake = history.find(
      (message) => message.type === "synthetic" && message.metadata?.source === "automation",
    );
    expect(wake?.metadata?.automation).toMatchObject({
      id: row.id,
      name: POOL_RESUME_NAME,
      run: 1,
    });
    expect(JSON.stringify(wake)).toContain("not a new request from the user");
    expect(await reconcile(service)).toEqual({});
    expect((await rows(service, id)).filter((r) => r.status === "active")).toHaveLength(0);
  } finally {
    await service.cleanup();
  }
}, 60_000);

test("a scheduled wake that is still exhausted replaces the spent schedule with one buffered recovery", async () => {
  const service = await fixture({ duplicate: true });
  try {
    await service.fail();
    const id = await service.create();
    const first = await refuse(service, id);
    const before = Date.now();
    await fireAfterRestart(service, first.id);
    await until(async () =>
      (await rows(service, id)).some((row) => row.id !== first.id && row.status === "active"),
    );
    const active = (await rows(service, id)).filter((r) => r.status === "active");
    expect(active).toHaveLength(1);
    expect(active[0].nextDueAt).toBeGreaterThanOrEqual(before + 3_798_000 + 60_000);
    expect(active[0].nextDueAt).toBeLessThanOrEqual(Date.now() + 3_798_000 + 90_000);
    expect(await Bun.file(join(service.root, "refusals")).text()).toBe("attempt\nattempt\n");
    expect((await service.call(`/api/session/${id}`)).data.outcome).toBe("failed");
  } finally {
    await service.cleanup();
  }
}, 60_000);

for (const action of ["message", "resume", "Stop", "archive", "delete"] as const) {
  test(`${action} cancels pending native pool recovery without another request`, async () => {
    const service = await fixture();
    try {
      await service.fail();
      const id = await service.create();
      const row = await refuse(service, id);
      await service.recover();
      if (action === "message")
        await service.call(`/api/session/${id}/prompt`, { text: "A new user request" });
      if (action === "resume")
        await service.client.session.synthetic({
          sessionID: id,
          text: "Another automatic continuation",
          description: "Automatic continuation",
        });
      if (action === "Stop") {
        // Native idle interrupt is a no-op: the UI contract deletes first, then interrupts.
        await service.client.experimental.automation.delete({ automationID: row.id });
        await service.client.session.interrupt({ sessionID: id });
      }
      if (action === "archive")
        await service.client.session.update({ sessionID: id, archived: true });
      if (action === "delete") await service.client.session.remove({ sessionID: id });
      if (action === "delete")
        await until(async () =>
          service.client.experimental.automation.get({ automationID: row.id }).then(
            () => false,
            (error) => {
              if (error._tag === "AutomationNotFoundError") return true;
              throw error;
            },
          ),
        );
      else await until(async () => (await rows(service, id)).every((r) => r.status !== "active"));
      if (action === "message" || action === "resume") {
        await service.call(`/api/experimental/session/${id}/wait`, {});
        expect(await service.records(".prompts")).toHaveLength(1);
      } else expect(await service.records(".prompts")).toHaveLength(0);
      expect(await Bun.file(join(service.root, "refusals")).text()).toBe("attempt\n");
    } finally {
      await service.cleanup();
    }
  }, 60_000);
}

test("ordinary launch errors do not schedule recovery", async () => {
  const service = await fixture();
  try {
    await service.fail("An ordinary launcher failure");
    const id = await service.create();
    await service.call(`/api/session/${id}/prompt`, { text: "Do not recover ordinary failures" });
    await service.call(`/api/experimental/session/${id}/wait`, {});
    expect(await rows(service, id)).toEqual([]);
    expect((await service.call(`/api/session/${id}`)).data.outcome).toBe("failed");
  } finally {
    await service.cleanup();
  }
}, 60_000);

test("a Claude pool 429 schedules recovery and releases its worker, unlike an ordinary 429", async () => {
  const service = await fixture();
  try {
    await Bun.write(service.env.S1_RESULT_ERROR, POOL_REFUSAL_429);
    const id = await service.create();
    const before = Date.now();
    const row = await refuse(service, id);
    expect(row.nextDueAt).toBeGreaterThanOrEqual(before + 150_000);
    expect(row.nextDueAt).toBeLessThanOrEqual(Date.now() + 180_000);
    const launch = (await service.records(".proxy")).find(
      (record) => record.argv[record.argv.indexOf("--session") + 1] === id,
    );
    expect(launch?.pid).toBeGreaterThan(0);
    await until(async () => {
      try {
        process.kill(launch.pid, 0);
        return false;
      } catch (error) {
        if (!isRecord(error) || error.code !== "ESRCH") throw error;
        return true;
      }
    }, 5_000);
    await Bun.write(service.env.S1_RESULT_ERROR, "");
    await service.client.session.prompt({ sessionID: id, text: "Continue the interrupted task" });
    await service.client.experimental.session.wait({ sessionID: id });
    expect((await service.client.session.get({ sessionID: id })).outcome).toBe("succeeded");
    expect(await rows(service, id)).toEqual([]);
    await Bun.write(
      service.env.S1_RESULT_ERROR,
      "API Error: 429 Server is temporarily limiting requests",
    );
    const ordinary = await service.create();
    await service.client.session.prompt({ sessionID: ordinary, text: "Ordinary rate limit" });
    await service.client.experimental.session.wait({ sessionID: ordinary });
    expect(await rows(service, ordinary)).toEqual([]);
    expect(await service.records(".prompts")).toHaveLength(3);
  } finally {
    await service.cleanup();
  }
}, 60_000);

test("a remote pool host's refusal schedules recovery at its reset and releases the worker", async () => {
  const service = await fixture();
  try {
    // A remote pool client's Claude reaches the pool host, which names the reset time instead of a countdown.
    const reset = new Date(Date.now() + 90_000).toISOString();
    await Bun.write(service.env.S1_RESULT_ERROR, `cc-proxy: all accounts are spent until ${reset}`);
    const id = await service.create();
    const row = await refuse(service, id);
    // poolResumeAt adds the delay to recordedAt, a separate clock read from the one the delay
    // subtracts, so both bounds allow for the time between them.
    expect(row.nextDueAt).toBeGreaterThanOrEqual(Date.parse(reset) + 60_000 - 1_000);
    expect(row.nextDueAt).toBeLessThanOrEqual(Date.parse(reset) + 90_000 + 1_000);
    // A background result wakes the session early and meets the same reset: one recovery stays.
    await service.client.session.synthetic({
      sessionID: id,
      description: "Subagent result",
      text: "Background result",
      metadata: { source: "subagent", state: "error", childID: "ses_fixtureremote" },
    });
    await service.client.experimental.session.wait({ sessionID: id });
    expect(await rows(service, id)).toEqual([row]);
    expect((await state(service, id)).chain).toMatchObject({ attempts: 1 });
    const launch = (await service.records(".proxy")).find(
      (record) => record.argv[record.argv.indexOf("--session") + 1] === id,
    );
    expect(launch?.pid).toBeGreaterThan(0);
    await until(async () => {
      try {
        process.kill(launch.pid, 0);
        return false;
      } catch (error) {
        if (!isRecord(error) || error.code !== "ESRCH") throw error;
        return true;
      }
    }, 5_000);
  } finally {
    await service.cleanup();
  }
}, 60_000);

test("waiting recovery prevents tree settlement until cancellation", async () => {
  const service = await fixture();
  try {
    await service.fail();
    const id = await service.create();
    const row = await refuse(service, id);
    expect((await state(service, id)).running).toBe(true);
    await service.client.experimental.automation.delete({ automationID: row.id });
    expect((await state(service, id)).running).toBe(false);
  } finally {
    await service.cleanup();
  }
}, 60_000);

test("a permission refusal releases recovery admission and lets the session settle", async () => {
  const service = await fixture({ fault: "permission-create" });
  try {
    await service.fail();
    const id = await service.create();
    await service.client.session.prompt({ sessionID: id, text: "Hit the pool limit" });
    await service.client.experimental.session.wait({ sessionID: id });
    expect(await service.records(".permission-create")).toHaveLength(1);
    expect((await service.client.session.get({ sessionID: id })).outcome).toBe("failed");
    expect(await rows(service, id)).toEqual([]);
    expect(await pointer(service, id)).toMatchObject({ held: false, admissionPending: false });
    expect(await state(service, id)).toMatchObject({ value: null, running: false });
  } finally {
    await service.cleanup();
  }
}, 60_000);

for (const fault of ["pointer-write", "ambiguous-create"] as const) {
  test(`${fault} keeps one recoverable native schedule across duplicate failure hooks`, async () => {
    const service = await fixture({ duplicate: true, fault });
    try {
      await service.fail();
      const id = await service.create();
      const row = await refuse(service, id);
      await reconcile(service, id);
      expect((await state(service, id)).value).toMatchObject({ scheduleID: row.id });
      expect(
        (await rows(service, id)).filter((candidate) => candidate.status === "active"),
      ).toHaveLength(1);
    } finally {
      await service.cleanup();
    }
  }, 60_000);
}

test("durable busy generation cancels another resume even when its start event is missed", async () => {
  const service = await fixture({ fault: "missed-start" });
  try {
    await service.fail();
    const id = await service.create();
    await refuse(service, id);
    await service.recover();
    await service.client.session.synthetic({
      sessionID: id,
      text: "Different continuation",
      description: "Automatic continuation",
    });
    await service.client.experimental.session.wait({ sessionID: id });
    await reconcile(service, id);
    expect((await rows(service, id)).filter((row) => row.status === "active")).toHaveLength(0);
  } finally {
    await service.cleanup();
  }
}, 60_000);

test("missed completion keeps recovery ownership until reconciliation, without delaying native reports", async () => {
  const service = await fixture({ fault: "missed-completion" });
  try {
    const parentID = await service.create();
    const id = await service.create(parentID);
    await service.fail();
    const row = await refuse(service, id);
    await service.recover();
    await fireAfterRestart(service, row.id);
    await until(
      async () => (await service.client.session.get({ sessionID: id })).outcome === "succeeded",
    );
    await until(async () =>
      (await rows(service, id)).every((candidate) => candidate.status !== "active"),
    );
    expect(await state(service, id)).toMatchObject({
      value: { wakeID: expect.any(String) },
      running: true,
    });
    await Bun.write(service.env.S1_LOG + ".resume-reconcile", "ready");
    await reconcile(service, id);
    expect((await state(service, id)).value).toBeNull();
    expect(
      (await childNotices(service, parentID, id)).filter(
        (message) => message.metadata?.state === "completed",
      ),
    ).toHaveLength(1);
  } finally {
    await service.cleanup();
  }
}, 60_000);

for (const exhausted of [false, true]) {
  test(`cancelled late create admits at most one automatic turn without re-arming (exhausted=${exhausted})`, async () => {
    const service = await fixture({ duplicate: true, fault: "late-create" });
    try {
      await service.fail();
      const id = await service.create();
      await service.client.session.prompt({ sessionID: id, text: "The interrupted original task" });
      await service.client.experimental.session.wait({ sessionID: id });
      expect((await service.client.session.get({ sessionID: id })).outcome).toBe("failed");
      expect(await rows(service, id)).toEqual([]);
      expect((await state(service, id)).value).toMatchObject({ scheduleID: "" });

      await service.recover();
      await service.client.session.prompt({
        sessionID: id,
        text: "A different user request cancels automatic recovery",
      });
      await service.client.experimental.session.wait({ sessionID: id });
      expect((await state(service, id)).value).toMatchObject({ scheduleID: "", cancelled: true });
      expect(await service.records(".prompts")).toHaveLength(1);

      if (exhausted) await Bun.write(service.env.S1_RESULT_ERROR, POOL_REFUSAL_429);

      const late = await call(service, "fixture.release_create");
      if (!isRecord(late) || typeof late.id !== "string")
        throw new Error("Missing late schedule ID");
      await until(async () =>
        (await service.client.session.context({ sessionID: id })).some((message) => {
          const schedule = message.metadata?.automation;
          return (
            schedule !== null &&
            typeof schedule === "object" &&
            "id" in schedule &&
            schedule.id === late.id
          );
        }),
      );
      await service.client.experimental.session.wait({ sessionID: id });
      expect((await service.client.session.get({ sessionID: id })).outcome).toBe(
        exhausted ? "failed" : "succeeded",
      );
      await Bun.write(service.env.S1_LOG + ".release-reconcile", "ready");
      await Bun.write(service.env.S1_RESULT_ERROR, "");
      const witnessID = await service.create();
      await service.client.experimental.automation.create({
        sessionID: witnessID,
        name: "P1 scheduler progress witness",
        trigger: { type: "at", at: new Date(Date.now() + 500).toISOString() },
        action: { type: "prompt", prompt: "Native scheduler witness only" },
      });
      // A later successful native schedule proves another due window was processed.
      // The refused variant must not rely on successful model completion for cleanup.
      await until(
        async () =>
          (await service.client.session.get({ sessionID: witnessID })).outcome === "succeeded",
      );
      await service.client.experimental.session.wait({ sessionID: id });
      const history = await service.client.session.context({ sessionID: id });
      const automatic = history.filter((message) => {
        const schedule = message.metadata?.automation;
        return (
          schedule !== null &&
          typeof schedule === "object" &&
          "id" in schedule &&
          schedule.id === late.id
        );
      });
      expect({
        automaticInputs: automatic.length,
        fakeModelRequests: (await service.records(".prompts")).length,
      }).toEqual({ automaticInputs: 1, fakeModelRequests: 3 });
      expect(await rows(service, id)).toEqual([]);
      expect((await state(service, id)).value).toBeNull();
      expect(JSON.stringify(automatic[0])).toContain(
        "If any user message arrived after the usage-limit stop, do nothing",
      );
      expect(JSON.stringify((await service.records(".prompts"))[1])).toContain(
        JSON.stringify(POOL_RESUME_PROMPT),
      );
      await reconcile(service, id);
      await reopen(service);
      expect(await rows(service, id)).toEqual([]);
      expect((await state(service, id)).value).toBeNull();
      expect(await service.records(".prompts")).toHaveLength(3);
    } finally {
      await service.cleanup();
    }
  }, 60_000);
}

test("turning off native automations never prevents a new user prompt", async () => {
  const service = await fixture();
  try {
    await service.fail();
    const id = await service.create();
    await refuse(service, id);
    await service.recover();
    await service.automationsEnabled(false);
    await until(async () =>
      service.client.experimental.automation
        .list({ sessionID: id })
        .then(() => false)
        .catch((error) => error._tag === "ForbiddenError"),
    );
    await service.client.session.prompt({
      sessionID: id,
      text: "Continue manually with automations disabled",
    });
    await service.client.experimental.session.wait({ sessionID: id });
    expect((await service.client.session.get({ sessionID: id })).outcome).toBe("succeeded");
    await service.automationsEnabled(true);
    await until(async () => {
      try {
        const list = await service.client.experimental.automation.list({ sessionID: id });
        return list.every((candidate) => candidate.status !== "active");
      } catch {
        return false;
      }
    });
    expect(await service.records(".prompts")).toHaveLength(1);
  } finally {
    await service.cleanup();
  }
}, 60_000);

async function joinRecoveryArchive(
  service: Awaited<ReturnType<typeof fixture>>,
  parentID: string,
  childID: string,
  signal: AbortSignal,
) {
  for (const sessionID of [parentID, childID])
    await service.client.experimental.session.wait({ sessionID }, { signal });
  // Subscribe before the fresh check so late release of the recovery pointer cannot be missed.
  const types = ["rpc.opencode-improved.delegation.changed"] as const;
  for await (const event of service.client.event.subscribe({ types, signal })) {
    if (event.type !== "server.connected" && event.data.sessionID !== childID) continue;
    const readiness = await call(
      service,
      "fixture.recovery_archive_ready",
      { sessionID: childID },
      signal,
    );
    if (
      readiness &&
      typeof readiness === "object" &&
      "hold" in readiness &&
      readiness.hold === "recovery"
    )
      continue;
    expect(readiness).toEqual({});
    return;
  }
  throw new Error("The child did not release recovery ownership");
}

test("native background child reports failure/recovery and cleans up ownership", async () => {
  const turns: ModelTurn[] = Array.from({ length: 20 }, () => ({
    text: "Parent observed completion",
  }));
  turns[0] = {
    toolCalls: [
      {
        name: "subagent",
        args: {
          agent: "worker",
          description: "Recover interrupted child",
          prompt: "Complete the assigned work",
        },
      },
    ],
  };
  const reportConsumed = Promise.withResolvers<void>();
  let recoveredChildID: string | undefined;
  const model = startFakeModel({
    turns,
    onRequest({ kind, body }) {
      if (kind !== "primary" || !recoveredChildID) return;
      // Match the exact report, not an earlier failure report or a different child.
      const marker = JSON.stringify(
        `<background-result kind="subagent" sessionID="${recoveredChildID}" state="completed"`,
      ).slice(1, -1);
      if (JSON.stringify(body).includes(marker)) reportConsumed.resolve();
    },
  });
  const service = await fixture({
    config: {
      ...model.config,
      permissions: [{ action: "*", resource: "*", effect: "allow" }],
      agents: {
        ...model.config.agents,
        general: { disabled: true },
        explore: { disabled: true },
        worker: { mode: "all", model: "claude-agent/sonnet" },
      },
    },
  });
  try {
    await service.fail();
    const parent = await service.client.session.create({
      location: { directory: service.root },
      model: { providerID: "hoorse-test", id: "scripted" },
    });
    await service.client.session.prompt({
      sessionID: parent.id,
      text: "Delegate and wait for the child",
    });
    await service.client.experimental.session.wait({ sessionID: parent.id });
    const child = (await service.client.session.list({ parentID: parent.id })).data[0];
    await until(async () => (await rows(service, child.id)).length === 1);
    await service.client.experimental.session.wait({ sessionID: child.id });
    const row = (await rows(service, child.id))[0];
    expect(
      (await service.client.session.get({ sessionID: child.id })).time.archived,
    ).toBeUndefined();
    expect((await state(service, child.id)).running).toBe(true);
    recoveredChildID = child.id;
    await service.recover();
    await fireAfterRestart(service, row.id);
    const signal = AbortSignal.timeout(15_000);
    const deadline = Promise.withResolvers<never>();
    const cancel = addAbortListener(signal, () => deadline.reject(signal.reason));
    try {
      // Seeing this exact input in the model request proves which execution to join.
      await Promise.race([reportConsumed.promise, deadline.promise]);
    } finally {
      cancel[Symbol.dispose]();
    }
    await joinRecoveryArchive(service, parent.id, child.id, signal);
    const sweep = await call(service, "fixture.recovery_sweep", { sessionID: child.id }, signal);
    expect(sweep).toMatchObject({ archived: true });
    expect((await service.client.session.get({ sessionID: child.id })).outcome).toBe("succeeded");
    expect((await state(service, child.id)).value).toBeNull();
    expect(
      (await childNotices(service, parent.id, child.id)).map((message) => message.metadata?.state),
    ).toEqual(["error", "completed"]);
    expect(await service.records(".prompts")).toHaveLength(1);
  } finally {
    await service.cleanup();
    await model.stop();
  }
}, 60_000);

test("a child's usage-limit report waits for the reset and then wakes its Claude parent once", async () => {
  const service = await fixture();
  const controller = new AbortController();
  try {
    await service.fail();
    const parentID = await service.create();
    const childID = await service.create(parentID);
    const parentEvents: string[] = [];
    const watching = (async () => {
      for await (const event of service.client.event.subscribe({ signal: controller.signal }))
        if (event.type !== "server.connected" && Object(event.data).sessionID === parentID)
          parentEvents.push(event.type);
    })().catch(() => undefined);
    await refuse(service, childID);
    const holdRow = async () =>
      (await rows(service, parentID)).find((row) => row.name === POOL_HOLD_NAME);
    // Without the hold the report reaches the parent at once, and its turn hits the same limit.
    await until(
      async () =>
        (await holdRow()) !== undefined ||
        (await childNotices(service, parentID, childID)).length > 0,
    );
    await service.client.experimental.session.wait({ sessionID: parentID });
    const messages = async (): Promise<{ type: string; outcome?: string; error?: unknown }[]> =>
      (await service.call(`/api/session/${parentID}/message`)).data;
    // Before the reset: no parent turn, no report in its history, nothing that reads as a stop.
    expect(await Bun.file(join(service.root, "refusals")).text()).toBe("attempt\n");
    const held = await holdRow();
    expect(held?.nextDueAt).toBeGreaterThanOrEqual(Date.now() + 3_700_000);
    expect((await messages()).filter((message) => message.type === "assistant")).toEqual([]);
    expect(
      (await messages()).filter(
        (message) =>
          message.type === "idle" && (message.error || message.outcome !== "interrupted"),
      ),
    ).toEqual([]);
    expect(await childNotices(service, parentID, childID)).toEqual([]);
    expect(parentEvents).not.toContain("session.execution.failed");
    expect(parentEvents).not.toContain("session.execution.succeeded");
    expect(parentEvents).not.toContain("session.retry.scheduled");
    // Our stop is not the parent's usage-limit stop: no auto-resume of its own, no failed attempt.
    expect((await rows(service, parentID)).map((row) => row.name)).toEqual([POOL_HOLD_NAME]);
    expect(await state(service, parentID)).toMatchObject({ value: null, chain: null });
    expect((await service.call(`/api/session/${parentID}`)).data.outcome).not.toBe("failed");

    await service.recover();
    await fireAfterRestart(service, held!.id);
    await until(async () => (await service.records(".prompts")).length === 1);
    await service.client.experimental.session.wait({ sessionID: parentID });
    expect((await service.call(`/api/session/${parentID}`)).data.outcome).toBe("succeeded");
    expect(
      (await childNotices(service, parentID, childID)).map((message) => message.metadata?.state),
    ).toEqual(["error"]);
    // The wake's carrier text never reaches the parent; the report takes its place.
    expect(
      (await service.client.session.context({ sessionID: parentID })).filter(
        (message) => message.metadata?.source === "automation",
      ),
    ).toEqual([]);
    await Bun.sleep(1000);
    expect(await service.records(".prompts")).toHaveLength(1);
    expect((await messages()).filter((message) => message.type === "assistant")).toHaveLength(1);
    controller.abort();
    await watching;
  } finally {
    controller.abort();
    await service.cleanup();
  }
}, 90_000);
