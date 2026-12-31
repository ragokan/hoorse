// Test entry: one transcript of 40 prompts (`@hoorse:dev/rail-turns` for more) with mixed row heights (short one-line turns and long
// Markdown replies; the tenth prompt an automation wake, whose id sorts after the others'), mounted in a
// wide desktop window so the messages rail shows. The host command `stream-turn` streams a new turn into it.
import { cleanup, host, mount, Storage, View } from "nsh";
import { Window } from "nsh/desktop";
import { createFixtureCore, fixtureTransport } from "../../../core/fixtures";
import type { MessageInfo, SessionInfo } from "../../../core/types";
import { AppearanceProvider } from "../../../ui/appearance";
import { AgentStreamView } from "../stream/agent-stream-view";
import { createTimelineViewState, type TimelineEnvironment } from "../view-state";

const RAIL_SESSION_ID = "ses_tl_rail";
const MIN = 60_000;
const now = Date.now();
const core = createFixtureCore({ now, offlineHost: false });
const fake = fixtureTransport(core);
const template = fake.sessions.get([...fake.sessions.keys()][0]!)!;
const TURNS = Number((await Storage.getItem("@hoorse:dev/rail-turns")) ?? 40);
const start = now - (TURNS * 4 + 20) * MIN;
let sequence = 0;
const messageID = (at: number) =>
  `msg_${(BigInt(Math.floor(at)) * 0x1000n + BigInt(++sequence)).toString(16).padStart(12, "0").slice(-12)}rl${String(sequence).padStart(12, "0")}`;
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
].join("\n");
const LONG_REPLY = [
  "The dispatcher retries a failed delivery with exponential backoff, doubling the delay each time up to a ceiling of thirty seconds.",
  "",
  "Without jitter every worker that failed in the same second retries in the same second, so the fallback path sees the load arrive in waves.",
  "",
  "1. Add full jitter to the fallback path.",
  "2. Cap the attempts at five in one place.",
  "3. Cover the cap and the jitter range in tests.",
  "",
  "```ts",
  "export function backoff(attempt: number): number {",
  "  const base = Math.min(30_000, 2 ** attempt * 100);",
  "  return Math.round(Math.random() * base);",
  "}",
  "```",
].join("\n");
const SHORT_REPLY = "Done: added the jitter and capped the attempts at five.";
const MEDIUM_REPLY = [
  "Read the queue implementation. Deliveries sit in a table-backed outbox polled every second, and four workers drain it by default.",
  "",
  "Order is preserved per endpoint: one in-flight delivery per endpoint at a time. A 410 disables the endpoint and drops its pending deliveries.",
].join("\n");

// Turn 10's prompt is an automation wake: OpenCode 2.6.0 delivers an automation's prompt as a synthetic message,
// which `message.list` reads apart from the user prompts. Its id (`msg_aut_*` before 2.6) sorts after every `msg_2…`
// id as strings, so it sorts after every other prompt in the chat though it sits at 10. The other ids lead with a hex
// digit that moves with the date; this one leads with `z` to sort last on any day.
const AUTOMATION_TURN = 9;
const automationPrompt = (at: number, text: string): MessageInfo =>
  ({
    id: `msg_zz_aut_${String(++sequence).padStart(12, "0")}_1`,
    type: "synthetic",
    text,
    time: { created: at },
    metadata: { source: "automation", automation: { id: "auto_retry_audit", name: "Retry audit", run: 3 } },
  }) as unknown as MessageInfo;

const messages: MessageInfo[] = [];
for (let turn = 0; turn < TURNS; turn++) {
  const at = start + turn * 4 * MIN;
  const prompt =
    turn % 5 === 0 || turn % 5 === 4
      ? LONG_PROMPT
      : turn % 5 === 1
        ? `Question ${turn + 1}: where is the retry delay applied?`
        : turn % 5 === 2
          ? `Prompt ${turn + 1}: add jitter to the fallback path and check the tests.`
          : `Turn ${turn + 1}: what happens on a 410?`;
  const text = `[#${String(turn + 1).padStart(2, "0")}] ${prompt}`;
  messages.push(turn === AUTOMATION_TURN ? automationPrompt(at, text) : user(at, text));
  const reply = turn % 4 === 0 ? LONG_REPLY : turn % 4 === 1 ? SHORT_REPLY : turn % 4 === 2 ? MEDIUM_REPLY : SHORT_REPLY;
  messages.push(assistant(at + 2000, reply));
  messages.push(idle(at + 70_000));
}
const info: SessionInfo = {
  ...template,
  id: RAIL_SESSION_ID,
  title: "Retry jitter audit",
  time: { created: start, updated: now - MIN },
};
delete (info as { parentID?: string }).parentID;
fake.sessions.set(info.id, info);
fake.timelines.set(info.id, { messages, pending: [], info });

let streamTurnCount = 0;
// A session that is running takes no second prompt: a turn sent while another streams waits for it.
let streaming: Promise<void> = Promise.resolve();
host.on("stream-turn", (prompt) => {
  streamTurnCount++;
  const options = {
    prompt: typeof prompt === "string" ? prompt : `Follow-up prompt ${streamTurnCount}: add the missing test.`,
    text: "Done: added the missing test.",
    tool: false,
  };
  streaming = streaming.then(() => fake.streamTurn(RAIL_SESSION_ID, options));
});

function RailPage() {
  const hostStore = core.host("local")!;
  const timeline = hostStore.openSession(RAIL_SESSION_ID);
  cleanup(() => timeline.release());
  const env: TimelineEnvironment = {
    host: hostStore,
    timeline,
    view: createTimelineViewState(),
    cwd: () => hostStore.session(RAIL_SESSION_ID)?.location.directory,
    writable: () => true,
    openFile: () => {},
    openSession: () => {},
  };
  return (
    <View class="flex-1" testID="page-rail">
      <AgentStreamView env={env} />
    </View>
  );
}

mount(() => (
  <Window id="main" title="Messages rail test" defaultSize={{ width: 1100, height: 900 }} titleBar={{ style: "hidden", controlsOffset: { x: 16, y: 14 } }}>
    <AppearanceProvider>
      <View class="flex-1 bg-surface0">
        <RailPage />
      </View>
    </AppearanceProvider>
  </Window>
));
