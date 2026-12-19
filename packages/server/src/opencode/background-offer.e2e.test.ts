import { expect, test } from "bun:test";
import { startOpenCode } from "../../../../test-utils/opencode";
import { startFakeModel } from "../../../../test-utils/opencode-model";
import { field, isRecord } from "@hoorse/protocol/guards";

// What the app's "Move to background" offer reads from OpenCode, on the version under test, and what
// `session.background` moves (app: core/model/background-command.ts). With `full_codemode` the model has no
// `shell` tool: every long command is an `execute` script that OpenCode runs as a job.
interface Part {
  type: string;
  name?: string;
  state?: { status: string; metadata?: Record<string, unknown>; content?: { text?: string }[] };
  time?: { ran?: number };
}
interface Message {
  type: string;
  text?: string;
  content?: Part[];
}
function isMessage(value: unknown): value is Message {
  return (
    isRecord(value) &&
    typeof value.type === "string" &&
    (value.text === undefined || typeof value.text === "string") &&
    (value.content === undefined || (Array.isArray(value.content) && value.content.every(isPart)))
  );
}
function isPart(value: unknown): value is Part {
  return isRecord(value) && typeof value.type === "string";
}

// The synthetic message OpenCode adds when `session.background` moved work: the positive case of the second test's absence.
const MOVED = "User requested that active blocking work be moved to the background.";

const toolNames = (body: unknown): (string | undefined)[] => {
  const tools: unknown = isRecord(body) ? body.tools : undefined;
  if (!Array.isArray(tools)) return [];
  return tools.map((tool: unknown) => {
    const name = field(field(tool, "function"), "name");
    return typeof name === "string" ? name : undefined;
  });
};

async function until<T>(
  read: () => Promise<T | undefined>,
  what: string,
  timeout = 30_000,
): Promise<T> {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await Bun.sleep(250);
  }
}

async function start(model: ReturnType<typeof startFakeModel>, fullCodeMode: boolean) {
  const service = await startOpenCode({
    config: {
      ...model.config,
      agents: {
        ...model.config.agents,
        worker: { mode: "subagent", description: "worker", model: "hoorse-test/worker" },
      },
      experimental: fullCodeMode ? { full_codemode: true } : {},
    },
  });
  const session = await service.client.session.create({
    location: { directory: service.directory },
  });
  const messages = async (): Promise<Message[]> => {
    const list: readonly unknown[] = (
      await service.client.message.list({ sessionID: session.id, order: "asc", limit: 50 })
    ).data;
    return list.filter(isMessage);
  };
  const toolPart = async (name: string) =>
    (await messages())
      .flatMap((message) => message.content ?? [])
      .find((part) => part.type === "tool" && part.name === name);
  return { service, session, messages, toolPart };
}

test("a running Code Mode script carries what the offer reads, and session.background moves it", async () => {
  const offered: (string | undefined)[][] = [];
  const model = startFakeModel({
    turns: [
      {
        toolCalls: [
          {
            name: "execute",
            args: { code: "return await tools.shell({ command: 'sleep 5; echo finished' });" },
          },
        ],
      },
      { text: "Moved on." },
      { text: "Noticed." },
    ],
    onRequest: (request) => {
      if (request.kind === "primary") offered.push(toolNames(request.body));
    },
  });
  const { service, session, messages, toolPart } = await start(model, true);
  try {
    await service.client.session.prompt({ sessionID: session.id, text: "Run the build" });
    const running = await until(async () => {
      const part = await toolPart("execute");
      return part?.state?.status === "running" && part.state.metadata?.background === true
        ? part
        : undefined;
    }, "the script to run as a job");
    // No `shell` tool: the command is inside the script, which is the one call blocking the turn.
    expect(offered[0]).toContain("execute");
    expect(offered[0]).not.toContain("shell");
    expect(typeof running.time?.ran).toBe("number");
    // The job's flag can be read before the script's calls are recorded (CI: toolCalls undefined).
    const calls = await until(async () => {
      const part = await toolPart("execute");
      const recorded = part?.state?.metadata?.toolCalls;
      return Array.isArray(recorded) && recorded.length > 0 ? recorded : undefined;
    }, "the script's tool calls");
    expect(calls).toMatchObject([
      { tool: "shell", status: "running", input: { command: "sleep 5; echo finished" } },
    ]);

    await service.client.session.background({ sessionID: session.id });
    const moved = await until(async () => {
      const part = await toolPart("execute");
      return part?.state?.status === "completed" ? part : undefined;
    }, "the script's call to settle");
    const jobID = moved.state?.metadata?.jobID;
    expect(jobID).toEqual(expect.stringMatching(/^cm_/));
    expect(moved.state?.metadata?.background).toBeUndefined();
    expect(moved.state?.content?.[0]?.text).toContain("moved to the background");
    // OpenCode settles the blocked call first and writes this notice after it, so the call can read as completed one read before the notice exists.
    const notice = await until(
      async () =>
        (await messages()).find(
          (message) => message.type === "synthetic" && message.text?.includes(MOVED),
        ),
      "the moved-to-the-background notice",
    );
    expect(notice.text).toContain("- codemode:");

    // The script keeps running and reports how it ended.
    const result = await until(
      async () =>
        (await messages()).find(
          (message) =>
            message.type === "synthetic" &&
            message.text?.includes(`<background-result kind="codemode" id="${String(jobID)}"`),
        ),
      "the script's result",
    );
    expect(result.text).toContain('state="completed"');
    expect(result.text).toContain("finished");
  } finally {
    await service.stop();
    await model.stop();
  }
}, 90_000);

test("a subagent call settles at once, so it never blocks the turn and there is nothing to move", async () => {
  const model = startFakeModel({
    turns: [
      {
        toolCalls: [
          {
            name: "subagent",
            args: { agent: "worker", description: "Slow child", prompt: "Take your time" },
          },
        ],
      },
      { text: "Parent done." },
      { text: "Noticed." },
    ],
    scripts: { worker: [{ text: ["working", " still", " done"], delayMs: 1500 }] },
  });
  const { service, session, messages, toolPart } = await start(model, true);
  try {
    await service.client.session.prompt({ sessionID: session.id, text: "Delegate it" });
    const call = await until(async () => {
      const part = await toolPart("subagent");
      return part?.state?.status === "completed" ? part : undefined;
    }, "the subagent call to settle");
    // The child is still running when its call has settled.
    expect(call.state?.metadata?.status).toBe("running");
    await service.client.session.background({ sessionID: session.id });
    expect(
      (await messages()).some(
        (message) => message.type === "synthetic" && message.text?.includes(MOVED),
      ),
    ).toBe(false);
  } finally {
    await service.stop();
    await model.stop();
  }
}, 90_000);
