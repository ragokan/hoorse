import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  fireAfterRestart,
  fixture,
  POOL_REFUSAL_429,
  reconcile,
  refuse,
  reopen,
  rows,
  state,
} from "./auto-resume-fixture";
import { until } from "./isolated";

test("review A1: a recovery chain spends three attempts across restarts and resets only for user work", async () => {
  const service = await fixture({ duplicate: true });
  try {
    await service.fail("All accounts are spent; retry in 0 seconds");
    const id = await service.create();
    let row = await refuse(service, id);
    for (let attempt = 1; attempt <= 3; attempt++) {
      await fireAfterRestart(service, row.id);
      await until(async () =>
        (await rows(service, id)).every(
          (candidate) => candidate.id !== row.id || candidate.status !== "active",
        ),
      );
      await service.client.experimental.session.wait({ sessionID: id });
      const active = (await rows(service, id)).filter((candidate) => candidate.status === "active");
      expect(active).toHaveLength(attempt === 3 ? 0 : 1);
      if (attempt < 3) row = active[0]!;
    }
    expect((await service.client.session.get({ sessionID: id })).outcome).toBe("failed");
    expect((await state(service, id)).running).toBe(false);
    expect((await state(service, id)).chain).toMatchObject({ attempts: 3 });
    expect((await Bun.file(join(service.root, "refusals")).text()).trim().split("\n")).toHaveLength(
      4,
    );
    await reopen(service);
    await service.client.session.synthetic({
      sessionID: id,
      text: "An automatic continuation does not reset the budget",
      description: "Automatic continuation",
    });
    await service.client.experimental.session.wait({ sessionID: id });
    expect(await rows(service, id)).toEqual([]);
    expect((await state(service, id)).chain).toMatchObject({ attempts: 3 });
    await service.client.session.prompt({ sessionID: id, text: "Genuine new user work" });
    await service.client.experimental.session.wait({ sessionID: id });
    expect(
      (await rows(service, id)).filter((candidate) => candidate.status === "active"),
    ).toHaveLength(1);
    expect((await state(service, id)).chain).toMatchObject({ attempts: 1 });
  } finally {
    await service.cleanup();
  }
  // Four service restarts; a busy CI host needs more than a minute for them.
}, 120_000);

test("review A1: synthetic executions sharing a user input cannot reuse a spent reservation", async () => {
  const service = await fixture({ duplicate: true });
  try {
    await service.fail();
    const id = await service.create();
    await refuse(service, id);
    for (let attempt = 1; attempt <= 3; attempt++) {
      const row = (await rows(service, id))[0]!;
      await service.client.experimental.automation.delete({ automationID: row.id });
      await reconcile(service, id);
      await service.client.session.synthetic({
        sessionID: id,
        description: "Automatic continuation",
        text: "Automatic work using the same user input",
      });
      await service.client.experimental.session.wait({ sessionID: id });
      expect((await state(service, id)).chain).toMatchObject({
        attempts: Math.min(attempt + 1, 3),
      });
    }
    expect(await rows(service, id)).toEqual([]);
  } finally {
    await service.cleanup();
  }
}, 60_000);

test("review A1 integration: a later synthetic execution after successful recovery uses the remaining budget", async () => {
  const service = await fixture();
  try {
    await service.fail();
    const id = await service.create();
    const first = await refuse(service, id);
    await service.recover();
    await fireAfterRestart(service, first.id);
    await until(async () => (await state(service, id)).value === null);
    await Bun.write(service.env.S1_RESULT_ERROR!, POOL_REFUSAL_429);
    await service.client.session.synthetic({
      sessionID: id,
      text: "Legitimate automatic follow-up",
      description: "Automatic continuation",
    });
    await service.client.experimental.session.wait({ sessionID: id });
    expect((await rows(service, id)).filter((row) => row.status === "active")).toHaveLength(1);
    expect((await state(service, id)).chain).toMatchObject({ attempts: 2 });
  } finally {
    await service.cleanup();
  }
}, 60_000);

test("background notices during the same outage keep one recovery and its original deadline", async () => {
  const service = await fixture({ duplicate: true });
  try {
    await service.fail();
    const id = await service.create();
    const resetAt = Date.now() + 3_798_000;
    const first = await refuse(service, id);
    for (let index = 0; index < 4; index++) {
      const seconds = Math.ceil((resetAt - Date.now()) / 1000);
      await service.fail(`All accounts are spent; retry in ${seconds} seconds`);
      await service.client.session.synthetic({
        sessionID: id,
        description: "Subagent result",
        text: `Background result ${index}`,
        metadata: { source: "subagent", state: "error", childID: `ses_fixture${index}` },
      });
      await service.client.experimental.session.wait({ sessionID: id });
    }
    expect(await rows(service, id)).toEqual([first]);
    expect((await state(service, id)).chain).toMatchObject({ attempts: 1 });
    expect((await service.call("/api/session/active")).data[id]).toBeUndefined();
    await service.recover();
    await fireAfterRestart(service, first.id);
    await until(
      async () => (await service.client.session.get({ sessionID: id })).outcome === "succeeded",
    );
    expect(await service.records(".prompts")).toHaveLength(1);
  } finally {
    await service.cleanup();
  }
}, 60_000);

test("a later reset replaces the old deadline even when reconciliation is delayed", async () => {
  const service = await fixture({ duplicate: true, fault: "missed-completion" });
  try {
    await service.fail();
    const id = await service.create();
    const first = await refuse(service, id);
    await service.fail("All accounts are spent; retry in 7200 seconds");
    await service.client.session.synthetic({
      sessionID: id,
      text: "Automatic follow-up while start reconciliation is delayed",
      description: "Automatic continuation",
    });
    await service.client.experimental.session.wait({ sessionID: id });
    const active = (await rows(service, id)).filter((row) => row.status === "active");
    expect(active).toHaveLength(1);
    expect(active[0]!.id).not.toBe(first.id);
    expect(active[0]!.nextDueAt).toBeGreaterThan(first.nextDueAt);
    expect((await state(service, id)).chain).toMatchObject({ attempts: 2 });
    await Bun.write(service.env.S1_LOG! + ".resume-reconcile", "ready");
    await reconcile(service, id);
    expect((await rows(service, id)).map((row) => row.id)).toEqual([active[0]!.id]);
  } finally {
    await service.cleanup();
  }
}, 60_000);
