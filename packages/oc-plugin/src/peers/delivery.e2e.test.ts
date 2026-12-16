import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { startOpenCode } from "../../test-utils/opencode.js";
import { startFakeModel, type ModelTurn } from "../../test-utils/opencode-model.js";
import { eventually, git, repository } from "../../test-utils/fixtures";
import { awaitLocationPlugins } from "../runtime/activation.js";

test("peer_send steers, queues and wakes a session in a different OpenCode project", async () => {
  const senderTurns: ModelTurn[] = [];
  const receiverTurns: ModelTurn[] = [];
  const model = startFakeModel({ turns: senderTurns, scripts: { receiver: receiverTurns } });
  const release = Promise.withResolvers<void>();
  let service: Awaited<ReturnType<typeof startOpenCode>> | undefined;
  try {
    service = await startOpenCode({
      managed: true,
      config: { ...model.config, permissions: [{ action: "*", resource: "*", effect: "allow" }] },
      plugins: [resolve(import.meta.dir, "../..")],
    });
    const { client } = service;
    const left = await repository(service.root, "left");
    const right = await repository(service.root, "right");
    await git(right, "commit", "--amend", "-m", "Distinct project root");
    const sender = await client.session.create({ location: { directory: left }, title: "Sender" });
    const receiver = await client.session.create({
      location: { directory: right },
      title: "Receiver",
      model: { providerID: "hoorse-test", id: "receiver" },
    });
    expect(sender.projectID).not.toBe(receiver.projectID);
    expect(sender.location.directory).toBe(left);
    expect(receiver.location.directory).toBe(right);
    await awaitLocationPlugins({
      base: new URL(service.url),
      directory: left,
      headers: {
        authorization: "Basic " + Buffer.from("opencode:" + service.password).toString("base64"),
      },
      pluginID: "opencode-improved",
      signal: AbortSignal.timeout(8000),
    });
    const input = { sessionID: receiver.id };
    const runSender = async (name: string, args: Record<string, unknown>) => {
      senderTurns.push({ toolCalls: [{ name, args }] }, { text: "Sender finished" });
      await client.session.prompt({ sessionID: sender.id, text: "Please talk to " + receiver.id });
      await client.experimental.session.wait({ sessionID: sender.id });
      const { data } = await client.message.list({
        sessionID: sender.id,
        type: "assistant",
        limit: 2,
      });
      const result = data
        .flatMap((message) => (message.type === "assistant" ? message.content : []))
        .find((part) => part.type === "tool");
      if (result?.type !== "tool" || result.state.status !== "completed")
        throw new Error("Expected a completed " + name + " tool call");
      return result.state.content[0];
    };
    const send = (text: string, delivery?: "queue" | "steer") =>
      runSender("peer_send", { ...input, message: text, delivery });
    const requests = () => model.requests.filter((request) => request.model === "receiver");
    const notes = () => client.message.list({ ...input, type: "synthetic" });
    receiverTurns.push({ text: "Idle wake answered" });
    await send("Cross-project idle wake", "queue");
    await eventually(async () => expect(requests()).toHaveLength(1));
    await client.experimental.session.wait(input);
    expect(JSON.stringify(requests()[0]?.body)).toContain("Cross-project idle wake");
    expect((await notes()).data).toMatchObject([
      { type: "synthetic", text: expect.stringContaining("Cross-project idle wake") },
    ]);

    receiverTurns.push(
      {
        responseGate: release.promise,
        toolCalls: [{ name: "shell", args: { command: "printf proof" } }],
      },
      { text: "Running turn continued" },
      { text: "Queued turn answered" },
    );
    await client.session.prompt({ ...input, text: "Hold the running turn." });
    await eventually(async () => expect(requests()).toHaveLength(2));
    const checked = await runSender("execute", {
      code: "return await tools.delegation.peer_status(" + JSON.stringify(input) + ");",
    });
    expect(checked).toMatchObject({
      type: "text",
      text: expect.stringContaining('"state":"busy"'),
    });
    expect(await client.session.inbox.list(input)).toEqual([]);
    await send("Cross-project queue marker", "queue");
    await send("Cross-project steer marker");
    const inbox = await client.session.inbox.list(input);
    expect(inbox.map((item) => [item.type, item.delivery])).toEqual([
      ["synthetic", "queue"],
      ["synthetic", "steer"],
    ]);
    expect(requests()).toHaveLength(2);
    release.resolve();
    await eventually(async () => expect(requests()).toHaveLength(4));
    await client.experimental.session.wait(input);
    expect(JSON.stringify(requests()[2]?.body)).toContain("Cross-project steer marker");
    expect(JSON.stringify(requests()[2]?.body)).not.toContain("Cross-project queue marker");
    expect(JSON.stringify(requests()[3]?.body)).toContain("Cross-project queue marker");
    expect((await notes()).data.map((message) => message.type)).toEqual([
      "synthetic",
      "synthetic",
      "synthetic",
    ]);
  } finally {
    release.resolve();
    await service?.stop();
    await model.stop();
  }
}, 60_000);
