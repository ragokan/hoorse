// An edited schedule is changed in place: only the changed fields go to OpenCode, which keeps the rest.
import { expect, test } from "nsh/test";
import type { AutomationInfo } from "@opencode/client";
import type { ExtFixtureHost } from "../../../core/ext/fixtures";
import { extReady } from "../../../core/ext/test-support";
import { updateSchedule, type ScheduleEdit } from "../rpc";

const BASE = "/api/experimental/automation";
const PATH = `${BASE}/aut_fx_standup`;

/** The editor's fields as the schedule has them: an edit that changes nothing. */
const same: ScheduleEdit = {
  name: "Morning standup notes",
  mainSessionId: "ses_fx_working",
  prompt: "Summarize yesterday's commits",
};
const trigger = { type: "cron" as const, cron: "30 9 * * 1-5" };

async function setup(status: AutomationInfo["status"] = "active") {
  const ready = await extReady();
  const live = ready.ext.automations.find((entry) => entry.id === "aut_fx_standup")!;
  live.status = status;
  return { ...ready, old: JSON.parse(JSON.stringify(live)) as AutomationInfo };
}

const writes = (ext: ExtFixtureHost) =>
  ext.transport.calls.filter((call) => call.path.startsWith(BASE) && call.method !== "GET").map(({ method, path, body }) => ({ method, path, body }));
const find = (ext: ExtFixtureHost) => ext.automations.find((entry) => entry.id === "aut_fx_standup");

test("an edit is one change in place: a paused schedule keeps its id, its runs and its pause", async () => {
  const { core, ext, host, old } = await setup("paused");
  await updateSchedule(host, old, { ...same, name: "Standup", trigger, prompt: "Shorter" });
  const action = { type: "prompt", prompt: "Shorter", to: { session: "ses_fx_working" } };
  expect(writes(ext)).toEqual([{ method: "PATCH", path: PATH, body: { name: "Standup", trigger, action } }]);
  expect(find(ext)).toMatchObject({ name: "Standup", status: "paused", runCount: old.runCount });
  expect(ext.automations).toHaveLength(3);
  core.dispose();
});

test("only what changed is sent, so a time zone and an edit made elsewhere stay", async () => {
  const { core, ext, host, old } = await setup();
  find(ext)!.trigger = { type: "every", every: "2 hours" };
  await updateSchedule(host, old, { ...same, name: "Standup" });
  expect(writes(ext)).toEqual([{ method: "PATCH", path: PATH, body: { name: "Standup" } }]);
  expect(find(ext)?.trigger).toEqual({ type: "every", every: "2 hours" });
  core.dispose();
});

test("a schedule that wrote elsewhere writes in the helper's main chat after an edit", async () => {
  const { core, ext, host, old } = await setup();
  await updateSchedule(host, old, { ...same, mainSessionId: "ses_new_main" });
  expect(find(ext)?.action).toEqual({ type: "prompt", prompt: same.prompt, to: { session: "ses_new_main" } });
  core.dispose();
});

test("an end date stays while the new time fits, and goes when it doesn't", async () => {
  const { core, ext, host } = await setup();
  const expires = Date.UTC(2099, 0, 10);
  find(ext)!.expires = expires;
  const old = JSON.parse(JSON.stringify(find(ext))) as AutomationInfo;
  const at = (day: number) => ({ type: "at" as const, at: new Date(Date.UTC(2099, 0, day)).toISOString() });
  await updateSchedule(host, old, { ...same, trigger: at(9) });
  expect(find(ext)).toMatchObject({ trigger: at(9), expires });
  await updateSchedule(host, old, { ...same, trigger: at(11) });
  expect(find(ext)?.trigger).toEqual(at(11));
  expect(find(ext)?.expires).toBeUndefined();
  expect(writes(ext).map((call) => call.body)).toEqual([{ trigger: at(9) }, { trigger: at(11) }, { trigger: at(11), expires: false }]);
  core.dispose();
});

test("a schedule deleted meanwhile is not made again, and the error says so", async () => {
  const { core, ext, host, old } = await setup();
  ext.automations = ext.automations.filter((entry) => entry.id !== old.id);
  await expect(updateSchedule(host, old, { ...same, name: "Standup" })).rejects.toThrow("This schedule was deleted.");
  // The daemon refuses a member's edit of one that is gone, and says only that.
  ext.transport.failures.set(`PATCH ${PATH}`, new Error("OpenCode operation is not authorized"));
  await expect(updateSchedule(host, old, same)).rejects.toThrow("This schedule was deleted.");
  expect(ext.automations).toHaveLength(2);
  core.dispose();
});

test("a refused edit shows the host's reason and changes nothing", async () => {
  const { core, ext, host, old } = await setup();
  ext.transport.failures.set(`PATCH ${PATH}`, new Error("OpenCode operation is not authorized"));
  await expect(updateSchedule(host, old, { ...same, name: "Standup" })).rejects.toThrow("not authorized");
  expect(find(ext)).toEqual(old);
  core.dispose();
});
