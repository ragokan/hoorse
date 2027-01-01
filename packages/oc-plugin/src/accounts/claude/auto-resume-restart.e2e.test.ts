import { expect, test } from "bun:test";
import { join } from "node:path";
import { isRecord } from "../../shared/record";
import {
  fireAfterRestart,
  fixture,
  pointer,
  reconcile,
  refuse,
  reopen,
  rows,
  state,
} from "./auto-resume-fixture";
import { until } from "./isolated";

test("review A3: an absent ambiguous intent survives same-process reads but releases after full restart", async () => {
  const service = await fixture({ duplicate: true, fault: "never-create" });
  try {
    await service.fail();
    const id = await service.create();
    await service.client.session.prompt({ sessionID: id, text: "Uncommitted schedule" });
    await service.client.experimental.session.wait({ sessionID: id });
    expect(await state(service, id)).toMatchObject({ value: { scheduleID: "" }, running: true });
    expect(await pointer(service, id)).toMatchObject({ held: true, admissionPending: true });
    for (let i = 0; i < 2; i++) await reconcile(service);
    expect((await state(service, id)).running).toBe(true);
    expect(await service.records(".uncommitted")).toHaveLength(1);
    await reopen(service);
    await until(async () => (await state(service, id)).value === null, 30_000);
    expect((await state(service, id)).running).toBe(false);
    expect(await pointer(service, id)).toMatchObject({ held: false, admissionPending: false });
    expect(await rows(service, id)).toEqual([]);
    expect(await service.records(".uncommitted")).toHaveLength(1);
  } finally {
    await service.cleanup();
  }
}, 60_000);

test("review A3: a committed ambiguous row is adopted after restart with its reserved budget", async () => {
  const service = await fixture({ duplicate: true, fault: "ambiguous-create" });
  try {
    await service.fail();
    const id = await service.create();
    const row = await refuse(service, id);
    expect((await state(service, id)).value).toMatchObject({ scheduleID: "" });
    await reopen(service);
    await until(async () => {
      const { value } = await state(service, id);
      return isRecord(value) && value.scheduleID === row.id;
    });
    expect((await state(service, id)).chain).toMatchObject({ attempts: 1 });
    expect((await rows(service, id)).map((candidate) => candidate.id)).toEqual([row.id]);
  } finally {
    await service.cleanup();
  }
}, 60_000);

test("a reconciliation while the fired wake waits in the inbox keeps the recovery", async () => {
  const service = await fixture();
  const stop = new AbortController();
  try {
    await service.fail();
    const id = await service.create();
    const first = await refuse(service, id);
    await fireAfterRestart(service, first.id);
    // The wake waits there for milliseconds, so reconcile without a pause until the next recovery exists.
    const passes = Array.from({ length: 4 }, async () => {
      while (!stop.signal.aborted) await reconcile(service, id);
    });
    try {
      await until(async () =>
        (await rows(service, id)).some((row) => row.id !== first.id && row.status === "active"),
      );
    } finally {
      stop.abort();
      await Promise.all(passes);
    }
    expect(await Bun.file(join(service.root, "refusals")).text()).toBe("attempt\nattempt\n");
  } finally {
    await service.cleanup();
  }
}, 60_000);
