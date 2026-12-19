import { expect, test } from "bun:test";
import { isRecord } from "../shared/record";
import path from "node:path";
import { startFakeModel } from "../../test-utils/opencode-model";
import { startOpenCode } from "./test-server";

interface Reported {
  id: string;
  messageID: string;
  sessionID: string;
  input: { beforeCodeMode?: boolean };
  afterCodeMode?: boolean;
}

test("nested Code Mode calls have distinct IDs and native traces list every call", async () => {
  const code = `const first = await tools.probe.context({ n: 1 });
    const second = await tools.probe.context({ n: 2 });
    const [third, fourth] = await Promise.all([
      tools.probe.context({ n: 3 }),
      tools.probe.context({ n: 4 }),
    ]);
    return JSON.stringify([first, second, third, fourth]);`;
  const model = startFakeModel({
    turns: [
      { toolCalls: [{ name: "execute", args: { code } }] },
      { toolCalls: [{ name: "execute", args: { code } }] },
      { text: "Both scripts ran" },
    ],
  });
  const server = await startOpenCode({
    managed: true,
    config: {
      ...model.config,
      plugins: [path.resolve(import.meta.dir, "fixtures/context-probe")],
    },
  });
  try {
    const session = await server.client.session.create({
      location: { directory: server.directory },
    });
    await server.client.session.prompt({ sessionID: session.id, text: "Run the script twice" });
    await server.client.experimental.session.wait({ sessionID: session.id });
    const calls = (await server.client.session.context({ sessionID: session.id })).flatMap(
      (message) =>
        message.type === "assistant"
          ? message.content.flatMap((part) =>
              part.type === "tool" && part.name === "execute" && part.state.status === "completed"
                ? [{ messageID: message.id, callID: part.id, state: part.state }]
                : [],
            )
          : [],
    );
    expect(calls).toHaveLength(2);
    const seen = calls.flatMap((call) => {
      const text = call.state.content[0];
      if (text?.type !== "text") throw new Error("Expected text");
      expect(text.text).toStartWith("[");
      const reported: Reported[] = JSON.parse(text.text).map((entry: string) => JSON.parse(entry));
      expect(reported).toHaveLength(4);
      const ids = reported.map((entry) => entry.id);
      expect(new Set(ids).size).toBe(4);
      expect(ids).not.toContain(call.callID);
      for (const entry of reported) {
        expect(entry.messageID).toBe(call.messageID);
        expect(entry.sessionID).toBe(session.id);
        expect(entry.input.beforeCodeMode).toBe(true);
        expect(entry.afterCodeMode).toBe(true);
      }
      const traces = call.state.metadata?.toolCalls;
      if (!Array.isArray(traces)) throw new Error("Expected tool traces");
      const numbered = traces.map((trace) => {
        if (!isRecord(trace) || !isRecord(trace.input) || typeof trace.input.n !== "number")
          throw new Error("Expected numbered trace");
        return { tool: trace.tool, n: trace.input.n };
      });
      expect(numbered.map((trace) => trace.tool)).toEqual(Array(4).fill("probe.context"));
      expect(numbered.map((trace) => trace.n).toSorted((a, b) => a - b)).toEqual([1, 2, 3, 4]);
      return ids;
    });
    expect(new Set(seen).size).toBe(8);
  } finally {
    await server.stop();
    await model.stop();
  }
}, 60_000);
