// Pool auto-resume when OpenCode loses, refuses or delays a write or an event (fixtures/plugin's
// S1_RECOVERY_FAULT). Scheduling and cancellation are in auto-resume.e2e.test.ts.
import { expect, test } from "bun:test";
import { isRecord } from "../../shared/record";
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
import { POOL_RESUME_PROMPT } from "./pool-resume";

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
