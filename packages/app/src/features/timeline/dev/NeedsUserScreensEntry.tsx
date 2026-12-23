// Screenshot entry for the Attention block (INTERFACES.md section 9.6): the 02-jump transcript of the
// Work card mockups over the local fixture host. Host command `tint` jumps to the needs_user call,
// tinting the block surface2 for 1.2 s. The session's Work record holds the item, so the block has its Resolve and Answer
// buttons (the Work model's, as SessionScreen wires them); `viewer` takes the host's session.write away and
// `fail-prompt` makes the next prompt fail.
import { cleanup, host, mount, View } from "nsh";
import { Window } from "nsh/desktop";
import { createFixtureCore, fixtureCompleted, fixtureTransport } from "../../../core/fixtures";
import { withExtFixtures } from "../../../core/ext/fixtures";
import { workModel } from "../../work/store";
import type { AssistantContent, MessageInfo, SessionInfo, ToolState } from "../../../core/types";
import { AppearanceProvider } from "../../../ui/appearance";
import { jumpToMessage } from "../jump";
import { AgentStreamView } from "../stream/agent-stream-view";
import { createTimelineViewState, type TimelineEnvironment } from "../view-state";

export const SCREENS_SESSION_ID = "ses_tl_needs_screens";
/** The item's message: prose with code spans, then a command to copy. */
export const NEED_DETAIL =
  "`/admin/search` or `/admin/find`? Both work; the e2e spec and the docs need one before I write them. This lists what uses them:\n\n```bash\ngit grep -n \"/admin/\" -- e2e docs\n```";
const MIN = 60_000;
const now = Date.now();
const core = createFixtureCore({ now, offlineHost: false });
const daemon = withExtFixtures(core, { now }).get("local")!.daemon;
const fake = fixtureTransport(core);
const template = fake.sessions.get([...fake.sessions.keys()][0]!)!;
let sequence = 0;
const messageID = () => `msg_need${String(++sequence).padStart(12, "0")}`;
const MODEL = { providerID: "anthropic", id: "claude-sonnet-5-5" };
const user = (at: number, text: string): MessageInfo => ({ id: messageID(), type: "user", text, time: { created: at } }) as MessageInfo;
const assistant = (at: number, content: AssistantContent[]): MessageInfo =>
  ({
    id: messageID(),
    type: "assistant",
    agent: "build",
    model: MODEL,
    content,
    cost: 0.06,
    tokens: { input: 3800, output: 540, reasoning: 120, cache: { read: 21_000, write: 900 } },
    time: { created: at, firstToken: at + 800, completed: at + 12_000 },
    finish: "stop",
  }) as unknown as MessageInfo;
const tool = (id: string, name: string, state: ToolState, at: number): AssistantContent => ({
  type: "tool",
  id,
  name,
  state,
  time: { created: at, ran: at + 200, completed: at + 1800 },
});
const editState = (path: string, patch: string): ToolState =>
  fixtureCompleted({ path, oldString: "", newString: "" }, "Edited " + path, { files: [{ file: path, patch }] });

// The 02-jump transcript (the mockups' TXP.jumped), five turns grouped as one flowing column.
const start = now - 30 * MIN;
const messages: MessageInfo[] = [];
const at = (s: number) => start + s * 1000;
messages.push(user(at(0), "Split #675 into three stacked pull requests and link them to this session. Fix whatever CI flags."));
messages.push(
  assistant(at(10), [
    {
      type: "text",
      text: "I split the Better Auth reads by kind of read: the shared checks, then the common kinds, then sign-in and the admin search. Each pull request builds on the one before it.",
    },
    tool(
      "call_need_screens_link",
      "edit_work_items",
      fixtureCompleted({ add: ["#675"] }, JSON.stringify({ added: [{ ref: "rendair/rendair#675", kind: "issue", title: "Better Auth reads", url: "https://github.com/rendair/rendair/issues/675" }], updated: [], removed: [], refused: [] })),
      at(14),
    ),
    {
      type: "text",
      text: "One thing only you can decide before I write the admin search docs. I’ll keep going on the reads meanwhile.",
    },
    tool(
      "call_need_screens_need",
      "needs_user",
      fixtureCompleted(
        {
          title: "Pick the admin route slug",
          detail: NEED_DETAIL,
        },
        JSON.stringify({ id: "need_screens" }),
      ),
      at(18),
    ),
    tool(
      "call_need_screens_edit1",
      "edit",
      editState(
        "src/auth/reads/common.ts",
        "--- a/src/auth/reads/common.ts\n+++ b/src/auth/reads/common.ts\n@@ -1,4 +1,5 @@\n-export const read = db.read\n+import { sharedRead } from \"./shared\"\n+export const read = (input: Input) => sharedRead(input)\n export const checks = read\n export const kinds = read\n",
      ),
      at(24),
    ),
    tool(
      "call_need_screens_edit2",
      "edit",
      editState(
        "src/auth/reads/admin.ts",
        "--- a/src/auth/reads/admin.ts\n+++ b/src/auth/reads/admin.ts\n@@ -1,3 +1,4 @@\n-import { read } from \"./common\"\n+import { read } from \"./common\"\n+import { adminRead } from \"./shared\"\n+\n-export const adminRead = read\n+export const adminRead = adminRead\n",
      ),
      at(25),
    ),
    {
      type: "text",
      text: "The common kinds now read through one helper, so #679 shrinks to the type changes.",
    },
  ]),
);
messages.push({ id: messageID(), type: "idle", outcome: "succeeded", time: { created: at(40) } } as MessageInfo);

const info: SessionInfo = {
  ...template,
  id: SCREENS_SESSION_ID,
  title: "Better Auth reads (#675)",
  time: { created: start, updated: now - MIN },
  metadata: {
    ...template.metadata,
    "opencode-improved.work": {
      v: 1,
      sessionID: SCREENS_SESSION_ID,
      rev: 1,
      links: [],
      needs: [
        {
          id: "need_screens",
          title: "Pick the admin route slug",
          detail: NEED_DETAIL,
          messageID: messages[1]!.id,
          callID: "call_need_screens_need",
          created: at(18),
        },
      ],
    },
  },
};
delete (info as { parentID?: string }).parentID;
fake.sessions.set(info.id, info);
fake.timelines.set(info.id, { messages, pending: [], info });

/** The needs_user call's message and call ids in the screenshot session (the jump target). */
export const SCREENS_NEED = { messageID: messages[1]!.id, callID: "call_need_screens_need", title: "Pick the admin route slug" };

host.on("viewer", () => {
  daemon.grants.set(["session.read"]);
});
host.on("fail-prompt", () => {
  core.host("local")!.api.prompt = async () => {
    throw new Error("The session is busy");
  };
});
host.on("tint", async () => {
  await jumpToMessage({ hostId: "local", sessionId: SCREENS_SESSION_ID, messageID: SCREENS_NEED.messageID, callID: SCREENS_NEED.callID });
});

function Page() {
  const hostStore = core.host("local")!;
  const timeline = hostStore.openSession(SCREENS_SESSION_ID);
  cleanup(() => timeline.release());
  const env: TimelineEnvironment = {
    host: hostStore,
    timeline,
    view: createTimelineViewState(),
    cwd: () => hostStore.session(SCREENS_SESSION_ID)?.location.directory,
    writable: () => true,
    attention: {
      status: (needID) => workModel(hostStore, SCREENS_SESSION_ID).status(needID),
      resolve: (needID, title) => workModel(hostStore, SCREENS_SESSION_ID).resolve({ sessionID: SCREENS_SESSION_ID, needID, title }),
      answer: (needID, title, text) => workModel(hostStore, SCREENS_SESSION_ID).answer({ sessionID: SCREENS_SESSION_ID, needID, title }, text),
    },
    openFile: () => {},
    openSession: () => {},
  };
  return (
    <View class="flex-1 bg-surface0" testID="page-needs-screens">
      <AgentStreamView env={env} />
    </View>
  );
}

mount(() => (
  <Window id="main" title="Attention screens" defaultSize={{ width: 1280, height: 720 }} titleBar={{ style: "hidden", controlsOffset: { x: 16, y: 14 } }}>
    <AppearanceProvider>
      <Page />
    </AppearanceProvider>
  </Window>
));
