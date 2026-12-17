import { describe, expect, test } from "nsh/test";
import type { AutomationInfo } from "@opencode/client";
import { AutomationEditModel, editBlocker } from "./edit-model";

const prompt: AutomationInfo = {
  id: "aut_edit",
  name: "Standup",
  projectID: "project",
  sessionID: "ses_owner",
  directory: "/workspace",
  tz: "Europe/Istanbul",
  trigger: { type: "cron", cron: "0 9 * * 1-5", tz: "Europe/Istanbul" },
  action: { type: "prompt", prompt: "Summarize", to: { session: "ses_target" } },
  status: "active",
  runCount: 4,
  time: { created: 0, updated: 0 },
};
const code: AutomationInfo = {
  ...prompt,
  action: { type: "code", code: "return 1;", args: { a: 1 } },
  timeout: "5 minutes",
  expires: Date.UTC(2027, 0, 1, 12),
};

const unsent = async () => {
  throw new Error("nothing should be sent");
};

describe("automation edit model", () => {
  test("an untouched form sends nothing", async () => {
    const model = new AutomationEditModel(code);
    expect(model.changed()).toBe(false);
    expect(model.patch()).toEqual({});
    expect(await model.submit(unsent)).toBe(true);
  });

  test("sends only the fields that changed", () => {
    const model = new AutomationEditModel(code);
    model.setName("  Nightly  ");
    model.setTimeout("15 minutes");
    expect(model.patch()).toEqual({ name: "Nightly", timeout: "15 minutes" });
  });

  test("an emptied expiry or timeout is removed with false, an untouched one is kept", () => {
    const model = new AutomationEditModel(code);
    model.setExpires("");
    model.setTimeout("");
    expect(model.patch()).toEqual({ expires: false, timeout: false });
    // Nothing to remove from an automation without one.
    const plain = new AutomationEditModel(prompt);
    plain.setExpires("");
    expect(plain.patch()).toEqual({});
    plain.setExpires("in 8 hours");
    expect(plain.patch()).toEqual({ expires: "in 8 hours" });
  });

  test("seeds the expiry as an instant", () => {
    expect(new AutomationEditModel(code).expires()).toBe("2027-01-01T12:00:00.000Z");
  });

  test("a prompt has no timeout, and a changed prompt keeps its target", () => {
    const model = new AutomationEditModel(prompt);
    expect(model.hasTimeout).toBe(false);
    model.setTimeout("1 minute");
    model.setAction("Summarize and post");
    expect(model.patch()).toEqual({ action: { type: "prompt", prompt: "Summarize and post", to: { session: "ses_target" } } });
  });

  test("a changed code action keeps its arguments, a shell action just its command", () => {
    const model = new AutomationEditModel(code);
    model.setAction("return 2;");
    expect(model.patch()).toEqual({ action: { type: "code", code: "return 2;", args: { a: 1 } } });
    const shell = new AutomationEditModel({ ...code, action: { type: "shell", command: "bun outdated" } });
    shell.setAction("bun update");
    expect(shell.patch()).toEqual({ action: { type: "shell", command: "bun update" } });
  });

  test("a changed trigger carries the zone the details show; each kind keeps its own draft", () => {
    const model = new AutomationEditModel(prompt);
    model.setTrigger("30 8 * * *");
    expect(model.patch()).toEqual({ trigger: { type: "cron", cron: "30 8 * * *", tz: "Europe/Istanbul" } });
    model.setKind("every");
    expect(model.triggerText()).toBe("");
    model.setTrigger("2 hours");
    expect(model.patch()).toEqual({ trigger: { type: "every", every: "2 hours", tz: "Europe/Istanbul" } });
    model.setKind("cron");
    expect(model.triggerText()).toBe("30 8 * * *");
    model.setTrigger("0 9 * * 1-5");
    expect(model.patch()).toEqual({});
  });

  test("an error shows once the field was edited, and every error once a save was tried", async () => {
    const model = new AutomationEditModel(prompt);
    model.setAction("");
    expect(model.error("action")).toBe("Prompt is required");
    expect(model.error("name")).toBeNull();
    model.setName(" ");
    expect(model.error("name")).toBe("Name is required");
    model.setName("Standup");
    expect(model.error("name")).toBeNull();
    const untouched = new AutomationEditModel(prompt);
    untouched.setTrigger("");
    expect(await untouched.submit(unsent)).toBe(false);
    expect(untouched.error("trigger")).toBe("Cron expression is required");
  });

  test("a failed save keeps the form and its message until the next edit", async () => {
    const model = new AutomationEditModel(code);
    model.setTimeout("soon");
    expect(await model.submit(async () => Promise.reject(new Error("Invalid timeout: soon")))).toBe(false);
    expect(model.failure()).toBe("Invalid timeout: soon");
    expect(model.pending()).toBe(false);
    model.setTimeout("1 minute");
    expect(model.failure()).toBeNull();
    const sent: unknown[] = [];
    expect(await model.submit(async (patch) => void sent.push(patch))).toBe(true);
    expect(sent).toEqual([{ timeout: "1 minute" }]);
  });

  test("an MCP event watch has no Edit", () => {
    expect(editBlocker(prompt)).toBeNull();
    const watch: AutomationInfo = { ...prompt, trigger: { type: "event", server: "forge", event: "merge" } };
    expect(editBlocker(watch)).toContain("automation_update");
  });
});
