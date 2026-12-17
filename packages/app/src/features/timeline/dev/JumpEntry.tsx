// Test entry for the Work card's Attention block and jump (H2): one transcript with a `needs_user` call
// deep in older history, a completed one, one with no detail, a pending/running one, a failed one, and
// generic `edit_work_items` / `needs_user_done` calls beside them, over the local fixture host.
// Host commands: `jump` { messageID, callID? } runs jumpToMessage and reports it on `jump-result`;
// `expand-group` presses the tool call group host row (for a folded jump target).
import { cleanup, host, mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { createFixtureCore, fixtureCompleted, fixtureTransport } from "../../../core/fixtures";
import type { AssistantContent, MessageInfo, SessionInfo, ToolState } from "../../../core/types";
import { AppearanceProvider } from "../../../ui/appearance";
import { jumpToMessage } from "../jump";
import { AgentStreamView } from "../stream/agent-stream-view";
import { createTimelineViewState, type TimelineEnvironment } from "../view-state";

export const JUMP_SESSION_ID = "ses_tl_jump";
const MIN = 60_000;
const now = Date.now();
const core = createFixtureCore({ now, offlineHost: false });
const fake = fixtureTransport(core);
const template = fake.sessions.get([...fake.sessions.keys()][0]!)!;
let sequence = 0;
const messageID = () => `msg_jump${String(++sequence).padStart(12, "0")}`;
const MODEL = { providerID: "anthropic", id: "claude-sonnet-5-5" };
const user = (at: number, text: string): MessageInfo => ({ id: messageID(), type: "user", text, time: { created: at } }) as MessageInfo;
const assistant = (at: number, content: AssistantContent[]): MessageInfo =>
  ({
    id: messageID(),
    type: "assistant",
    agent: "build",
    model: MODEL,
    content,
    cost: 0.04,
    tokens: { input: 2800, output: 410, reasoning: 60, cache: { read: 9000, write: 400 } },
    time: { created: at, firstToken: at + 600, completed: at + 20_000 },
    finish: "stop",
  }) as unknown as MessageInfo;
const idle = (at: number): MessageInfo => ({ id: messageID(), type: "idle", outcome: "succeeded", time: { created: at } }) as MessageInfo;
const tool = (id: string, name: string, state: ToolState, at: number): AssistantContent => ({
  type: "tool",
  id,
  name,
  state,
  time: { created: at, ...(state.status !== "streaming" ? { ran: at + 200 } : {}), ...(state.status === "completed" ? { completed: at + 1800 } : {}) },
});

// The start: a user prompt, then a reply holding the needs_user call (the jump target) and a generic edit_work_items row.
const start = now - 120 * MIN;
export const DEEP_PROMPT = "Split #675 into three stacked pull requests and link them to this session. Fix whatever CI flags.";
export const DEEP_NEED_TITLE = "Pick the admin route slug";
export const DEEP_NEED_DETAIL = "`/admin/search` or `/admin/find`? Both work; the e2e spec and the docs need one before I write them.";
const deepMessages: MessageInfo[] = [];
const deepPrompt = user(start, DEEP_PROMPT);
deepMessages.push(deepPrompt);
const deepReplyAt = start + 1000;
const deepReply = assistant(deepReplyAt, [
  tool("call_jump_deep_link", "edit_work_items", fixtureCompleted({ add: ["#675"] }, JSON.stringify({ added: [{ ref: "rendair/rendair#675", kind: "issue", title: "Better Auth reads", url: "https://github.com/rendair/rendair/issues/675" }], updated: [], removed: [], refused: [] })), deepReplyAt),
  tool("call_jump_deep_need", "needs_user", fixtureCompleted({ title: DEEP_NEED_TITLE, detail: DEEP_NEED_DETAIL }, JSON.stringify({ id: "need_deep" })), deepReplyAt + 100),
]);
deepMessages.push(deepReply);
deepMessages.push(idle(deepReplyAt + 2000));

// Enough later turns that the deep message sits on an older page (the first page is 20 messages).
const filler: MessageInfo[] = [];
for (let turn = 0; turn < 15; turn++) {
  const at = start + (10 + turn * 6) * MIN;
  filler.push(user(at, `Follow-up ${turn + 1}: check the reads and report.`));
  filler.push(assistant(at + 1000, [{ type: "text", text: `Checked batch ${turn + 1}. Nothing else needs you.` }]));
  filler.push(idle(at + 4000));
}

// The tail: every status of needs_user, with and without detail, plus generic edit_work_items / needs_user_done rows.
const tailStart = now - 5 * MIN;
const tail: MessageInfo[] = [];
tail.push(user(tailStart, "Show every Attention state."));
const statuses = assistant(tailStart + 1000, [
  tool("call_jump_running", "needs_user", { status: "running", input: { title: "Approve the deploy", detail: "Run `bun run release` once CI is green." }, metadata: {} }, tailStart + 1000),
  tool("call_jump_completed", "needs_user", fixtureCompleted({ title: "Rotate the staging token", detail: "Paste the new token in `.env.staging`." }, JSON.stringify({ id: "need_2" })), tailStart + 1100),
  tool("call_jump_nodetail", "needs_user", fixtureCompleted({ title: "Confirm the release branch" }, JSON.stringify({ id: "need_3" })), tailStart + 1200),
  tool("call_jump_done", "needs_user_done", fixtureCompleted({ id: "need_2" }, JSON.stringify({ resolved: true })), tailStart + 1300),
  tool("call_jump_link2", "edit_work_items", fixtureCompleted({ add: ["#680"] }, JSON.stringify({ added: [{ ref: "rendair/rendair#680", kind: "pr", title: "Sign-in and admin search", url: "https://github.com/rendair/rendair/pull/680" }], updated: [], removed: [], refused: [] })), tailStart + 1400),
]);
tail.push(statuses);
tail.push(idle(tailStart + 5000));

const info: SessionInfo = { ...template, id: JUMP_SESSION_ID, title: "Better Auth reads (#675)", time: { created: start, updated: now - MIN } };
delete (info as { parentID?: string }).parentID;
fake.sessions.set(info.id, info);
fake.timelines.set(info.id, { messages: [...deepMessages, ...filler, ...tail], pending: [], info });

export const DEEP_PROMPT_ID = deepPrompt.id;
export const DEEP_NEED_MESSAGE_ID = deepReply.id;
export const DEEP_NEED_CALL_ID = "call_jump_deep_need";
export const DEEP_LINK_MESSAGE_ID = deepReply.id;
export const DEEP_LINK_CALL_ID = "call_jump_deep_link";

const jumped = signal("none");

host.on("jump", async (payload) => {
  const input = (payload ?? {}) as { messageID: string; callID?: string };
  const result = await jumpToMessage({ hostId: "local", sessionId: JUMP_SESSION_ID, messageID: input.messageID, callID: input.callID });
  jumped.set(result ? "jumped" : "missed");
});

function JumpPage() {
  const hostStore = core.host("local")!;
  const timeline = hostStore.openSession(JUMP_SESSION_ID);
  cleanup(() => timeline.release());
  const env: TimelineEnvironment = {
    host: hostStore,
    timeline,
    view: createTimelineViewState(),
    cwd: () => hostStore.session(JUMP_SESSION_ID)?.location.directory,
    writable: () => true,
    openFile: () => {},
    openSession: () => {},
  };
  return (
    <View class="flex-1" testID="page-jump">
      <AgentStreamView env={env} />
      <View testID="jump-result" class="absolute bottom-1 left-1">
        <Text class="text-foreground-muted">{jumped()}</Text>
      </View>
    </View>
  );
}

mount(() => (
  <Window id="main" title="Jump test" defaultSize={{ width: 1100, height: 800 }} titleBar={{ style: "hidden", controlsOffset: { x: 16, y: 14 } }}>
    <AppearanceProvider>
      <View class="flex-1 bg-surface0">
        <JumpPage />
      </View>
    </AppearanceProvider>
  </Window>
));
