import { expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import {
  childNotices,
  fireAfterRestart,
  fixture,
  pointer,
  reconcile,
  refuse,
  state,
} from "./auto-resume-fixture";
import { until } from "./isolated";

test("review A2: a disabled Location defers its intent without blocking another Location's recovery", async () => {
  const service = await fixture({ projectConfig: true });
  try {
    const disabled = join(service.root, "disabled");
    await mkdir(disabled);
    const parentID = await service.create();
    const healthy = await service.create(parentID);
    await service.fail();
    const healthyRow = await refuse(service, healthy);
    const other = await service.client.session.create({
      location: { directory: disabled },
      model: { providerID: "claude-agent", id: "sonnet" },
    });
    await refuse(service, other.id);
    await Bun.write(join(disabled, "opencode.json"), JSON.stringify({ automations: false }));
    await until(async () =>
      service.client.experimental.automation
        .list({ sessionID: other.id })
        .then(() => false)
        .catch((error) => {
          expect(error).toMatchObject({
            _tag: "ForbiddenError",
            message: "Automations are disabled. Set automations to true in config to enable them.",
          });
          return true;
        }),
    );
    await expect(reconcile(service)).resolves.toBeDefined();
    expect(await pointer(service, other.id)).toMatchObject({ held: true });
    await service.recover();
    await fireAfterRestart(service, healthyRow.id);
    await until(async () =>
      (await childNotices(service, parentID, healthy)).some(
        (message) => message.metadata?.state === "completed",
      ),
    );
    await service.client.experimental.session.wait({ sessionID: parentID });
    const notices = await childNotices(service, parentID, healthy);
    expect(notices.map((message) => message.metadata?.state)).toEqual(["error", "completed"]);
    expect(JSON.stringify(notices[1])).toContain("OK");
    expect((await service.client.session.get({ sessionID: healthy })).outcome).toBe("succeeded");
    await until(async () => (await state(service, healthy)).value === null);
    expect(await pointer(service, other.id)).toMatchObject({ held: true });
    expect(await service.records(".prompts")).toHaveLength(2);
  } finally {
    await service.cleanup();
  }
}, 60_000);
