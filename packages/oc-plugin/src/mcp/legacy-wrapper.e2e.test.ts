import { expect, test } from "bun:test";
import path from "node:path";
import { startOpenCode } from "../delegation-catalog/test-server";
import { eventually } from "../../test-utils/fixtures";
import { startFakeModel } from "../../test-utils/opencode-model";

const flaky = path.join(import.meta.dir, "fixtures/flaky-server.ts");
const bun = [process.execPath, "--no-env-file", "--config=/dev/null"];
// Where an older config put the supervisor. The file is gone: the server only starts if the plugin
// takes the wrapper off the command.
const supervisor = "/checkout/packages/oc-plugin/src/mcp-supervise/mcp-supervise.ts";

const execute = (code: string) => ({ toolCalls: [{ name: "execute", args: { code } }] });
const echo = execute("return await tools.flaky.echo({});");
const crash = execute("return await tools.flaky.crash({});");

test("a config that still names mcp-supervise runs its server, and OpenCode brings it back after it exits", async () => {
  const model = startFakeModel({
    turns: [echo, { text: "one" }, crash, { text: "two" }, echo, { text: "three" }],
  });
  const server = await startOpenCode({
    config: {
      ...model.config,
      mcp: {
        servers: {
          flaky: { type: "local", command: [...bun, supervisor, ...bun, flaky] },
        },
      },
    },
  });
  try {
    await eventually(async () => {
      const { data } = await server.client.mcp.list();
      expect(data).toMatchObject([{ name: "flaky", status: { status: "connected" } }]);
    }, 20_000);
    const session = await server.client.session.create({
      location: { directory: server.directory },
    });
    // What each prompt's tool call answered: a string Code Mode returned, or the error that ended it.
    const results: string[] = [];
    for (const prompt of ["echo", "crash", "echo again"]) {
      await server.client.session.prompt({ sessionID: session.id, text: prompt });
      await eventually(async () => {
        const context = await server.client.session.context({ sessionID: session.id });
        expect(context.at(-1)).toMatchObject({ type: "idle" });
        const tool = context
          .flatMap((message) => (message.type === "assistant" ? message.content : []))
          .filter((part) => part.type === "tool");
        expect(tool).toHaveLength(results.length + 1);
        const state = tool.at(-1)!.state;
        const text = state.status === "completed" ? state.content[0] : undefined;
        results.push(text?.type === "text" ? text.text.replace(/^"|"$/g, "") : "");
      }, 20_000);
    }
    const [pid, interrupted, newPid] = results;
    expect(pid).toMatch(/^\d+$/);
    expect(newPid).toMatch(/^\d+$/);
    // The tools came back on a new process, and the session was never restarted.
    expect(newPid).not.toBe(pid);
    // The call the exit interrupted fails with OpenCode's own error and the server's stderr.
    expect(interrupted).toContain("exited with code 1");
    expect(interrupted).toContain("daemon control session closed");
  } finally {
    await server.stop();
    await model.stop();
  }
}, 60_000);
