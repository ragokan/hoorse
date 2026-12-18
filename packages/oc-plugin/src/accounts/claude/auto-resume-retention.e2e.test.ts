import { expect, test } from "bun:test";
import {
  childNotices,
  fireAfterRestart,
  fixture,
  refuse,
  reopen,
  rows,
  state,
} from "./auto-resume-fixture";
import { until } from "./isolated";
import { POOL_RESUME_NAME } from "./pool-resume";

test("review A5: successor ownership is durable before predecessor retirement acknowledgement loss", async () => {
  const service = await fixture({ duplicate: true, fault: "retire-row" });
  try {
    await service.fail();
    const id = await service.create();
    const first = await refuse(service, id);
    await fireAfterRestart(service, first.id);
    await until(async () => (await service.records(".retired")).length === 1);
    const successor = (await rows(service, id))[0]!;
    expect(successor.id).not.toBe(first.id);
    expect((await state(service, id)).value).toMatchObject({ scheduleID: successor.id });
    expect((await state(service, id)).chain).toMatchObject({ attempts: 2 });
    await reopen(service);
    expect((await rows(service, id)).map((candidate) => candidate.id)).toEqual([successor.id]);
    await service.recover();
    await fireAfterRestart(service, successor.id);
    await until(async () => (await state(service, id)).value === null);
    expect(await rows(service, id)).toEqual([]);
  } finally {
    await service.cleanup();
  }
}, 60_000);

test("review A5: total owned rows stay bounded over recovery cycles, successor handoff and restart", async () => {
  const service = await fixture();
  try {
    const id = await service.create();
    const unrelated = await service.client.experimental.automation.create({
      sessionID: id,
      name: "User reminder",
      trigger: { type: "at", at: "in 2 hours" },
      action: { type: "prompt", prompt: "Unrelated reminder" },
    });
    for (let cycle = 0; cycle < 3; cycle++) {
      await service.fail();
      if (cycle > 0) await reopen(service);
      await service.client.session.prompt({ sessionID: id, text: `New user task ${cycle}` });
      await service.client.experimental.session.wait({ sessionID: id });
      let owned = (await rows(service, id)).filter(
        (candidate) => candidate.name === POOL_RESUME_NAME,
      );
      expect(owned).toHaveLength(1);
      if (cycle === 0) {
        const previous = owned[0]!;
        await fireAfterRestart(service, previous.id);
        await until(async () =>
          (await rows(service, id)).some(
            (candidate) =>
              candidate.name === POOL_RESUME_NAME &&
              candidate.id !== previous.id &&
              candidate.status === "active",
          ),
        );
        // Native creation is visible before the retry hook saves successor
        // ownership and retires its predecessor. Check the stable inventory only
        // after that hook has finished, not halfway through its crash-safe handoff.
        await service.client.experimental.session.wait({ sessionID: id });
        owned = (await rows(service, id)).filter(
          (candidate) => candidate.name === POOL_RESUME_NAME,
        );
        expect(owned).toHaveLength(1);
      }
      await service.recover();
      await fireAfterRestart(service, owned[0]!.id);
      await until(async () => (await state(service, id)).value === null);
      expect(
        (await rows(service, id)).filter((candidate) => candidate.name === POOL_RESUME_NAME),
      ).toEqual([]);
      expect((await rows(service, id)).map((candidate) => candidate.id)).toEqual([unrelated.id]);
    }
  } finally {
    await service.cleanup();
  }
}, 90_000);

test("review A5: retirement acknowledgement loss cannot duplicate an admitted completion after restart", async () => {
  const service = await fixture({ fault: "retire-row" });
  try {
    const parentID = await service.create();
    const id = await service.create(parentID);
    await service.fail();
    const row = await refuse(service, id);
    await service.recover();
    await fireAfterRestart(service, row.id);
    // The record lands about 1s after the restart locally; a 3s bound failed on four of five macOS CI runs.
    await until(async () => (await service.records(".retired")).length === 1);
    expect(
      (await childNotices(service, parentID, id)).filter(
        (message) => message.metadata?.state === "completed",
      ),
    ).toHaveLength(1);
    await reopen(service);
    await until(async () => (await state(service, id)).value === null);
    expect(await rows(service, id)).toEqual([]);
    expect(
      (await childNotices(service, parentID, id)).filter(
        (message) => message.metadata?.state === "completed",
      ),
    ).toHaveLength(1);
  } finally {
    await service.cleanup();
  }
}, 60_000);
