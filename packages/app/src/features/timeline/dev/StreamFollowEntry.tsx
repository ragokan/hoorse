// A long Markdown transcript of 24 turns for the follow-to-end tests (stream-follow.test.tsx). The host ops
// stream-start, stream-text, stream-tool and stream-end run one live turn by hand, so the test paces its deltas.
import { host, mount } from "nsh";
import { HoorseApp } from "../../../app";
import { createFixtureCore, fixtureIds, fixtureTransport } from "../../../core/fixtures";
import { withExtFixtures } from "../../../core/ext/fixtures";
import { registerFeatures } from "../..";
import type { MessageInfo, SessionInfo } from "../../../core/types";

const core = createFixtureCore({ streamDelayMs: 5, offlineHost: false });
withExtFixtures(core);
const fake = fixtureTransport(core);
const SESSION = "ses_stream_follow";
const template = fake.sessions.get(fixtureIds.working)!;
const MIN = 60_000;
const now = Date.now();
const start = now - 300 * MIN;
let seq = 0;
const messageID = (at: number) =>
  `msg_${(BigInt(Math.floor(at)) * 0x1000n + BigInt(++seq)).toString(16).padStart(12, "0").slice(-12)}pr${String(seq).padStart(12, "0")}`;
const MODEL = { providerID: "anthropic", id: "claude-sonnet-5-5" };
const user = (at: number, text: string): MessageInfo => ({ id: messageID(at), type: "user", text, time: { created: at } }) as MessageInfo;
const assistant = (at: number, text: string): MessageInfo =>
  ({
    id: messageID(at),
    type: "assistant",
    agent: "build",
    model: MODEL,
    content: [{ type: "text", text }],
    cost: 0.04,
    tokens: { input: 2800, output: 410, reasoning: 60, cache: { read: 9000, write: 400 } },
    time: { created: at, firstToken: at + 600, completed: at + 20_000 },
    finish: "stop",
  }) as unknown as MessageInfo;
const idle = (at: number): MessageInfo => ({ id: messageID(at), type: "idle", outcome: "succeeded", time: { created: at } }) as MessageInfo;

const LONG_PROMPT = [
  "Here is what I found while checking the retry path last night:",
  "",
  "- the fallback path retries without jitter",
  "- the dispatcher cap is read from two different places",
  "- the tests only cover the happy path",
  "- the backoff base is duplicated in the worker and the dispatcher",
  "- one caller ignores the configured ceiling",
].join("\n");
const LONG_REPLY = [
  "The dispatcher retries a failed delivery with exponential backoff, doubling the delay each time up to a ceiling of thirty seconds.",
  "",
  "## What I changed",
  "",
  "1. Add full jitter to the fallback path.",
  "2. Cap the attempts at five in one place.",
  "3. Cover the cap and the jitter range in tests.",
  "4. Keep the existing ceiling for background workers.",
  "5. Document the new helper in the module README.",
  "",
  "- The worker pool reads the cap from a single constant now.",
  "- The dispatcher no longer computes its own delay.",
  "- Tests use a deterministic random source.",
  "",
  "\`\`\`ts",
  "export function backoff(attempt: number): number {",
  "  const base = Math.min(30_000, 2 ** attempt * 100);",
  "  return Math.round(Math.random() * base);",
  "}",
  "\`\`\`",
  "",
  "> Jitter trades a little average latency for far fewer thundering herds.",
  "",
  "A final paragraph that wraps over a couple of lines in the column so the row height is not just one line.",
].join("\n");

const messages: MessageInfo[] = [];
for (let turn = 0; turn < 24; turn++) {
  const at = start + turn * 4 * MIN;
  messages.push(user(at, `[#${String(turn + 1).padStart(2, "0")}] ${turn % 2 === 0 ? LONG_PROMPT : "Question " + (turn + 1) + ": where is the retry delay applied?"}`));
  messages.push(assistant(at + 2000, turn % 3 === 0 ? LONG_REPLY : turn % 3 === 1 ? LONG_REPLY : "Done: added the jitter and capped the attempts at five."));
  messages.push(idle(at + 70_000));
}
const info: SessionInfo = { ...template, id: SESSION, title: "Stream follow", time: { created: start, updated: now - MIN } };
delete (info as { parentID?: string }).parentID;
fake.sessions.set(info.id, info);
fake.timelines.set(info.id, { messages, pending: [], info });

let work: { at: Record<string, unknown>; text: string } | undefined;
host.on("stream-start", () => {
  const location = info.location;
  const inboxID = messageID(now);
  fake.emit("session.inbox.enqueued", { sessionID: SESSION, inboxID, item: { type: "user", delivery: "queue", payload: { text: "Stream a long reply, please." } } });
  fake.emit("session.inbox.delivered", { sessionID: SESSION, inboxID });
  fake.emit("session.execution.started", { sessionID: SESSION }, { location });
  fake.active.add(SESSION);
  const at = { sessionID: SESSION, assistantMessageID: messageID(now) };
  fake.emit("session.step.started", { ...at, agent: "build", model: info.model, started: Date.now() });
  fake.emit("session.reasoning.started", at);
  fake.emit("session.reasoning.delta", { ...at, delta: "Let me think about the retry path first." });
  fake.emit("session.reasoning.ended", { ...at, text: "Let me think about the retry path first." });
  fake.emit("session.text.started", at);
  work = { at, text: "" };
});
host.on("stream-text", (payload) => {
  const delta = (payload as { delta?: string } | null)?.delta ?? "";
  if (!work) return;
  work.text += delta;
  fake.emit("session.text.delta", { ...work.at, delta });
});
host.on("stream-tool", () => {
  if (!work) return;
  const id = `call_${messageID(now).slice(-10)}`;
  const input = { command: "bun test --watch", workdir: info.location.directory };
  fake.emit("session.tool.input.started", { ...work.at, id, name: "shell" });
  fake.emit("session.tool.input.delta", { ...work.at, id, delta: JSON.stringify(input) });
  fake.emit("session.tool.input.ended", { ...work.at, id, text: JSON.stringify(input) });
  fake.emit("session.tool.called", { ...work.at, id, input, executed: true });
  fake.emit("session.tool.success", { ...work.at, id, content: [{ type: "text", text: "12 pass\n0 fail" }], metadata: { exit: 0 }, executed: true });
});
host.on("stream-end", () => {
  if (!work) return;
  fake.emit("session.text.ended", { ...work.at, text: work.text });
  fake.emit("session.step.ended", { ...work.at, finish: "stop", cost: 0.02, tokens: { input: 900, output: 240 } });
  fake.emit("session.execution.succeeded", { sessionID: SESSION }, { location: info.location });
  work = undefined;
});
registerFeatures(core);
mount(() => <HoorseApp core={core} />);
