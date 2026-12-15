import { describe, expect, test } from "nsh/test";
import { signal } from "nsh";
import { agentMessageRowModelWork, createAgentMessageRowModel } from "./agent-message-row-model";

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
});
