// An edited schedule is a replacement (OpenCode has no update route): the new one is created, paused again if the old
// one was, and the old one removed. A failure on the way removes the new one again, so the person never sees two.
import { expect, test } from "nsh/test";
import type { AutomationInfo } from "@opencode/client";
import { FOLDERS } from "../../../core/fixtures";
import type { ExtFixtureHost } from "../../../core/ext/fixtures";
import { extReady } from "../../../core/ext/test-support";
import { replaceSchedule, type ScheduleInput } from "../rpc";

const BASE = "/api/experimental/automation";

const input: ScheduleInput = {
  name: "Morning standup notes",
  directory: FOLDERS.aurora,
  mainSessionId: "ses_fx_working",
  trigger: { type: "cron", cron: "30 9 * * 1-5" },
  prompt: "Summarize yesterday's commits and open reviews",
};

/** The fixture answers OpenCode's create route as OpenCode does: the new schedule is listed, active. */
function answerCreate(ext: ExtFixtureHost): void {
  let next = 0;
  ext.transport.addRoute((call) => {
    if (call.method !== "POST" || call.path !== BASE) return undefined;
    const body = call.body as Record<string, unknown>;
    const template = ext.automations[0]!;
    const created: AutomationInfo = {
      ...template,
      id: "aut_new_" + ++next,
      name: body.name as string,
      directory: body.directory as string,
      trigger: body.trigger as AutomationInfo["trigger"],
      action: body.action as AutomationInfo["action"],
      status: "active",
      runCount: 0,
    };
    ext.automations = [...ext.automations, created];
    return { status: 200, headers: { "content-type": "application/json" }, body: { encoding: "json", data: { data: created } } };
  });
}

async function setup(status: AutomationInfo["status"] = "active") {
  const ready = await extReady();
  answerCreate(ready.ext);
  const old = ready.ext.automations.find((entry) => entry.id === "aut_fx_standup")!;
  old.status = status;
  return { ...ready, old: JSON.parse(JSON.stringify(old)) as AutomationInfo };
}

const ids = (ext: ExtFixtureHost) => ext.automations.map((entry) => entry.id).sort();

test("an edit replaces the schedule and keeps it paused when it was", async () => {
  const { core, ext, host, old } = await setup("paused");
  const created = await replaceSchedule(host, old, input);
  expect(ids(ext)).toEqual(["aut_fx_deps", "aut_fx_release", created.id].sort());
  expect(ext.automations.find((entry) => entry.id === created.id)?.status).toBe("paused");
  core.dispose();
});

test("when the old schedule can't be deleted, the new one is removed again and the error shown", async () => {
  const { core, ext, host, old } = await setup();
  ext.transport.failures.set(`DELETE ${BASE}/aut_fx_standup`, new Error("The host refused the delete."));
  await expect(replaceSchedule(host, old, input)).rejects.toThrow("The host refused the delete.");
  expect(ids(ext)).toEqual(["aut_fx_deps", "aut_fx_release", "aut_fx_standup"]);
  core.dispose();
});

test("when pausing the new copy fails, it is removed again and the paused original stays", async () => {
  const { core, ext, host, old } = await setup("paused");
  ext.transport.failures.set(`POST ${BASE}/aut_new_1/pause`, new Error("Pause failed."));
  await expect(replaceSchedule(host, old, input)).rejects.toThrow("Pause failed.");
  expect(ids(ext)).toEqual(["aut_fx_deps", "aut_fx_release", "aut_fx_standup"]);
  expect(ext.automations.find((entry) => entry.id === "aut_fx_standup")?.status).toBe("paused");
  core.dispose();
});

test("a delete that went through though its reply failed keeps the new schedule", async () => {
  const { core, ext, host, old } = await setup();
  ext.transport.failures.set(`DELETE ${BASE}/aut_fx_standup`, new Error("Connection lost."));
  // The host already removed it: the reply was lost, not the delete.
  ext.automations = ext.automations.filter((entry) => entry.id !== "aut_fx_standup");
  const created = await replaceSchedule(host, old, input);
  expect(ids(ext)).toEqual(["aut_fx_deps", "aut_fx_release", created.id].sort());
  core.dispose();
});

test("when the new copy can't be removed either, the error says the schedule is listed twice", async () => {
  const { core, ext, host, old } = await setup();
  ext.transport.failures.set(`DELETE ${BASE}/aut_fx_standup`, new Error("The host refused the delete."));
  ext.transport.failures.set(`DELETE ${BASE}/aut_new_1`, new Error("Still refused."));
  await expect(replaceSchedule(host, old, input)).rejects.toThrow(
    'The host refused the delete. "Morning standup notes" is now listed twice; delete one.',
  );
  core.dispose();
});