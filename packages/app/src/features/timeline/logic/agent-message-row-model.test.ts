import { describe, expect, test } from "nsh/test";
import { signal } from "nsh";
import { agentMessageRowModelWork, buildAgentMessageRowModel, createAgentMessageRowModel } from "./agent-message-row-model";

describe("agent message row model", () => {
  test("builds once per changed prop and reuses the model otherwise", () => {
    const text = signal("Short line.");
    const sender = { id: "ses_child", title: "Worker" };
    const props = {
      event: "message" as const,
      get sender() {
        return sender;
      },
      get text() {
        return text();
      },
    };
    const before = agentMessageRowModelWork.builds;
    const model = createAgentMessageRowModel(props);
    expect(model().preview).toBe("Short line.");
    expect(agentMessageRowModelWork.builds).toBe(before + 1);
    expect(model().preview).toBe("Short line.");
    expect(model().body).toBe("Short line.");
    expect(agentMessageRowModelWork.builds).toBe(before + 1);
    text.set("Changed line.");
    expect(model().preview).toBe("Changed line.");
    expect(model().body).toBe("Changed line.");
    expect(agentMessageRowModelWork.builds).toBe(before + 2);
  });

  const sender = { id: "ses_child", title: "Worker" };
  const build = (event: Parameters<typeof buildAgentMessageRowModel>[0]["event"], text: string, note?: string) => buildAgentMessageRowModel({ event, sender, text, ...(note ? { note } : {}) });

  test("each outcome has its badge; a free-form message carries no intent and so no badge", () => {
    const badge = (event: Parameters<typeof build>[0]) => build(event, "x").badge;
    expect(badge("message")).toBeNull();
    expect(badge("finished")).toEqual({ label: "Finished", tone: "success" });
    expect(badge("errored")).toEqual({ label: "Errored", tone: "error" });
    expect(badge("usage-limited")).toEqual({ label: "Usage limited", tone: "warning" });
    expect(badge("canceled")).toEqual({ label: "Canceled", tone: "muted" });
    expect(badge("permission-required")).toEqual({ label: "Needs permission", tone: "warning" });
    expect(badge("question-required")).toEqual({ label: "Question", tone: "warning" });
  });

  test("a notification shows its note; an error without one keeps the text it came with, a finish or a cancel says nothing more than its badge", () => {
    expect(build("finished", "Raw daemon text", "All 12 tests pass.").body).toBe("All 12 tests pass.");
    expect(build("errored", "  Provider returned 500  ").body.trim()).toBe("Provider returned 500");
    expect(build("finished", "Raw daemon text").body).toBe("");
    expect(build("canceled", "Raw daemon text").body).toBe("");
    expect(build("permission-required", "Allow psql?", "Allow psql?").body).toBe("Allow psql?");
  });

  test("another chat's message reads as a message: no badge, all of a short one, and a long one opens", () => {
    expect(build("peer-message", "  Ready when you are\nsecond line  ")).toEqual({
      badge: null,
      body: "  Ready when you are\nsecond line  ",
      preview: "Ready when you are",
      inlineText: "Ready when you are\nsecond line",
      lineCount: 2,
      collapsible: false,
    });
    expect(build("peer-message", "one\ntwo\nthree")).toMatchObject({ inlineText: "one", lineCount: 3, collapsible: true });
  });

  test("a short body shows whole in the row, a longer one shows its first line and opens; Markdown syntax is dropped from the row text only", () => {
    const short = build("message", "**Done** with `src/a.ts`");
    expect(short).toMatchObject({ inlineText: "Done with src/a.ts", body: "**Done** with `src/a.ts`", collapsible: false });
    const long = build("message", "# Plan\n- step one\n- step two\n- step three");
    expect(long).toMatchObject({ preview: "Plan", inlineText: "Plan", lineCount: 4, collapsible: true });
    expect(build("message", "x".repeat(200))).toMatchObject({ lineCount: 1, collapsible: true });
  });
});
