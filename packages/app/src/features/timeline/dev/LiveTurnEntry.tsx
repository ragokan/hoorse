// Test entry: the app over the fixture host, the idle fixture chat grown to eight
// finished turns, and a turn the test streams into word by word, or with a running call and a thought (`host.on`). `reads` stores how often the app
// read the chat's prompt index (`test:prompt-reads`).
import { host, mount, Storage } from "nsh";
import { createFixtureCore, fixtureIds, fixtureTransport } from "../../../core/fixtures";
import type { MessageInfo } from "../../../core/types";
import { registerFeatures } from "../..";
import { HoorseApp } from "../../../app/root";

const core = createFixtureCore();
const fake = fixtureTransport(core);
const id = fixtureIds.idle;
const session = fake.sessions.get(id)!;
const start = Date.now() - 3_600_000;
let sequence = 0;
const messageID = (at: number) =>
  `msg_${(BigInt(at) * 0x1000n + BigInt(++sequence)).toString(16).padStart(12, "0").slice(-12)}lt${String(sequence).padStart(12, "0")}`;
const messages: MessageInfo[] = [];
for (let turn = 0; turn < 8; turn++) {
  const at = start + turn * 60_000;
  messages.push({ id: messageID(at), type: "user", text: `Question ${turn}`, time: { created: at } } as MessageInfo);
  messages.push({
    id: messageID(at + 1_000),
    type: "assistant",
    agent: "build",
    model: session.model,
    content: [{ type: "text", text: `Answer ${turn}.` }],
    cost: 0.01,
    tokens: { input: 100, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: at + 1_000, firstToken: at + 1_200, completed: at + 4_000 },
    finish: "stop",
  } as MessageInfo);
  messages.push({ id: messageID(at + 5_000), type: "idle", outcome: "succeeded", time: { created: at + 5_000 } } as MessageInfo);
}
fake.timelines.set(id, { ...fake.timelines.get(id)!, messages });

let assistantMessageID = "";
let words = 0;
host.on("start-turn", () => {
  fake.emit("session.execution.started", { sessionID: id }, { location: session.location });
  assistantMessageID = messageID(Date.now());
  fake.emit("session.step.started", { sessionID: id, assistantMessageID, agent: "build", model: session.model, started: Date.now() });
  fake.emit("session.text.started", { sessionID: id, assistantMessageID });
});
host.on("delta", () => {
  fake.emit("session.text.delta", { sessionID: id, assistantMessageID, delta: `word-${++words} ` });
});
host.on("tool", () => {
  const call = { sessionID: id, assistantMessageID, id: "call_live" };
  fake.emit("session.text.ended", { sessionID: id, assistantMessageID, text: `word-${words} ` });
  fake.emit("session.tool.input.started", { ...call, name: "shell" });
  fake.emit("session.tool.called", { ...call, input: { command: "sleep 60" }, executed: true });
});
host.on("think", () => {
  fake.emit("session.reasoning.started", { sessionID: id, assistantMessageID });
  fake.emit("session.reasoning.delta", { sessionID: id, assistantMessageID, delta: "The command still runs." });
});
host.on("reads", () => {
  const prompts = fake.calls.filter((call) => call.path === `/api/session/${id}/message` && call.query?.type === "user").length;
  void Storage.setItem("test:prompt-reads", String(prompts));
});
// Stream frames a relay or host drop and reconnect sends (the reconnect test).
host.on("drop", () => fake.frame({ type: "disconnected" }));
host.on("back", () => fake.frame({ type: "reset", reason: "reconnect" }));
host.on("resume", () => fake.frame({ type: "resumed", added: { discovery: false, folders: [], sessions: [id] } }));

registerFeatures(core);
mount(() => <HoorseApp core={core} />);