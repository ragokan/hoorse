// The pill row over the transcript (composer/tracks), headless over the fixture Core:
//   nsh test src/features/composer/dev/tracks.test.tsx
// Tasks, subagents (open, archive one, archive finished), the parent pill, MCP (toggle, reconnect,
// settings), background work (details, output, stop, dismiss), the diff stat pill, and the bar's
// geometry.
import { type App, expect, open, test } from "nsh/test";
import { BUTTON_HEIGHT, RADIUS, verticalHitSlop } from "../../../ui";
import { callLog } from "./call-log";

const ENTRY = "./Entry.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
const ROUTE_KEY = "@hoorse:dev/composer-route";
const SHELLS_KEY = "@hoorse:dev/composer-shells";
const BLOCKING_SHELL_KEY = "@hoorse:dev/composer-blocking-shell";
const FAIL_BACKGROUND_KEY = "@hoorse:dev/composer-background-fail";
const SUBAGENT_MODELS_KEY = "@hoorse:dev/composer-subagent-models";
const FAIL_STOP_KEY = "@hoorse:dev/composer-job-stop-fail";
const REFUSE_ONCE_KEY = "@hoorse:dev/composer-refuse-once";

const { find } = callLog();
const has = (app: App, selector: string) => app.count(selector) > 0;
const labels = (app: App) => app.texts().map((text) => text.replaceAll("\u00a0", " "));
const rpc = (app: App, method: string) => find(app, "POST", `/api/rpc/opencode-improved/${method}`);

function session(id: string, shells: string[] = []) {
  return open(ENTRY, {
    ...WINDOW,
    storage: {
      [ROUTE_KEY]: `session:${id}`,
      ...(shells.length ? { [SHELLS_KEY]: JSON.stringify(shells.map((sessionID) => ({ sessionID, title: "bun run dev" }))) } : {}),
    },
  });
}

test("the bar floats 8 above the composer, the pills 29.4 tall on the Mac and 6 apart in the content column", async () => {
  const app = await session("ses_fx_timeline", ["ses_fx_timeline"]);
  await app.waitFor("id:background-work-pill");
  const bar = app.layout("id:composer-track-bar")!;
  const composer = app.layout("id:session-composer")!;
  // bottom-full: the bar's bottom edge is the composer's top; 29.4 pill + 8 clearance (the mockup's `.chips`).
  expect(bar.y + bar.height).toBe(composer.y);
  expect(Math.abs(bar.height - 37.4) < 0.6).toBe(true);
  const tasks = app.layout("id:agent-task-list-header")!;
  const mcp = app.layout("id:composer-mcp-pill")!;
  const work = app.layout("id:background-work-pill")!;
  expect(Math.abs(tasks.height - 29.4) < 0.6).toBe(true);
  // The fade behind the pills: solid at the bar's bottom edge, running 24 pt past the pills' top.
  const fade = app.layout("id:composer-track-fade")!;
  expect(fade.y + fade.height).toBe(bar.y + bar.height);
  expect(Math.abs(fade.height - (bar.height + 24)) < 0.6).toBe(true);
  // The Mac pill label is the sm step (13), one up from meta — an earlier size, kept when the pill grew.
  expect(app.spanStyle("text:2/3 tasks")?.fontSize).toBe(13);
  expect(mcp.x - (tasks.x + tasks.width)).toBe(6);
  expect(work.x - (mcp.x + mcp.width)).toBe(6);
  // The pills start where the composer's content column starts.
  expect(tasks.x).toBe(app.layout("id:dev-dock")!.x);
  app.dispose();
});

test("the dock slot keeps the pills' 8 pt clearance from the composer on pointer, compact phone and wide touch", async () => {
  const layouts = [
    { name: "desktop", ...WINDOW },
    { name: "compact phone", platform: "android" as const, width: 412, height: 915, safeArea: { top: 24, bottom: 24 } },
    { name: "wide touch", platform: "ios" as const, width: 834, height: 1194, safeArea: { top: 24, bottom: 20 } },
  ];
  for (const { name, ...size } of layouts) {
    const app = await open(ENTRY, {
      ...size,
      storage: {
        [ROUTE_KEY]: "session:ses_fx_timeline",
        [SHELLS_KEY]: JSON.stringify([{ sessionID: "ses_fx_timeline", title: "bun run dev" }]),
      },
    });
    await app.waitFor("id:composer-mcp-pill");
    await app.waitFor("id:dev-dock");
    await app.wait(150);
    const surface = app.layout("id:message-input-surface")!;
    const pill = app.layout("id:composer-mcp-pill")!;
    const dock = app.layout("id:dev-dock")!;
    // The pills keep their clearance above the dock, and the dock keeps the same clearance above the input.
    const pillGap = dock.y - (pill.y + pill.height);
    const dockGap = surface.y - (dock.y + dock.height);
    expect({ name, gap: dockGap }).toEqual({ name, gap: pillGap });
    expect({ name, pillGap }).toEqual({ name, pillGap: 8 });
    app.dispose();
  }
});

test("the mcp pill and the new-session host chip share the 8 pt radius", async () => {
  const sessionApp = await session("ses_fx_timeline");
  await sessionApp.waitFor("id:composer-mcp-pill");
  const mcpPill = sessionApp.viewStyle("id:composer-mcp-pill")?.cornerRadii;
  sessionApp.dispose();

  const launcher = await open(ENTRY, { ...WINDOW, storage: { [ROUTE_KEY]: "new" } });
  await launcher.waitFor("id:host-picker-trigger");
  const hostChip = launcher.viewStyle("id:host-picker-trigger")?.cornerRadii;
  expect(mcpPill).toEqual(Array(4).fill(RADIUS.control));
  expect(hostChip).toEqual(mcpPill);
  launcher.dispose();
});

test("every track pill is 29.4 tall on the Mac and on touch, and the fade and the rail follow the composer's edges", async () => {
  const app = await open(ENTRY, {
    ...WINDOW,
    storage: {
      [ROUTE_KEY]: "session:ses_fx_timeline",
      [SHELLS_KEY]: JSON.stringify([{ sessionID: "ses_fx_timeline", title: "bun run dev" }]),
    },
  });
  await app.waitFor("id:composer-mcp-pill");
  await app.waitFor("id:background-work-pill");
  // Mac pills are 29.4 tall themselves, past the 28 pointer floor.
  expect(Math.abs(app.layout("id:composer-mcp-pill")!.height - 29.4) < 0.6).toBe(true);
  expect(Math.abs(app.layout("id:agent-task-list-header")!.height - 29.4) < 0.6).toBe(true);
  app.dispose();

  const phone = await open(ENTRY, {
    platform: "android",
    width: 411,
    height: 915,
    safeArea: { top: 24, bottom: 24 },
    storage: {
      [ROUTE_KEY]: "session:ses_fx_timeline",
      [SHELLS_KEY]: JSON.stringify([{ sessionID: "ses_fx_timeline", title: "bun run dev" }]),
    },
  });
  await phone.waitFor("id:composer-mcp-pill");
  await phone.waitFor("id:background-work-pill");
  // Touch pills are 29.4 tall (work-shell.phone.test checks their slop lifts them to 44).
  expect(Math.abs(phone.layout("id:composer-mcp-pill")!.height - 29.4) < 0.6).toBe(true);
  // The fade backs the pills on touch too, ending at the bar's bottom edge.
  const phoneBar = phone.layout("id:composer-track-bar")!;
  const phoneFade = phone.layout("id:composer-track-fade")!;
  expect(phoneFade.y + phoneFade.height).toBe(phoneBar.y + phoneBar.height);
  expect(Math.abs(phoneFade.height - (phoneBar.height + 24)) < 0.6).toBe(true);
  // The rail runs between the composer box's edges: a phone's side padding is 8 on both sides. With no trailing offer,
  // the first pill starts on the left edge and the row's scroll ends on the right one.
  await phone.waitFor("id:agent-task-list-header");
  const phoneComposer = phone.layout("id:message-input-surface")!;
  expect(phone.layout("id:agent-task-list-header")!.x).toBe(phoneComposer.x);
  const phoneScroll = phone.layout("id:composer-track-scroll")!;
  expect(phoneScroll.x + phoneScroll.width).toBe(phoneComposer.x + phoneComposer.width);
  phone.dispose();
});

test("tasks: the count, the panel's rows, Escape closes it", async () => {
  const app = await session("ses_fx_timeline");
  await app.waitFor("text:2/3 tasks");
  await app.press("id:agent-task-list-header");
  await app.waitFor("text:Cap dispatcher attempts");
  expect(app.count("id:task-list-row")).toBe(3);
  expect(has(app, "text:Add full jitter to backoff()")).toBe(true);
  expect(has(app, "text:Write tests for the jitter range")).toBe(true);
  await app.keyboard.press("escape");
  await app.waitUntil(() => !has(app, "text:Cap dispatcher attempts"));
  app.dispose();
});

test("subagents: segments, rows with facts, opening a child, archiving one", async () => {
  const app = await session("ses_fx_parent");
  await app.waitFor("id:subagents-track-header");
  // One child working, one finished (finished children earn no segment).
  expect(has(app, "text:1 working")).toBe(true);
  await app.press("id:subagents-track-header");
  await app.waitFor("id:subagents-track-row-ses_fx_child_done");
  // Oldest first; facts under the title.
  const done = app.layout("id:subagents-track-row-ses_fx_child_done")!;
  const running = app.layout("id:subagents-track-row-ses_fx_child_running")!;
  expect(done.y < running.y).toBe(true);
  expect(labels(app)).toContain("explore · anthropic/");
  expect(labels(app)).toContain("claude-sonnet-5-5");
  expect(has(app, "text:permanent")).toBe(false);
  expect(has(app, "id:subagents-track-archive-finished")).toBe(true);
  // The row's archive action, revealed on hover, archives that child after inspecting it.
  await app.hover("id:subagents-track-row-ses_fx_child_done");
  await app.press("id:subagents-track-archive-ses_fx_child_done");
  await app.waitUntil(() => rpc(app, "sessions.archive").length > 0);
  expect(rpc(app, "sessions.inspect_archive").at(-1)?.body).toMatchObject({ input: { sessionID: "ses_fx_child_done" } });
  expect(rpc(app, "sessions.archive").at(-1)?.body).toMatchObject({ input: { sessionID: "ses_fx_child_done" } });
  await app.waitUntil(() => !has(app, "id:subagents-track-row-ses_fx_child_done"));
  // Pressing a row opens that child: its composer shows the parent pill.
  await app.press("id:subagents-track-row-ses_fx_child_running");
  await app.waitFor("id:composer-parent-agent-pill");
  app.dispose();
});

test("subagents: a row's archive action is a toolbar button, its tooltip after 300 ms", async () => {
  // SubagentActionButton is a ToolbarButton (Tooltip delayDuration 300) around a glyph in a fixed
  // foregroundMuted; headless reports no glyph tint, so a web screenshot checks that it doesn't brighten.
  const app = await open(ENTRY, { ...WINDOW, clock: {}, storage: { [ROUTE_KEY]: "session:ses_fx_parent" } });
  await app.waitFor("id:subagents-track-header");
  await app.press("id:subagents-track-header");
  await app.waitFor("id:subagents-track-row-ses_fx_child_done");
  await app.hover("id:subagents-track-row-ses_fx_child_done");
  await app.hover("id:subagents-track-archive-ses_fx_child_done");
  // The archive action keeps its 20 pt pointer frame; the 4 pt press slop is invisible.
  const archive = app.layout("id:subagents-track-archive-ses_fx_child_done")!;
  expect([archive.width, archive.height]).toEqual([20, 20]);
  await app.clock!.runFor(250);
  expect(has(app, "text:Archive subagent")).toBe(false);
  await app.clock!.runFor(100);
  expect(has(app, "text:Archive subagent")).toBe(true);
  app.dispose();
});

test("subagents: Archive finished subagents archives the finished ones and keeps the panel open", async () => {
  const app = await session("ses_fx_parent");
  await app.press("id:subagents-track-header");
  await app.waitFor("id:subagents-track-archive-finished");
  await app.press("id:subagents-track-archive-finished");
  await app.waitUntil(() => rpc(app, "sessions.archive").length > 0);
  expect(rpc(app, "sessions.archive").map((call) => (call.body?.input as { sessionID?: string })?.sessionID)).toEqual(["ses_fx_child_done"]);
  await app.waitUntil(() => !has(app, "id:subagents-track-row-ses_fx_child_done"));
  // The panel stayed open (closeOnSelect false); the running child is still listed.
  expect(has(app, "id:subagents-track-row-ses_fx_child_running")).toBe(true);
  // Nothing finished is left, so the bulk row goes.
  await app.waitUntil(() => !has(app, "id:subagents-track-archive-finished"));
  app.dispose();
});

test("subagents: a refused archive says why and keeps the child; Archive finished offers Retry for what failed", async () => {
  using app = await open(ENTRY, { ...WINDOW, storage: { [ROUTE_KEY]: "session:ses_fx_parent", [REFUSE_ONCE_KEY]: "sessions.archive" } });
  await app.waitFor("id:subagents-track-header");
  await app.press("id:subagents-track-header");
  await app.waitFor("id:subagents-track-archive-finished");
  await app.press("id:subagents-track-archive-finished");
  await app.waitFor("id:subagents-track-archive-failed");
  expect(labels(app)).toContain("Retry (1/1)");
  expect(labels(app).some((text) => text.includes("The host refused this request."))).toBe(true);
  expect(has(app, "id:subagents-track-row-ses_fx_child_done")).toBe(true);
  await app.press("id:subagents-track-archive-finished");
  await app.waitUntil(() => !has(app, "id:subagents-track-row-ses_fx_child_done"));
  expect(rpc(app, "sessions.archive").length).toBe(2);
  expect(has(app, "id:subagents-track-archive-failed")).toBe(false);
});

test("subagents: a child being archived says so and takes no second archive, from its row or Archive finished", async () => {
  using app = await open(ENTRY, { ...WINDOW, storage: { [ROUTE_KEY]: "session:ses_fx_parent" } });
  await app.waitFor("id:subagents-track-header");
  await app.press("id:subagents-track-header");
  await app.waitFor("id:subagents-track-row-ses_fx_child_done");
  await app.host.send("dev.composer.hold", { method: "sessions.inspect_archive" });
  const button = "id:subagents-track-archive-ses_fx_child_done";
  await app.hover("id:subagents-track-row-ses_fx_child_done");
  await app.press(button);
  // A spinner holds the button, also with the pointer gone, and another press does nothing.
  await app.hover("id:subagents-track-archive-finished");
  expect(app.accessibility(button)).toMatchObject({ disabled: true });
  expect(app.count("label:Archiving")).toBe(1);
  await app.press(button).catch(() => {});
  await app.press("id:subagents-track-archive-finished");
  await app.host.send("dev.composer.release");
  await app.waitUntil(() => !has(app, "id:subagents-track-row-ses_fx_child_done"));
  expect(rpc(app, "sessions.inspect_archive").length).toBe(1);
  expect(rpc(app, "sessions.archive").length).toBe(1);
});

test("subagents: a child's own archive action says why when the host refuses, and works on the next press", async () => {
  using app = await open(ENTRY, { ...WINDOW, storage: { [ROUTE_KEY]: "session:ses_fx_parent", [REFUSE_ONCE_KEY]: "sessions.archive" } });
  await app.waitFor("id:subagents-track-header");
  await app.press("id:subagents-track-header");
  await app.waitFor("id:subagents-track-row-ses_fx_child_done");
  await app.hover("id:subagents-track-row-ses_fx_child_done");
  await app.press("id:subagents-track-archive-ses_fx_child_done");
  await app.waitUntil(() => labels(app).some((text) => text.includes("The host refused this request.")));
  expect(has(app, "id:subagents-track-row-ses_fx_child_done")).toBe(true);
  await app.hover("id:subagents-track-row-ses_fx_child_done");
  await app.press("id:subagents-track-archive-ses_fx_child_done");
  await app.waitUntil(() => !has(app, "id:subagents-track-row-ses_fx_child_done"));
});

test("subagents: Archive finished when the host cannot inspect says why and offers Retry", async () => {
  using app = await open(ENTRY, { ...WINDOW, storage: { [ROUTE_KEY]: "session:ses_fx_parent", [REFUSE_ONCE_KEY]: "sessions.inspect_archive" } });
  await app.waitFor("id:subagents-track-header");
  await app.press("id:subagents-track-header");
  await app.waitFor("id:subagents-track-archive-finished");
  await app.press("id:subagents-track-archive-finished");
  await app.waitFor("id:subagents-track-archive-failed");
  expect(labels(app)).toContain("Retry (1/1)");
  expect(labels(app).some((text) => text.includes("The host refused this request."))).toBe(true);
  expect(rpc(app, "sessions.archive").length).toBe(0);
  await app.press("id:subagents-track-archive-finished");
  await app.waitUntil(() => !has(app, "id:subagents-track-row-ses_fx_child_done"));
});

test("subagents: a running Code Mode job keeps an idle child working and out of Archive finished", async () => {
  using app = await open(ENTRY, {
    ...WINDOW,
    storage: { [ROUTE_KEY]: "session:ses_fx_parent", "@hoorse:dev/composer-subagent-job": "ses_fx_child_done" },
  });
  await app.waitFor("text:2 working");
  await app.press("id:subagents-track-header");
  await app.waitFor("id:subagents-track-row-ses_fx_child_done");
  expect(has(app, "id:subagents-track-archive-finished")).toBe(false);
});

test("subagents: a working grandchild keeps its idle parent working and out of Archive finished", async () => {
  using app = await open(ENTRY, {
    ...WINDOW,
    storage: { [ROUTE_KEY]: "session:ses_fx_parent", "@hoorse:dev/composer-grandchild": "ses_fx_child_done" },
  });
  await app.waitFor("text:2 working");
  await app.press("id:subagents-track-header");
  await app.waitFor("id:subagents-track-row-ses_fx_child_done");
  expect(app.count("id:subagents-track-row-ses_fx_child_done >> label:Agent running")).toBe(1);
  expect(has(app, "id:subagents-track-archive-finished")).toBe(false);
});

test("subagents: a grandchild asking for a permission makes its parent need you", async () => {
  using app = await open(ENTRY, {
    ...WINDOW,
    storage: { [ROUTE_KEY]: "session:ses_fx_parent", "@hoorse:dev/composer-grandchild": "ses_fx_child_done:permission" },
  });
  await app.waitFor("text:1 needs you");
  await app.press("id:subagents-track-header");
  await app.waitFor("id:subagents-track-row-ses_fx_child_done");
  expect(has(app, "id:subagents-track-archive-finished")).toBe(false);
});

const PROVIDER_ROWS = [
  { title: "Gateway audit", agent: "general", mark: "gateway", model: { providerID: "bifrost", id: "deepseek-v4.1-flash", variant: "max" } },
  { title: "OpenDesign review", agent: "explore", mark: "opendesign", model: { providerID: "opendesign", id: "deepseek-v4.1-flash-1214", variant: "max" } },
  { title: "OpenCode Go build", agent: "general", mark: "opencode", model: { providerID: "opencode-go", id: "deepseek-v4.1-flash", variant: "high" } },
  { title: "OpenCode free check", agent: "explore", mark: "opencode", model: { providerID: "opencode", id: "deepseek-v4.1-flash-free", variant: "high" } },
  { title: "Claude review", agent: "general", mark: "claude", model: { providerID: "claude-agent", id: "claude-opus-5-5", variant: "xhigh" } },
  { title: "OpenAI check", agent: "explore", mark: "openai", model: { providerID: "openai", id: "gpt-5.5", variant: "high" } },
];

test("subagents: rows name the provider with the model and show that provider's mark", async () => {
  const app = await open(ENTRY, {
    ...WINDOW,
    storage: { [ROUTE_KEY]: "session:ses_fx_parent", [SUBAGENT_MODELS_KEY]: JSON.stringify(PROVIDER_ROWS) },
  });
  await app.waitFor("id:subagents-track-header");
  await app.press("id:subagents-track-header");
  await app.waitFor("id:subagents-track-row-ses_fx_subagent_6");
  const texts = labels(app);
  PROVIDER_ROWS.forEach((row, index) => {
    const id = `ses_fx_subagent_${index + 1}`;
    expect(texts).toContain(`${row.agent} · ${row.model.providerID}/`);
    expect(texts).toContain(row.model.id);
    expect(app.shows(`id:subagents-track-row-${id} >> id:subagents-track-row-facts-${id}-suffix`)).toBe(true);
    expect(texts).toContain(` · ${row.model.variant}`);
    expect(app.shows(`id:subagents-track-row-${id} >> id:subagents-track-row-icon-${row.mark}`)).toBe(true);
  });
  app.dispose();
});

test("subagents: a provider fallback moves the row's label and mark to the session's actual provider", async () => {
  const app = await open(ENTRY, {
    ...WINDOW,
    storage: {
      [ROUTE_KEY]: "session:ses_fx_parent",
      [SUBAGENT_MODELS_KEY]: JSON.stringify([
        { title: "Fallback helper", agent: "general", model: { providerID: "bifrost", id: "deepseek-v4.1-flash-1214", variant: "max" } },
      ]),
    },
  });
  await app.waitFor("id:subagents-track-header");
  await app.press("id:subagents-track-header");
  await app.waitFor("id:subagents-track-row-ses_fx_subagent_1");
  expect(labels(app)).toContain("general · bifrost/");
  expect(labels(app)).toContain("deepseek-v4.1-flash-1214");
  expect(app.shows("id:subagents-track-row-ses_fx_subagent_1 >> id:subagents-track-row-icon-gateway")).toBe(true);
  // OpenCode's provider fallback moves the running session: the row follows the actual model it reports.
  await app.host.send("dev.composer-subagent-model", {
    sessionID: "ses_fx_subagent_1",
    model: { providerID: "opencode", id: "deepseek-v4.1-flash-free", variant: "max" },
  });
  await app.waitUntil(() => labels(app).includes("general · opencode/"));
  expect(labels(app)).toContain("deepseek-v4.1-flash-free");
  expect(app.shows("id:subagents-track-row-ses_fx_subagent_1 >> id:subagents-track-row-icon-opencode")).toBe(true);
  expect(app.shows("id:subagents-track-row-ses_fx_subagent_1 >> id:subagents-track-row-icon-gateway")).toBe(false);
  app.dispose();
});

test("subagents: a narrow phone row truncates only the model ID and keeps the provider prefix whole", async () => {
  const storage = {
    [ROUTE_KEY]: "session:ses_fx_parent",
    [SUBAGENT_MODELS_KEY]: JSON.stringify([
      { title: "Long model", agent: "general", model: { providerID: "bifrost", id: "deepseek-v4.1-flash-1214-cheapest-extended-preview", variant: "max" } },
    ]),
  };
  const openPhone = async (width: number) => {
    const app = await open(ENTRY, { platform: "android" as const, width, height: 800, safeArea: { top: 24, bottom: 24 }, storage });
    await app.waitFor("id:launch-cover", { state: "gone" });
    await app.waitFor("id:subagents-track-header");
    await app.press("id:subagents-track-header");
    await app.waitFor("id:subagents-track-row-ses_fx_subagent_1");
    return app;
  };
  const roomy = await openPhone(412);
  const prefixWide = roomy.layout("id:subagents-track-row-facts-ses_fx_subagent_1-prefix")!;
  const modelWide = roomy.layout("id:subagents-track-row-facts-ses_fx_subagent_1-model")!;
  expect(labels(roomy)).toContain("general · bifrost/");
  expect(labels(roomy)).toContain("deepseek-v4.1-flash-1214-cheapest-extended-preview");
  roomy.dispose();

  const narrow = await openPhone(300);
  const row = narrow.layout("id:subagents-track-row-ses_fx_subagent_1")!;
  const prefix = narrow.layout("id:subagents-track-row-facts-ses_fx_subagent_1-prefix")!;
  const model = narrow.layout("id:subagents-track-row-facts-ses_fx_subagent_1-model")!;
  // The provider prefix keeps its whole width on the narrow row; only the model ID is cut, at its end.
  expect(Math.abs(prefix.width - prefixWide.width)).toBeLessThan(0.5);
  expect(model.width).toBeLessThan(modelWide.width - 1);
  expect(prefix.x + prefix.width).toBeLessThanOrEqual(model.x + 0.5);
  expect(model.x + model.width).toBeLessThanOrEqual(row.x + row.width + 0.5);
  expect(labels(narrow)).toContain(" · max");
  narrow.dispose();
});

test("parent pill: Back to the parent", async () => {
  const app = await session("ses_fx_child_running");
  await app.waitFor("id:composer-parent-agent-pill");
  expect(has(app, "label:Back to Audit dependencies for license issues")).toBe(true);
  await app.press("id:composer-parent-agent-pill");
  await app.waitFor("id:subagents-track-header");
  app.dispose();
});

test("mcp: the count, a row per server, toggling and reconnecting through the folder policy", async () => {
  const app = await session("ses_fx_parent");
  await app.waitFor("text:mcp · 2/3");
  expect(has(app, "label:MCP servers, 2 of 3 on")).toBe(true);
  await app.press("id:composer-mcp-pill");
  await app.waitFor("id:mcp-toggle-github");
  expect(has(app, "text:Connected")).toBe(true);
  expect(has(app, "text:Project MCP settings")).toBe(true);
  // Turning GitHub off writes the project's setting with the policy's revision; the menu stays open.
  await app.press("id:mcp-toggle-github");
  await app.waitUntil(() => rpc(app, "mcp.folder.set").length > 0);
  expect(rpc(app, "mcp.folder.set")[0]?.body).toMatchObject({ input: { server: "github", enabled: false } });
  await app.waitFor("text:mcp · 1/3");
  expect(has(app, "id:mcp-toggle-github")).toBe(true);
  // Reconnect on the failed server.
  await app.press("id:mcp-reconnect-docs");
  await app.waitUntil(() => rpc(app, "mcp.folder.reconnect").length > 0);
  expect(rpc(app, "mcp.folder.reconnect")[0]?.body).toMatchObject({ input: { server: "docs" } });
  app.dispose();
});

test("mcp: Project MCP settings opens the host's MCP page on this project", async () => {
  const app = await session("ses_fx_parent");
  await app.press("id:composer-mcp-pill");
  await app.waitFor("id:composer-mcp-manage");
  // McpAgentMenu is `scrollable`: it stops 8 pt from the window's edges.
  expect(app.layout("id:composer-mcp-menu")!.height).toBeLessThanOrEqual(800 - 16);
  await app.press("id:composer-mcp-manage");
  await app.waitFor("text:MCP servers");
  await app.waitUntil(() => !has(app, "id:session-composer"));
  const shown = JSON.parse(app.storage()["@hoorse:dev/composer-shown-route"] ?? "{}");
  expect(shown).toMatchObject({ kind: "settings", page: "mcp", hostId: "local" });
  expect(typeof shown.directory === "string" && shown.directory.startsWith("/")).toBe(true);
  app.dispose();
});

test("background work: a running subagent is not a background task", async () => {
  const app = await open(ENTRY, {
    ...WINDOW,
    storage: {
      [ROUTE_KEY]: "session:ses_fx_idle",
      [SHELLS_KEY]: JSON.stringify([{ sessionID: "ses_fx_idle", title: "bun run dev" }]),
      "@hoorse:dev/composer-subagent-task": "ses_fx_idle",
    },
  });
  // The shell counts; the subagent job beside it does not (it would read "2 background tasks").
  await app.waitFor("text:1 background task");
  await app.press("id:background-work-pill");
  await app.waitFor("text:bun run dev");
  expect(has(app, "text:Audit the retry path")).toBe(false);
  expect(has(app, "text:2 background tasks")).toBe(false);
  app.dispose();
});

test("background work: details, output, stop, dismiss", async () => {
  const app = await session("ses_fx_idle", ["ses_fx_idle"]);
  await app.waitFor("text:1 background task");
  await app.press("id:background-work-pill");
  await app.waitFor("text:bun run dev");
  // shell.get filled the start time.
  await app.waitUntil(() => app.texts().some((text) => /^Shell · 1m \d+s$/.test(text)));
  // The disclosure reads the output tail and shows the log path.
  const shell = find(app, "GET", /^\/api\/shell\/[^/]+$/).at(-1)!;
  expect(shell.query?.["location[directory]"]).toBeTruthy();
  await app.press("label:bun run dev: Running");
  await app.waitUntil(() => app.texts().some((text) => text.includes("[dev] request 1 served")));
  expect(app.texts().some((text) => text.startsWith("Host log: /tmp/opencode/shell/"))).toBe(true);
  expect(has(app, "text:Copy log path")).toBe(true);
  const output = find(app, "GET", /\/output$/);
  expect(output[0]?.query?.cursor).toBe(String(Number.MAX_SAFE_INTEGER));
  await app.waitUntil(() => find(app, "GET", /\/output$/).some((call) => {
    const cursor = Number(call.query?.cursor);
    return cursor > 0 && cursor < Number.MAX_SAFE_INTEGER;
  }));
  // Stop cancels the job; the row stays, no longer running, with Dismiss.
  await app.press("label:Stop bun run dev");
  await app.waitUntil(() => find(app, "POST", /^\/api\/experimental\/job\/[^/]+\/cancel$/).length > 0);
  await app.waitFor("text:Dismiss");
  expect(app.texts().some((text) => text.startsWith("Shell · No longer running") || text.startsWith("Shell · Canceled"))).toBe(true);
  await app.press("text:Dismiss");
  await app.waitUntil(() => !has(app, "id:background-work-pill"));
  app.dispose();
});

test("background work: the pill counts what still runs, not the finished rows its panel keeps", async () => {
  const app = await session("ses_fx_idle", ["ses_fx_idle", "ses_fx_idle"]);
  await app.waitFor("text:2 background tasks");
  await app.press("id:background-work-pill");
  await app.waitUntil(() => app.count("label:Stop bun run dev") === 2);
  await app.press("label:Stop bun run dev >> nth=0");
  await app.waitFor("text:Dismiss");
  await app.waitFor("text:1 background task");
  expect(app.accessibility("id:background-work-pill")?.label).toBe("1 background task");
  // Nothing runs: no number, and the panel still holds both rows.
  await app.press("label:Stop bun run dev");
  await app.waitUntil(() => app.count("text:Dismiss") === 2);
  await app.waitUntil(() => app.accessibility("id:background-work-pill")?.label === "Background work");
  expect(app.texts().some((text) => /background tasks?$/.test(text))).toBe(false);
  app.dispose();
});

test("background work: a stop the host refuses says why, keeps the work running and can be tried again", async () => {
  const app = await open(ENTRY, {
    ...WINDOW,
    storage: { [ROUTE_KEY]: "session:ses_fx_idle", [SHELLS_KEY]: JSON.stringify([{ sessionID: "ses_fx_idle", title: "bun run dev" }]), [FAIL_STOP_KEY]: "true" },
  });
  await app.waitFor("id:background-work-pill");
  await app.press("id:background-work-pill");
  await app.waitFor("text:bun run dev");
  const cancels = () => find(app, "POST", /^\/api\/experimental\/job\/[^/]+\/cancel$/).length;
  await app.press("label:Stop bun run dev");
  await app.waitFor("text:Could not stop: The job refused to stop.");
  expect(cancels()).toBe(1);
  expect(has(app, "label:Stop bun run dev")).toBe(true);
  expect(has(app, "text:Stopping…")).toBe(false);
  await app.press("label:Stop bun run dev");
  await app.waitUntil(() => cancels() === 2);
  app.dispose();
});

test("diff stat: Git branch totals are read-only and refresh on events and a probe of the working tree", async () => {
  const app = await open(ENTRY, { ...WINDOW, clock: {}, storage: { "@hoorse:dev/composer-diff": "events" } });
  await app.waitFor("id:composer-diff-stat-pill");
  expect(Math.abs((app.layout("id:composer-diff-stat-pill")?.height ?? 0) - 29.4) < 0.6).toBe(true);
  expect(app.viewStyle("id:composer-diff-stat-pill")?.backgroundColor).toBe("#202020ff");
  // The mockup's `.chip .dn`: the code face at the sm step (13 on the Mac), regular.
  expect(app.spanStyle("text:+7")).toMatchObject({ color: "#7bd88fff", fontSize: 13, fontWeight: 400 });
  expect(app.spanStyle("text:-1")).toMatchObject({ color: "#fc618dff", fontSize: 13, fontWeight: 400 });
  expect(app.accessibility("id:composer-diff-stat-pill")?.role).toBe("button");
  expect(find(app, "GET", "/api/vcs/diff")[0]?.query).toMatchObject({ mode: "branch", context: "0", untracked: "files" });
  // Idle, the pill looks at the working tree every ten seconds (a look runs git on the host) through the
  // status, not by downloading the branch's patches again.
  const diffs = () => find(app, "GET", "/api/vcs/diff").length;
  const probes = () => find(app, "GET", "/api/vcs/status").length;
  const opened = diffs();
  const probed = probes();
  await app.clock!.runFor(30_000);
  expect(diffs()).toBe(opened);
  expect(probes()).toBeGreaterThanOrEqual(probed + 2);
  expect(probes()).toBeLessThanOrEqual(probed + 4);
  // A file event the status doesn't reflect, such as an ignored file's, only probes.
  const beforeTouch = probes();
  await app.press("id:dev-touch-folder");
  await app.waitUntil(() => probes() > beforeTouch);
  await app.wait(50);
  expect(diffs()).toBe(opened);
  await app.press("id:dev-change-diff");
  await app.waitFor("text:+1.1k");
  await app.waitFor("text:-11", { timeout: 500 });
  await app.press("id:dev-change-diff");
  await app.waitFor("text:-21", { timeout: 500 });
  await app.press("id:dev-change-diff");
  await app.waitFor("text:-31", { timeout: 500 });
  await app.press("id:dev-change-diff"); // No event this time: an agent's run that ends here has the pill look again.
  expect(has(app, "text:-31")).toBe(true);
  await app.host.send("dev.composer-turn-ended", { sessionID: "ses_fx_idle" });
  await app.waitFor("text:-41", { timeout: 3000 });
  // An edit made elsewhere shows with the next look.
  await app.press("id:dev-change-diff");
  await app.press("id:dev-change-diff");
  await app.press("id:dev-change-diff");
  await app.press("id:dev-change-diff");
  await app.clock!.runFor(10_000);
  await app.waitFor("text:-81", { timeout: 500 });
  const diffReads = () => find(app, "GET", "/api/vcs/diff").length;
  const before = diffReads();
  await app.setLifecycle("background");
  await app.clock!.runFor(4500);
  expect(diffReads()).toBe(before);
  await app.setLifecycle("active");
  await app.waitUntil(() => diffReads() > before);
  app.dispose();
});

test("the elapsed timer pauses while the app is hidden and catches up on return", async () => {
  const START = 1_800_000_000_000;
  const app = await open(ENTRY, {
    ...WINDOW,
    clock: { time: START },
    storage: {
      [ROUTE_KEY]: "session:ses_fx_timeline",
      [SHELLS_KEY]: JSON.stringify([{ sessionID: "ses_fx_timeline", title: "bun run dev" }]),
    },
  });
  await app.waitFor("id:background-work-pill");
  await app.press("id:background-work-pill");
  await app.waitFor("text:bun run dev");
  const elapsed = () => app.texts().find((text) => text.startsWith("Shell · ")) ?? "";
  await app.clock!.runFor(1000);
  await app.waitUntil(() => elapsed().includes("1m 36s"));
  await app.setLifecycle("background");
  await app.clock!.runFor(5000);
  expect(elapsed()).toContain("1m 36s");
  await app.setLifecycle("active");
  await app.waitUntil(() => elapsed().includes("1m 41s"));
  app.dispose();
});

test("move to background: the pill waits for OpenCode's 3 s threshold on a controlled clock and sits at the right of the row", async () => {
  const START = 1_800_000_000_000;
  const app = await open(ENTRY, {
    ...WINDOW,
    clock: { time: START },
    storage: {
      [ROUTE_KEY]: "session:ses_fx_timeline",
      [SHELLS_KEY]: JSON.stringify([{ sessionID: "ses_fx_timeline", title: "bun run dev" }]),
      [BLOCKING_SHELL_KEY]: JSON.stringify({ sessionID: "ses_fx_timeline", startedAt: START }),
    },
  });
  app.clock!.pause();
  await app.waitUntil(() => app.texts().some((text) => text.includes("Finish the loop conversion")));
  await app.waitUntil(() => has(app, "id:background-work-pill"));
  expect(has(app, "id:move-to-background")).toBe(false);
  await app.clock!.fastForward(2_500);
  expect(has(app, "id:move-to-background")).toBe(false);
  await app.clock!.fastForward(600);
  await app.waitUntil(() => has(app, "id:move-to-background"));
  expect(app.accessibility("id:move-to-background")?.label).toBe("Move to background");
  // The chips stay on the left; the offer is pinned to the content column's right edge.
  const pill = app.layout("id:move-to-background")!;
  const work = app.layout("id:background-work-pill")!;
  const dock = app.layout("id:dev-dock")!;
  expect(pill.x).toBeGreaterThan(work.x + work.width);
  expect(Math.abs(pill.x + pill.width - (dock.x + dock.width))).toBeLessThan(1.5);
  expect(Math.abs(pill.height - 29.4) < 0.6).toBe(true);
  app.dispose();
});

test("move to background: on a phone the offer sits at the right, outside the scrolling chip row", async () => {
  const app = await open(ENTRY, {
    platform: "android",
    width: 411,
    height: 915,
    safeArea: { top: 24, bottom: 24 },
    storage: {
      [ROUTE_KEY]: "session:ses_fx_timeline",
      [SHELLS_KEY]: JSON.stringify([{ sessionID: "ses_fx_timeline", title: "bun run dev" }]),
      [BLOCKING_SHELL_KEY]: JSON.stringify({ sessionID: "ses_fx_timeline", ageMs: 4_000 }),
    },
  });
  await app.waitFor("id:move-to-background");
  await app.waitFor("id:composer-track-scroll");
  const pill = app.layout("id:move-to-background")!;
  const scroll = app.layout("id:composer-track-scroll")!;
  const composer = app.layout("id:message-input-surface")!;
  // Right-aligned on the composer box's right edge (the phone's side padding is 8), outside the scrolling chips and 6 from them.
  expect(pill.x).toBeGreaterThanOrEqual(scroll.x + scroll.width - 1);
  expect(Math.abs(pill.x - (scroll.x + scroll.width) - 6)).toBeLessThan(1.5);
  expect(Math.abs(pill.x + pill.width - (composer.x + composer.width))).toBeLessThan(1.5);
  expect(has(app, "text:⌘B")).toBe(false);
  expect(app.accessibility("id:move-to-background")?.label).toBe("Move to background");
  app.dispose();
});

test("move to background: a non-shell tool and a shell awaiting permission never offer it", async () => {
  for (const config of [{ name: "edit", shellID: null, ageMs: 0 }, { name: "shell", shellID: null, ageMs: 0 }]) {
    const app = await open(ENTRY, {
      ...WINDOW,
      clock: {},
      storage: { [ROUTE_KEY]: "session:ses_fx_working", [BLOCKING_SHELL_KEY]: JSON.stringify(config) },
    });
    await app.waitUntil(() => app.texts().some((text) => text.includes("Add jittered retries")));
    await app.clock!.runFor(3_500);
    expect(has(app, "id:move-to-background")).toBe(false);
    app.dispose();
  }
});

test("move to background: a command that finishes before 3 s never offers it", async () => {
  const app = await open(ENTRY, {
    ...WINDOW,
    clock: {},
    storage: { [ROUTE_KEY]: "session:ses_fx_working", [BLOCKING_SHELL_KEY]: JSON.stringify({ ageMs: 0, completeAfterMs: 2_000 }) },
  });
  await app.waitUntil(() => app.texts().some((text) => text.includes("Add jittered retries")));
  await app.clock!.runFor(2_000);
  expect(has(app, "id:move-to-background")).toBe(false);
  await app.clock!.runFor(1_500);
  expect(has(app, "id:move-to-background")).toBe(false);
  app.dispose();
});

test("move to background: the pill calls session.background and clears once OpenCode settles the shell", async () => {
  const app = await open(ENTRY, {
    ...WINDOW,
    storage: { [ROUTE_KEY]: "session:ses_fx_working", [BLOCKING_SHELL_KEY]: "true" },
  });
  await app.waitFor("id:move-to-background");
  await app.press("id:move-to-background");
  await app.waitUntil(() => find(app, "POST", "/api/session/ses_fx_working/background").length === 1);
  await app.waitFor("id:move-to-background", { state: "gone" });
  app.dispose();
});

test("move to background: a refusal keeps the offer and shows the composer's error", async () => {
  const app = await open(ENTRY, {
    ...WINDOW,
    storage: { [ROUTE_KEY]: "session:ses_fx_working", [BLOCKING_SHELL_KEY]: "true", [FAIL_BACKGROUND_KEY]: "true" },
  });
  await app.waitFor("id:move-to-background");
  await app.press("id:move-to-background");
  await app.waitFor("id:composer-send-error");
  expect(has(app, "text:Backgrounding was refused.")).toBe(true);
  expect(has(app, "id:move-to-background")).toBe(true);
  app.dispose();
});

test("interrupt: Escape twice stops the running session (once does not), and the Stop button goes", async () => {
  const app = await open(ENTRY, { ...WINDOW, storage: { [ROUTE_KEY]: "session:ses_fx_working" } });
  const interrupts = () => find(app, "POST", "/api/session/ses_fx_working/interrupt").length;
  await app.waitFor("id:message-input-stop-button");
  await app.keyboard.press("escape");
  expect(interrupts()).toBe(0);
  await app.keyboard.press("escape");
  await app.waitUntil(() => interrupts() === 1);
  await app.waitFor("id:message-input-stop-button", { state: "gone" });
  app.dispose();
});

test("move to background uses the host action and the desktop shortcut", async () => {
  const app = await open(ENTRY, {
    ...WINDOW,
    storage: { [ROUTE_KEY]: "session:ses_fx_working", [BLOCKING_SHELL_KEY]: "true" },
  });
  await app.waitFor("id:move-to-background");
  expect(app.accessibility("id:move-to-background")?.label).toBe("Move to background");
  await app.keyboard.press("mod+b");
  await app.waitUntil(() => find(app, "POST", "/api/session/ses_fx_working/background").length === 1);
  app.dispose();
});

// With full Code Mode the model has no shell tool: every long command is an `execute` script that OpenCode runs as a job.
test("move to background: a running Code Mode script offers it after 3 s, and the press moves it", async () => {
  const app = await open(ENTRY, {
    ...WINDOW,
    storage: { [ROUTE_KEY]: "session:ses_fx_working", [BLOCKING_SHELL_KEY]: JSON.stringify({ script: true, ageMs: 4_000 }) },
  });
  await app.waitFor("id:move-to-background");
  expect(app.accessibility("id:move-to-background")?.label).toBe("Move to background");
  await app.press("id:move-to-background");
  await app.waitUntil(() => find(app, "POST", "/api/session/ses_fx_working/background").length === 1);
  await app.waitFor("id:move-to-background", { state: "gone" });
  app.dispose();
});

test("move to background: a script and a shell blocking together label it for all", async () => {
  const app = await open(ENTRY, {
    ...WINDOW,
    storage: { [ROUTE_KEY]: "session:ses_fx_working", [BLOCKING_SHELL_KEY]: JSON.stringify({ script: true, alsoShell: true, ageMs: 4_000 }) },
  });
  await app.waitFor("id:move-to-background");
  expect(app.accessibility("id:move-to-background")?.label).toBe("Move all to background");
  app.dispose();
});

test("move to background: a script offers it only once it runs as a job and no permission waits", async () => {
  for (const [config, offered] of [
    [{ script: true, ageMs: 0 }, true],
    [{ script: false, ageMs: 0 }, false],
    [{ script: true, ageMs: 0, permission: true }, false],
  ] as const) {
    const app = await open(ENTRY, {
      ...WINDOW,
      clock: {},
      storage: { [ROUTE_KEY]: "session:ses_fx_working", [BLOCKING_SHELL_KEY]: JSON.stringify(config) },
    });
    await app.waitUntil(() => app.texts().some((text) => text.includes("Add jittered retries")));
    expect(has(app, "id:move-to-background")).toBe(false);
    await app.clock!.runFor(3_500);
    if (offered) await app.waitUntil(() => has(app, "id:move-to-background"));
    else expect(has(app, "id:move-to-background")).toBe(false);
    app.dispose();
  }
});

test("diff stat shows in a folder that keeps changing while its first read is in flight", async () => {
  // The diff is read again on each status change; TanStack's invalidateQueries restarts a
  // read in flight only once the query has data, so the first read always lands. Here the diff takes 400 ms
  // and the working tree changes every 150 ms: a pill that restarted its first read on each would never show.
  const app = await open(ENTRY, { ...WINDOW, storage: { "@hoorse:dev/composer-diff": "busy" } });
  await app.waitFor("id:composer-diff-stat-pill", { timeout: 4000 });
  expect(has(app, "text:+7")).toBe(true);
  // Once it has totals, the working tree's changes still bring fresh ones: a read lands while they
  // keep coming.
  const reads = () => find(app, "GET", "/api/vcs/diff").length;
  const before = reads();
  await app.waitUntil(() => reads() > before + 2);
  expect(has(app, "id:composer-diff-stat-pill")).toBe(true);
  app.dispose();
});

test("diff stat never requests a diff for a non-Git provider", async () => {
  const app = await open(ENTRY, { ...WINDOW, storage: { "@hoorse:dev/composer-diff": "not-git" } });
  await app.waitUntil(() => find(app, "GET", "/api/vcs").length > 0);
  await app.wait(2200);
  expect(find(app, "GET", "/api/vcs/diff").length).toBe(0);
  expect(find(app, "GET", "/api/vcs/status").length).toBe(0);
  expect(has(app, "id:composer-diff-stat-pill")).toBe(false);
  app.dispose();
});

// ---- Open on a Code Mode script's row: its code and output in a dialog ----

const SCRIPT_JOB = "@hoorse:dev/composer-script-job";
const SCRIPT_ID = "cm_fx_script";
const OPEN = `id:background-work-open-${SCRIPT_ID}`;
const DIALOG = "id:script-job-dialog";
const scriptLine = (index: number) => `const step${index} = await tools.delegation.models({ query: "fixture-${index}" });`;
const shown = (app: App, text: string) => app.texts().some((entry) => entry.includes(text));
const pagedReads = (app: App) => find(app, "GET", /^\/api\/session\/[^/]+\/message$/).filter((call) => call.query?.limit === "100");

function scriptSession(script: Record<string, unknown> = {}, extra: Record<string, string> = {}, sessionID = "ses_fx_idle") {
  return open(ENTRY, { ...WINDOW, storage: { [ROUTE_KEY]: `session:${sessionID}`, [SCRIPT_JOB]: JSON.stringify({ sessionID, ...script }), ...extra } });
}

test("script row: Open sits beside Stop on a Code Mode script; a shell's row has none", async () => {
  const app = await scriptSession({}, { [SHELLS_KEY]: JSON.stringify([{ sessionID: "ses_fx_idle", title: "bun run dev" }]) });
  await app.waitFor("text:2 background tasks");
  await app.press("id:background-work-pill");
  await app.waitFor(OPEN);
  expect(has(app, "label:Stop Code Mode script")).toBe(true);
  expect(has(app, "label:Open bun run dev")).toBe(false);
  expect(app.count("text:Open")).toBe(1);
  app.dispose();
});

test("script dialog: a running script shows its code and says its output comes when it ends", async () => {
  const app = await scriptSession();
  await app.waitFor("text:1 background task");
  await app.press("id:background-work-pill");
  await app.press(OPEN);
  await app.waitFor(DIALOG);
  await app.waitUntil(() => shown(app, scriptLine(6)));
  expect(shown(app, scriptLine(1))).toBe(true);
  expect(app.texts()).toContain("Running");
  await app.waitFor("id:background-work-panel", { state: "gone" });
  await app.waitFor("id:script-job-notice");
  expect(shown(app, "The output appears here when the script finishes")).toBe(true);
  expect(has(app, "text:Script output")).toBe(false);
  // The call is among the loaded messages: nothing else is read for it.
  expect(pagedReads(app).length).toBe(0);
  await app.press("id:script-job-dialog-close");
  await app.waitUntil(() => !has(app, DIALOG));
  app.dispose();
});

test("script dialog: a finished script shows its full output and how it ended, from the row that stays", async () => {
  const app = await scriptSession({ outputLines: 5 });
  await app.waitFor("text:1 background task");
  await app.press("id:dev-finish-script");
  await app.press("id:background-work-pill");
  await app.waitFor(`id:background-work-dismiss-${SCRIPT_ID}`);
  await app.press(OPEN);
  await app.waitFor(DIALOG);
  await app.waitUntil(() => shown(app, "Logs:"));
  expect(shown(app, '{"done":true}')).toBe(true);
  expect(shown(app, "log 5 ")).toBe(true);
  expect(shown(app, scriptLine(1))).toBe(true);
  expect(has(app, "text:Script output")).toBe(true);
  expect(app.texts()).toContain("Completed");
  expect(has(app, "id:script-job-notice")).toBe(false);
  await app.keyboard.press("escape");
  await app.waitUntil(() => !has(app, DIALOG));
  app.dispose();
});

test("script dialog: a script that began before the loaded messages is found by paging back", async () => {
  const app = await scriptSession({ after: 30 });
  await app.waitFor("text:1 background task");
  await app.press("id:background-work-pill");
  await app.press(OPEN);
  await app.waitFor(DIALOG);
  await app.waitUntil(() => shown(app, scriptLine(1)));
  expect(pagedReads(app).length).toBe(1);
  expect(has(app, "id:script-job-notice")).toBe(true);
  app.dispose();
});

test("script dialog: a history read that fails says so instead of reading on", async () => {
  const app = await scriptSession({ after: 30, readFails: true });
  await app.waitFor("text:1 background task");
  await app.press("id:background-work-pill");
  await app.press(OPEN);
  await app.waitFor(DIALOG);
  await app.waitUntil(() => shown(app, "Could not read the script"));
  expect(shown(app, "Reading the session's messages")).toBe(false);
  expect(shown(app, scriptLine(1))).toBe(false);
  app.dispose();
});

test("script dialog: a 12 000-line log as OpenCode sends it, its first 645 lines and the line naming the saved file, shows as it arrives", async () => {
  const app = await scriptSession({ codeLines: 80, outputLines: 645, outputTotal: 12_003 });
  await app.waitFor("text:1 background task");
  await app.press("id:dev-finish-script");
  await app.press("id:background-work-pill");
  await app.waitFor(`id:background-work-dismiss-${SCRIPT_ID}`);
  await app.press(OPEN);
  await app.waitFor(DIALOG);
  await app.waitUntil(() => shown(app, "full output saved to"));
  expect(shown(app, "[showing lines 1-645 of 12003 (last line cut); full output saved to /tmp/opencode/tool-output/tool_fx_script]")).toBe(true);
  expect(shown(app, "log 645 ")).toBe(true);
  expect(app.texts()).toContain("Completed");
  // Shown as sent: the dialog reads nothing from the saved file.
  expect(find(app, "GET", /\/api\/(fs|files?)\b/).length).toBe(0);
  app.dispose();
});

test("script dialog: a stress of the view, 600 lines of code and 12 000 lines of output at once", async () => {
  const app = await scriptSession({ codeLines: 600, outputLines: 12_000 });
  await app.waitFor("text:1 background task");
  await app.press("id:dev-finish-script");
  await app.press("id:background-work-pill");
  await app.waitFor(`id:background-work-dismiss-${SCRIPT_ID}`);
  await app.press(OPEN);
  await app.waitFor(DIALOG);
  await app.waitUntil(() => shown(app, "log 12000 "), { timeout: 10_000 });
  expect(shown(app, scriptLine(600))).toBe(true);
  app.dispose();
});

test("mcp: Reconnect keeps its 30 pt frame and reaches 44 on touch with its vertical slop", async () => {
  const [width, height] = [411, 923];
  const app = await open(ENTRY, {
    platform: "android" as const,
    width,
    height,
    safeArea: { top: 24, bottom: 24 },
    storage: { [ROUTE_KEY]: "session:ses_fx_parent" },
  });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 15_000 }).catch(() => {});
  await app.waitFor("id:composer-mcp-pill", { timeout: 40_000 });
  const drawer = "id:mobile-panel-agent-list";
  if (app.count(drawer) > 0) {
    await app.waitUntil(() => app.viewStyle(drawer)?.effectiveOpacity === 1).catch(() => undefined);
    if ((app.viewStyle(drawer)?.effectiveOpacity ?? 0) > 0.5) {
      await app.drag(drawer, { x: -width * 0.45 });
      await app.waitUntil(() => app.viewStyle(drawer)?.effectiveOpacity === 0);
    }
  }
  await app.press("id:composer-mcp-pill");
  await app.waitFor("id:mcp-reconnect-docs", { timeout: 10_000 });
  const button = app.layout("id:mcp-reconnect-docs")!;
  expect([button.width, button.height]).toEqual([96, 30]);
  const slop = verticalHitSlop(BUTTON_HEIGHT.xs, "touch");
  expect(button.height + (slop.top ?? 0) + (slop.bottom ?? 0)).toBeGreaterThanOrEqual(44);
  app.dispose();
  const mac = await session("ses_fx_parent");
  await mac.press("id:composer-mcp-pill");
  await mac.waitFor("id:mcp-reconnect-docs");
  expect(mac.layout("id:mcp-reconnect-docs")!.height).toBe(30);
  mac.dispose();
});
