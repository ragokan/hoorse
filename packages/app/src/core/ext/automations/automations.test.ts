import { afterEach, expect, test as it, describe, test } from "nsh/test";
import type { AutomationInfo } from "@opencode/client";
import { describeAction, describeCron, describeTrigger, formatRunTime, latestRunChild } from "./format";
import { ApiError } from "../../api";
import { extReady, until } from "../test-support";
import { automationListView, canEditAutomation, canManageAutomation, hostAutomations, isAutomationsDisabled } from "./store";
import { disposeFixtureCores } from "../../fixtures";

afterEach(disposeFixtureCores);

describe("automations format", () => {
  const base: AutomationInfo = {
    id: "aut_test",
    name: "Test",
    projectID: "project",
    sessionID: "ses_owner",
    directory: "/workspace",
    tz: "UTC",
    trigger: { type: "every", every: "1 minute" },
    action: { type: "prompt", prompt: "Review", to: { session: "ses_owner" } },
    status: "active",
    runCount: 0,
    time: { created: 0, updated: 0 },
  };

  it("describes each native trigger and retains complex cron syntax", () => {
    expect(describeTrigger({ type: "at", at: "2027-01-01T12:00" }, "UTC")).toBe(
      "Once at 2027-01-01T12:00",
    );
    expect(describeTrigger({ type: "at", at: "2027-01-01T12:00:00.000Z" }, "UTC")).toBe(
      `Once at ${formatRunTime(Date.UTC(2027, 0, 1, 12), "UTC")}`,
    );
    expect(describeTrigger(base.trigger, "UTC")).toBe("Every 1 minute");
    expect(describeTrigger({ type: "cron", cron: "0 9 * * 1-5" }, "UTC")).toBe(
      "Weekdays at 09:00 UTC",
    );
    expect(describeTrigger({ type: "cron", cron: "22 */3 * * *" }, "UTC")).toBe("Cron: 22 */3 * * *");
    expect(describeTrigger({ type: "event", server: "forge", event: "merge" }, "UTC")).toBe(
      "Event: forge / merge",
    );
    expect(describeCron("0 * * * *", "UTC")).toBe("Every hour");
  });

  it("uses native prompt targets and only derives the latest native child", () => {
    expect(describeAction(base)).toBe("Prompt the creating session");
    expect(
      describeAction(
        { ...base, action: { type: "prompt", prompt: "Review", to: { session: "ses_other" } } },
        "Review session",
      ),
    ).toBe("Prompt Review session");
    const subagent: AutomationInfo = {
      ...base,
      action: { type: "prompt", prompt: "Review", to: { subagent: "worker" } },
    };
    expect(describeAction(subagent)).toBe("Prompt a new worker subagent");
    expect(latestRunChild(subagent)).toBeUndefined();
    expect(latestRunChild({ ...subagent, runCount: 4 })).toBe("ses_aut_test_4");
    const code: AutomationInfo = { ...base, action: { type: "code", code: "return;" }, runCount: 4 };
    expect(describeAction(code)).toBe("Code Mode");
    expect(
      latestRunChild({ ...code, lastOutput: "Started subagent ses_aut_test_3" }),
    ).toBeUndefined();
    expect(latestRunChild({ ...code, lastOutput: "Started subagent ses_aut_test_4\nLog" })).toBe(
      "ses_aut_test_4",
    );
    expect(formatRunTime(0, "old/unsupported")).toBe("1970-01-01T00:00:00.000Z");
  });

  it("reuses a cached run-time formatter per time zone", () => {
    const realIntl = globalThis.Intl;
    let constructions = 0;
    const counting = {
      ...realIntl,
      DateTimeFormat: new Proxy(realIntl.DateTimeFormat, {
        construct(target, args) {
          constructions++;
          return Reflect.construct(target, args);
        },
      }),
    };
    let value = "";
    (globalThis as { Intl: typeof Intl }).Intl = counting as unknown as typeof Intl;
    try {
      for (let index = 0; index < 20; index++) value = formatRunTime(Date.UTC(2027, 0, 1, 12), "UTC");
    } finally {
      (globalThis as { Intl: typeof Intl }).Intl = realIntl;
    }
    expect(value).toBe("Jan 1, 2027, 12:00:00 PM UTC");
    expect(constructions).toBeLessThanOrEqual(1);
  });

  it("describes a native shell action without deriving a child session", () => {
    const shell: AutomationInfo = {
      ...base,
      action: { type: "shell", command: "echo hello" },
      runCount: 4,
      lastOutput: "Started subagent ses_aut_test_4",
    };
    expect(describeAction(shell)).toBe("Shell command");
    expect(latestRunChild(shell)).toBeUndefined();
  });
});

describe("automations store", () => {
  describe("automations", () => {
    test("lists the host's automations and one session's", async () => {
      const { core, host } = await extReady();
      const list = hostAutomations(host).list();
      const release = list.retain();
      await until(() => list.phase() === "ready", "the list");
      const session = hostAutomations(host).list("ses_fx_working");
      const releaseSession = session.retain();
      await until(() => session.phase() === "ready", "the session list");
      expect(session.data()!.map((automation) => automation.id).sort()).toEqual(["aut_fx_release", "aut_fx_standup"]);
      releaseSession();
      release();
    });

    test("pauses, resumes, deletes and creates, re-reading the lists", async () => {
      const { core, host } = await extReady();
      const automations = hostAutomations(host);
      const list = automations.list();
      const release = list.retain();
      await until(() => list.phase() === "ready", "the list");
      await automations.pause("aut_fx_standup");
      await until(() => list.data()!.find((entry) => entry.id === "aut_fx_standup")?.status === "paused", "the paused row");
      await automations.resume("aut_fx_standup");
      expect((await automations.get("aut_fx_standup")).status).toBe("active");
      await automations.remove("aut_fx_release");
      await until(() => !list.data()!.some((entry) => entry.id === "aut_fx_release"), "the deleted row");
      release();
    });

    test("edits in place with only the fields it carries, and needs manage and write", async () => {
      const { core, host, ext } = await extReady();
      const automations = hostAutomations(host);
      const list = automations.list();
      const release = list.retain();
      await until(() => list.phase() === "ready", "the list");
      const before = await automations.get("aut_fx_standup");
      const updated = await automations.update("aut_fx_standup", { name: "Daily notes", expires: "2027-01-01T00:00:00Z" });
      expect(updated).toMatchObject({ id: "aut_fx_standup", name: "Daily notes", runCount: 12, sessionID: before.sessionID, trigger: before.trigger });
      expect(updated.expires).toBe(Date.parse("2027-01-01T00:00:00Z"));
      await until(() => list.data()!.find((entry) => entry.id === "aut_fx_standup")?.name === "Daily notes", "the renamed row");
      expect((await automations.update("aut_fx_standup", { expires: false })).expires).toBeUndefined();
      expect(canEditAutomation(host)).toBe(true);
      for (const grants of [["automation.manage"], ["session.write"], ["session.read"]]) {
        ext.daemon.grants.set(grants);
        expect(canEditAutomation(host)).toBe(false);
        await expect(automations.update("aut_fx_standup", { name: "No" })).rejects.toThrow("Cannot edit automations on this host");
      }
      release();
    });

    test("permissions gate writes; a disabled-automations refusal is recognized", async () => {
      const { core, host, ext } = await extReady();
      expect(canManageAutomation(host)).toBe(true);
      ext.daemon.grants.set(["session.read"]);
      expect(canManageAutomation(host)).toBe(false);
      await expect(hostAutomations(host).pause("aut_fx_standup")).rejects.toThrow("Cannot manage automations on this host");
      const refusal = new ApiError("Forbidden", 403, undefined, {
        _tag: "ForbiddenError",
        message: "Automations are disabled; set experimental.automations in config",
      });
      expect(isAutomationsDisabled(refusal)).toBe(true);
      expect(isAutomationsDisabled(new Error("other"))).toBe(false);
    });

    test("combines hosts into one load state", () => {
      const online = { serverId: "a", connected: true, connectionStatus: "online" };
      const offline = { serverId: "b", connected: false, connectionStatus: "offline" };
      expect(automationListView([online, offline], [{ data: [], error: null, isPending: false }, { error: null, isPending: false }]).loadState).toBe("empty");
      expect(automationListView([offline], [{ error: null, isPending: false }]).loadState).toBe("offline");
      expect(automationListView([online], [{ error: new Error("x"), isPending: false }]).loadState).toBe("error");
      expect(automationListView([online], [{ error: null, isPending: true }]).loadState).toBe("loading");
    });
  });
});
