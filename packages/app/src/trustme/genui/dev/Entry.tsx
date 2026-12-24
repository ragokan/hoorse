// Dev entry for Trustme's GenUI: the scenario's render_spec / show_widget / edit_widget calls as assistant tool parts of
// the fixture session, drawn by the lazy GenuiSlot inside a timeline environment (test runs resolve #trustme to off.ts,
// so this entry mounts the slot directly, as the timeline row does in a Trustme build).
// Storage "@hoorse:dev/genui-scenario" names a scenario of scenarios.ts (default "all").
// Storage "@hoorse:dev/genui-ticks" holds the tick RPCs the fixture host received (JSON array of inputs);
// "@hoorse:dev/genui-prompts" the prompts the app sent (JSON array of texts); "@hoorse:dev/genui-draft" the composer
// draft's text (what a widget's sendPrompt fills). "@hoorse:dev/genui-frame-url": where a browser's widget frames load
// from (the dev frame server, trustme/daemon/genui/dev-frame-server.ts).
// The host sends "ticked" ({ partId, key, checked }) to play the daemon's trustme.genui.ticked broadcast, and "emit"
// ({ type, data }) to play an OpenCode event of the session. Scenario "live" shows a timeline tool row (rows/tool-call.tsx)
// of a show_image call still being written; the host's "live" ({ status, input, images }) is the call as it goes on.
import { cleanup, effect, host, mount, platform, Scroll, signal, Storage, View } from "nsh";
import { draftForAttachment } from "../../../features/composer/draft";
import { AppearanceProvider } from "../../../ui/appearance";
import { ToastHost } from "../../../ui/controls/toast";
import { createTimelineViewState, TimelineContext, type TimelineEnvironment } from "../../../features/timeline/view-state";
import { FakeCallError, createFixtureCore, fixtureTransport } from "../../../core/fixtures";
import type { ToolImage } from "../../../core";
import type { MessageInfo } from "../../../core/types";
import { registerGenui } from "../../../features/timeline/logic/genui-registry";
import { ToolCall } from "../../../features/timeline/rows/tool-call";
import type { GenuiSlotStatus } from "../contract";
import { genuiBuild } from "../slot";
import { setWidgetFrameUrl } from "../WidgetCard";
import { SCENARIOS, SESSION_ID } from "./scenarios";

export const SCENARIO_KEY = "@hoorse:dev/genui-scenario";
export const TICKS_KEY = "@hoorse:dev/genui-ticks";
export const PROMPTS_KEY = "@hoorse:dev/genui-prompts";
export const DRAFT_KEY = "@hoorse:dev/genui-draft";
export const FRAME_URL_KEY = "@hoorse:dev/genui-frame-url";


const core = createFixtureCore({ autoReply: false, streamDelayMs: 1, offlineHost: false });
const fake = fixtureTransport(core);
const hostStore = core.host("local")!;
const base = Date.now() - 600_000;

const ticks: unknown[] = [];
const prompts: string[] = [];

function messageId(index: number): string {
  return `msg_${(BigInt(base + index * 1000) * 0x1000n + BigInt(index)).toString(16).padStart(12, "0").slice(-12)}gu${String(index).padStart(12, "0")}`;
}

function seed(scenario: string): { id: string; partId: string; name: string; input: Record<string, unknown>; failed: boolean }[] {
  const session = fake.sessions.get(SESSION_ID)!;
  const messages: MessageInfo[] = [];
  const rows: { id: string; partId: string; name: string; input: Record<string, unknown>; failed: boolean }[] = [];
  const list = SCENARIOS[scenario] ?? SCENARIOS.all!;
  list.forEach((entry, index) => {
    const id = messageId(index);
    const at = base + index * 1000;
    messages.push({
      id,
      type: "assistant",
      agent: "build",
      model: session.model,
      content: entry.parts.map((part) => ({
        type: "tool",
        id: part.id,
        name: part.name,
        state: part.failed
          ? { status: "error", input: part.input, error: { type: "failed", message: "Refused" } }
          : { status: "completed", input: part.input, content: [{ type: "text", text: "ok" }], metadata: {} },
        time: { created: at, ran: at + 100, completed: at + 200 },
      })),
      cost: 0,
      tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: at, firstToken: at + 10, completed: at + 300 },
      finish: "stop",
      ...(entry.metadata ? { metadata: entry.metadata } : {}),
    } as MessageInfo);
    for (const part of entry.parts) rows.push({ id, partId: part.id, name: part.name, input: part.input, failed: part.failed === true });
  });
  fake.timelines.set(SESSION_ID, { ...fake.timelines.get(SESSION_ID)!, messages, pending: [] });
  return rows;
}

const scenario = signal<string | null>(null);
// No daemon serves /genui/frame here: in a browser the widget frames load from the dev frame server the tests name.
void Promise.all([Storage.getItem(SCENARIO_KEY), Storage.getItem(FRAME_URL_KEY)]).then(([value, frame]) => {
  if (frame) setWidgetFrameUrl(frame);
  scenario.set(value || "all");
});

fake.addRpcHandler(async (method, input) => {
  if (method !== "trustme.genui.tick") return undefined;
  ticks.push(input);
  void Storage.setItem(TICKS_KEY, JSON.stringify(ticks));
  if (scenario() === "refuse") throw new FakeCallError(403, { error: "refused" });
  return { output: { ok: true } };
});
const sendPrompt = hostStore.sendPrompt.bind(hostStore);
hostStore.sendPrompt = async (sessionId, input) => {
  prompts.push(input.text);
  void Storage.setItem(PROMPTS_KEY, JSON.stringify(prompts));
  return sendPrompt(sessionId, input);
};

effect(() => {
  void Storage.setItem(DRAFT_KEY, draftForAttachment(hostStore.id, SESSION_ID).text());
});

host.on("ticked", (data) => {
  fake.emit("trustme.genui.ticked", { sessionId: SESSION_ID, ...(data as object) });
});

host.on<{ type: string; data: Record<string, unknown> }>("emit", (event) => {
  fake.emit(event.type, { sessionID: SESSION_ID, ...event.data });
});

interface LiveCall {
  status: "running" | "completed";
  input: unknown;
  images?: readonly ToolImage[];
}
const live = signal<LiveCall>({ status: "running", input: "" });
host.on<LiveCall>("live", (call) => live.set(call));
registerGenui(genuiBuild);

function Page(props: { name: string }) {
  void Storage.setItem("harness.platform", platform.os);
  const rows = seed(props.name);
  const timeline = hostStore.openSession(SESSION_ID);
  cleanup(() => timeline.release());
  const env: TimelineEnvironment = {
    host: hostStore,
    timeline,
    view: createTimelineViewState(),
    cwd: () => hostStore.session(SESSION_ID)?.location.directory,
    writable: () => true,
  };
  const Slot = genuiBuild.Slot;
  return (
    <TimelineContext.Provider value={env}>
      <Scroll class="flex-1" testID="genui-page">
        <View class="w-full self-center gap-3 px-3 py-3" style={{ maxWidth: 720 }}>
          <If when={props.name === "live"}>
            <ToolCall
              itemId="msg_live:tool:p_live"
              toolName="show_image"
              status={live().status}
              detail={{ type: "unknown", input: live().input, output: null }}
              images={live().images}
            />
          </If>
          {rows.map((row) => (
            <Slot
              toolName={row.name}
              args={row.input}
              status={(row.failed ? "failed" : "completed") as GenuiSlotStatus}
              itemId={`${row.id}:tool:${row.partId}`}
              messageId={row.id}
            />
          ))}
        </View>
      </Scroll>
    </TimelineContext.Provider>
  );
}

mount(() => (
  <AppearanceProvider>
    <View class="flex-1 bg-background">
      <If when={scenario()}>{(name) => <Page name={name()} />}</If>
      <ToastHost />
    </View>
  </AppearanceProvider>
));
