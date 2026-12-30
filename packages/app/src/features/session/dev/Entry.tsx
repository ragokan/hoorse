// Dev entry for the session frame: the shell over the fixture Core with the session and folder screens,
// the side panel, Files and New session (a transcript fork's draft) registered, as the app does
// before the first frame.
//   nsh build src/features/session/dev/Entry.tsx -o .nsh/session-out
// Storage "@hoorse:dev/session-route" names the session, "<sessionId>" or "<hostId>/<sessionId>"
// (default: the long timeline on the local fixture host), History's read-only open "archived:<sessionId>"
// (or "archived:<hostId>/<sessionId>"), or a folder: "folder:<path>" or "folder:<hostId>:<path>". Storage "@hoorse:dev/session-fixture" holds the
// fixture's options as JSON (`TimelineFixtureOptions`: pool resume, missing folders, revert, service). Storage
// "@hoorse:dev/session-drawer-probe" set shows the compact drawer's resting panel as text over the shell ("drawer:agent"
// or "drawer:agent-list"), outside the drawer because selectors skip what a transform moves off screen. Storage
// "@hoorse:dev/session-downloads" "save" or "share" writes downloads into memory and records them under
// "@hoorse:dev/session-downloads-record" (`{ written: { path, size }[], shared: { title, files }[] }`): "save" into
// /Users/demo/Downloads as the Mac does, "share" into /data/downloads and then a share sheet that records its request.
// The form replies and dismissals the fixture host takes are recorded under "@hoorse:dev/session-forms-record".
// Storage "@hoorse:dev/session-sidebar" set registers the sidebar feature (off by default: the frame above).
// Storage "@hoorse:dev/session-forms-external" set answers
// the fixture's caching question from outside (as another client would) and later re-create it with the
// same id: the question-draft settle journey.
// Storage "@hoorse:dev/session-editors" set configures the header's Open in Zed button over a stubbed launch
// runtime (every path exists, launches are recorded under "@hoorse:dev/session-editors-record" as a JSON list).
// Storage "@hoorse:dev/session-sync" set to a number of milliseconds delays each message page read by that much and
// puts the sync toasts' controls in the sidebar: slow pages (5 s from then on), drop the event stream, bring it back
// (a reconnect), an overflow (the host's repair), the next page read ended by the connection (the host goes
// offline with it), and the host offline or online.
import { host, mount, platform, signal, Storage, Text, View } from "nsh";
import { indicatorLoopsRunning } from "../../../ui/motion";
import { configureDesktopEditors, configureDownloads, navigate, HoorseApp, type Route, settledMobilePanel, SidebarSlot } from "../../../app";
import type { Core } from "../../../core";
import { createMessageID } from "../../../core/ids";
import { FOLDERS, fixtureIds, fixtureLink, fixtureTransport } from "../../../core/fixtures";
import type { SessionInfo } from "../../../core/types";
import { createTimelineFixture, type TimelineFixtureOptions } from "../../timeline/dev/fixture";
import { registerFilesFeature } from "../../files";
import { registerNewSessionFeature } from "../../new-session";
import { registerPaletteFeature } from "../../palette";
import { registerPanelFeature } from "../../panel";
import { registerSessionFeature } from "..";
import { olderPageMessages } from "./older-page-fixture";
import { registerSidebarFeature } from "../../sidebar";
import { type AppearanceSettings, updateAppearance } from "../../../ui/appearance";

export const ROUTE_KEY = "@hoorse:dev/session-route";
export const FIXTURE_KEY = "@hoorse:dev/session-fixture";
export const DRAWER_PROBE_KEY = "@hoorse:dev/session-drawer-probe";
export const DOWNLOADS_KEY = "@hoorse:dev/session-downloads";
export const DOWNLOADS_RECORD_KEY = "@hoorse:dev/session-downloads-record";
export const SYNC_KEY = "@hoorse:dev/session-sync";
export const EDITORS_KEY = "@hoorse:dev/session-editors";
export const EDITORS_RECORD_KEY = "@hoorse:dev/session-editors-record";
export const SIDEBAR_KEY = "@hoorse:dev/session-sidebar";
/** Profiling: a message count; the long timeline is padded with older copies of itself up to it (see `inflate`). */
export const BIG_KEY = "@hoorse:dev/session-big";
/** A turns count; the long timeline is replaced by that many mixed-height turns with unique row markers (older-page-anchor test). */
export const OLDER_PAGES_KEY = "@hoorse:dev/session-older-pages";
/** The clock the long chat was made at, kept in storage: a relaunch over that storage opens the same chat, same message ids. */
const OLDER_PAGES_NOW_KEY = "@hoorse:dev/session-older-pages-now";
export const PALETTE_KEY = "@hoorse:dev/session-palette";
export const FORMS_EXTERNAL_KEY = "@hoorse:dev/session-forms-external";
export const FORMS_RECORD_KEY = "@hoorse:dev/session-forms-record";
export const FORKS_RECORD_KEY = "@hoorse:dev/session-forks-record";
export const ARCHIVE_PARENT_KEY = "@hoorse:dev/session-archive-parent";
export const ARCHIVE_READS_KEY = "@hoorse:dev/session-archive-reads";
export const PROJECTS_FAIL_KEY = "@hoorse:dev/session-projects-fail";
export const PROJECTS_FAIL_RECORD_KEY = "@hoorse:dev/session-projects-fail-record";
/** Set: the first read of a session's prompt list (the jump picker's and the rail's `type=user` page) is refused. */
export const PROMPT_INDEX_FAIL_KEY = "@hoorse:dev/session-prompt-index-fail";
/** Counts the demand reads a hidden kept screen must stop: `{ status, mcp }`. */
export const CALL_COUNTS_KEY = "@hoorse:dev/session-call-counts";
/** How many message page reads (`GET /api/session/<id>/message`) the transport has answered. */
export const PAGE_READS_KEY = "@hoorse:dev/session-page-reads";
const CREATED_READS_KEY = "@hoorse:dev/session-created-reads";

/** `hold` in the fixture options: these calls (`"POST /api/…"`) answer only after `app.host.send("dev.release")`. */
function holdCalls(core: Core, calls: readonly string[]) {
  const released = new Promise<void>((resolve) => host.on("dev.release", () => resolve()));
  fixtureTransport(core).addRoute(async (call, next) => {
    if (calls.includes(`${call.method} ${call.path}`)) await released;
    return next();
  });
}

/**
 * `nestedSideChat` in the fixture options: `done` is a Side chat of `idle`, and `agedDone` a Side chat forked
 * from that one. OpenCode's fork names the Side chat it was made from; the route's session lists both.
 */
function nestSideChats(core: Core) {
  const fake = fixtureTransport(core);
  const patch = (id: string, change: Partial<SessionInfo>) => fake.sessions.set(id, { ...fake.sessions.get(id)!, ...change });
  patch(fixtureIds.idle, { metadata: { "opencode-improved": { v: 1, sessionID: fixtureIds.idle, rev: 1, sideChats: [fixtureIds.done, fixtureIds.agedDone] } } });
  const boundary = { type: "through", messageID: "" } as const;
  patch(fixtureIds.done, { fork: { sessionID: fixtureIds.idle, boundary } });
  patch(fixtureIds.agedDone, { fork: { sessionID: fixtureIds.done, boundary } });
}

/**
 * `flakyMedia` in the fixture options: the first read of that stored original fails. Storage
 * "@hoorse:dev/session-media-reads" holds the hashes read, in order.
 */
function watchStoredMedia(core: Core, flaky: string | undefined) {
  const reads: string[] = [];
  let failed = false;
  fixtureTransport(core).addRoute(async (call, next) => {
    const hash = /^\/api\/experimental\/media\/([^/]+)$/.exec(call.path)?.[1];
    if (!hash) return next();
    reads.push(hash);
    void Storage.setItem("@hoorse:dev/session-media-reads", JSON.stringify(reads));
    if (hash !== flaky || failed) return next();
    failed = true;
    return { status: 500, headers: {}, body: { encoding: "json", data: { message: "Media offline" } } };
  });
}

function failPromptIndexOnce(core: Core) {
  let refused = false;
  fixtureTransport(core).addRoute(async (call, next) => {
    if (refused || call.method !== "GET" || call.query?.type !== "user" || !/^\/api\/session\/[^/]+\/message$/.test(call.path)) return next();
    refused = true;
    return { status: 500, headers: {}, body: { encoding: "json", data: { message: "Prompt list offline" } } };
  });
}

function lagCreatedSession(core: Core) {
  const fake = fixtureTransport(core);
  let created: string | undefined;
  let lagging = true;
  let messageMisses = 0;
  host.on("dev.session-created-catch-up", () => { lagging = false; });
  fake.addRoute(async (call, next) => {
    if (call.method === "POST" && call.path === "/api/session") {
      const result = await next();
      if (result.body.encoding === "json") created = (result.body.data as { data: SessionInfo }).data.id;
      return result;
    }
    if (created && lagging && call.method === "GET") {
      const path = `/api/session/${created}`;
      if (call.path === `${path}/message`) void Storage.setItem(CREATED_READS_KEY, String(++messageMisses));
      if (call.path === path || call.path === `${path}/message`)
        return { status: 404, headers: {}, body: { encoding: "json", data: { message: "Session not found" } } };
    }
    return next();
  });
}

/**
 * Records the form replies and dismissals the fixture host takes under `FORMS_RECORD_KEY` (`{ form, action, answer? }[]`)
 * and the sessions it was asked to fork under `FORKS_RECORD_KEY` (the source ids, in order), and how many times it
 * was asked for its archived list under `ARCHIVE_READS_KEY`.
 */
function recordForms(core: Core) {
  const fake = fixtureTransport(core);
  const log: { form: string; action: "reply" | "cancel"; answer?: unknown }[] = [];
  const forks: string[] = [];
  let archiveReads = 0;
  const call = fake.call.bind(fake);
  fake.call = async (input) => {
    const result = await call(input);
    if (input.method === "GET" && input.path === "/api/session" && input.query?.archived === "true") {
      archiveReads += 1;
      void Storage.setItem(ARCHIVE_READS_KEY, String(archiveReads));
    }
    const fork = /^\/api\/session\/([^/]+)\/fork$/.exec(input.path);
    if (fork && input.method === "POST") {
      forks.push(fork[1]!);
      void Storage.setItem(FORKS_RECORD_KEY, JSON.stringify(forks));
    }
    const match = /\/form\/([^/]+)(\/reply)?$/.exec(input.path);
    if (match && (input.method === "POST" || input.method === "DELETE")) {
      log.push(match[2] ? { form: match[1]!, action: "reply", answer: (input.body as { answer?: unknown } | undefined)?.answer } : { form: match[1]!, action: "cancel" });
      void Storage.setItem(FORMS_RECORD_KEY, JSON.stringify(log));
    }
    return result;
  };
}

/** Counts `vcs.status` probes and MCP folder policy reads per folder under `CALL_COUNTS_KEY`. */
function recordDemandCalls(core: Core) {
  const fake = fixtureTransport(core);
  const call = fake.call.bind(fake);
  const counts = { status: {} as Record<string, number>, mcp: {} as Record<string, number> };
  const save = () => void Storage.setItem(CALL_COUNTS_KEY, JSON.stringify(counts));
  let pageReads = 0;
  fake.call = async (input) => {
    const result = await call(input);
    if (input.method === "GET" && /^\/api\/session\/[^/]+\/message$/.test(input.path))
      void Storage.setItem(PAGE_READS_KEY, String(++pageReads));
    const location = input.query?.["location[directory]"];
    const directory = Array.isArray(location) ? (location[0] ?? "") : (location ?? "");
    if (input.method === "GET" && input.path === "/api/vcs/status") {
      counts.status[directory] = (counts.status[directory] ?? 0) + 1;
      save();
    } else if (input.path === "/api/rpc/opencode-improved/mcp.folder.get") {
      counts.mcp[directory] = (counts.mcp[directory] ?? 0) + 1;
      save();
    }
    return result;
  };
}

/** `ARCHIVE_PARENT_KEY`: the fixture's parent session is archived, so only the archive list holds it (its children stay). */
function archiveFixtureParent(core: Core) {
  const fake = fixtureTransport(core);
  const parent = fake.sessions.get(fixtureIds.parent);
  if (!parent) return;
  fake.sessions.delete(parent.id);
  fake.archived.set(parent.id, { ...parent, time: { ...parent.time, archived: Date.now() } });
}

/** The header's editor buttons over a stubbed launch runtime (`EDITORS_KEY`): launches are recorded, nothing runs. */
function recordEditorLaunches() {
  const launched: string[] = [];
  const record = (entry: string) => {
    launched.push(entry);
    void Storage.setItem(EDITORS_RECORD_KEY, JSON.stringify(launched));
  };
  configureDesktopEditors({
    available: true,
    home: () => "/Users/demo",
    pathExists: async () => true,
    revealPath: async (path) => record(`reveal ${path}`),
    spawnDetached: ({ command, args }) => record([command, ...args].join(" ")),
    runToExit: async ({ command, args }) => {
      record([command, ...args].join(" "));
      return 0;
    },
  });
}

/** The sync toasts' controls (`SYNC_KEY`), in the sidebar: each message page read waits `pageDelay` ms. */
function installSyncControls(core: Core, pageDelay: number) {
  const fake = fixtureTransport(core);
  const link = fixtureLink(core);
  let delay = pageDelay;
  let dropNext = false;
  const call = fake.call.bind(fake);
  fake.call = async (input) => {
    if (input.method === "GET" && /\/session\/[^/]+\/message$/.test(input.path)) {
      if (dropNext) {
        dropNext = false;
        link.setStatus("offline");
        throw Object.assign(new Error("The daemon connection closed"), { code: "connection_lost" });
      }
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    }
    return call(input);
  };
  const control = (id: string, label: string, run: () => void) => (
    <View testID={id} class="rounded-(--radius-small) bg-surface2 px-2 py-1" onPress={run}>
      <Text class="text-foreground">{label}</Text>
    </View>
  );
  SidebarSlot.register(() => (
    <View class="flex-row flex-wrap gap-1 px-2 pt-10">
      {control("dev-slow-pages", "Slow pages", () => (delay = 5000))}
      {control("dev-stream-drop", "Drop stream", () => fake.frame({ type: "disconnected" }))}
      {control("dev-stream-back", "Stream back", () => fake.frame({ type: "reset", reason: "reconnect" }))}
      {control("dev-stream-overflow", "Repair", () => fake.frame({ type: "reset", reason: "overflow" }))}
      {control("dev-drop-read", "Drop next read", () => (dropNext = true))}
      {control("dev-host-offline", "Offline", () => link.setStatus("offline"))}
      {control("dev-host-online", "Online", () => link.setStatus("online"))}
    </View>
  ));
}


/**
 * The dev host event that answers the fixture's caching question from outside and re-creates it with
 * the same id, exactly as the fake's own reply route does (its state change plus the emitted event),
 * so a test can leave the chat, have the form answered elsewhere, come back, and see the draft settled
 * away. A host event, not sidebar controls: the sidebar slot holds the sidebar itself when the sidebar
 * feature is registered, as the question-draft journey needs it.
 * app.host.send("dev.session-form-external", { action: "answer" | "recreate" }) in a test.
 */
function installExternalFormControls(core: Core) {
  const fake = fixtureTransport(core);
  const original = fake.forms.find((form) => form.id === "frm_fx_cache");
  host.on("dev.session-form-external", (payload) => {
    const action = (payload as { action?: string } | null)?.action;
    if (!original) return;
    if (action === "answer") {
      if (!fake.forms.some((form) => form.id === original.id)) return;
      fake.forms = fake.forms.filter((form) => form.id !== original.id);
      fake.emit("form.replied", { sessionID: original.sessionID, id: original.id, answer: { q0: "redis" } });
    } else if (action === "recreate") {
      if (fake.forms.some((form) => form.id === original.id)) return;
      fake.forms = [...fake.forms, original];
      fake.emit("form.created", { form: original });
    }
  });
}
/** Downloads into memory (`mode` "save": the Mac's; "share": a phone's, then a recording share sheet). */
function recordDownloads(mode: "save" | "share") {
  const written: { path: string; size: number }[] = [];
  const shared: { title?: string; files?: string[] }[] = [];
  const record = () => Storage.setItem(DOWNLOADS_RECORD_KEY, JSON.stringify({ written, shared }));
  configureDownloads({
    directory: mode === "save" ? "/Users/demo/Downloads" : "/data/downloads",
    mode,
    saveFile: async ({ directory, fileName }) => `${directory}/${fileName}`,
    fs: {
      mkdir: async () => {},
      writeFile: async (path, data) => {
        written.push({ path, size: data.byteLength });
        await record();
      },
    },
    share: {
      available: async () => true,
      show: async (content) => {
        shared.push({ title: content.title, files: content.files });
        await record();
        return { action: "shared" };
      },
    },
  });
}

// The platform it runs on, for mobile.screens.test.tsx's output folder (a test cannot read it).
void Storage.setItem("harness.platform", platform.os);

registerPanelFeature();
registerFilesFeature();

function parseRoute(raw: string | null): Route {
  if (raw === "new") return { kind: "new", hostId: "local", folder: FOLDERS.aurora };
  if (raw?.startsWith("folder:")) {
    const rest = raw.slice("folder:".length);
    const colon = rest.startsWith("/") ? -1 : rest.indexOf(":");
    return colon < 0 ? { kind: "folder", hostId: "local", folder: rest } : { kind: "folder", hostId: rest.slice(0, colon), folder: rest.slice(colon + 1) };
  }
  const archived = raw?.startsWith("archived:") ?? false;
  const rest = archived ? raw!.slice("archived:".length) : raw;
  const [hostId, sessionId] = rest?.includes("/") ? rest.split("/") : ["local", rest ?? fixtureIds.longTimeline];
  return { kind: "session", hostId: hostId!, sessionId: sessionId!, ...(archived ? { archived: true } : {}) };
}

function parseOptions(raw: string | null): TimelineFixtureOptions {
  try {
    return raw ? (JSON.parse(raw) as TimelineFixtureOptions) : {};
  } catch {
    return {};
  }
}

// The fixture's options shape the Core, so it is made (and the app mounted) once they are read.
void Promise.all([
  Storage.getItem(ROUTE_KEY).catch(() => null),
  Storage.getItem(FIXTURE_KEY).catch(() => null),
  Storage.getItem(DRAWER_PROBE_KEY).catch(() => null),
  Storage.getItem(DOWNLOADS_KEY).catch(() => null),
  Storage.getItem(SYNC_KEY).catch(() => null),
  Storage.getItem(EDITORS_KEY).catch(() => null),
  Storage.getItem(SIDEBAR_KEY).catch(() => null),
  Storage.getItem(PALETTE_KEY).catch(() => null),
  Storage.getItem(FORMS_EXTERNAL_KEY).catch(() => null),
  Storage.getItem(ARCHIVE_PARENT_KEY).catch(() => null),
  Storage.getItem(PROJECTS_FAIL_KEY).catch(() => null),
  Storage.getItem(BIG_KEY).catch(() => null),
  Storage.getItem(OLDER_PAGES_KEY).catch(() => null),
  Storage.getItem(OLDER_PAGES_NOW_KEY).catch(() => null),
  Storage.getItem(PROMPT_INDEX_FAIL_KEY).catch(() => null),
]).then(([route, options, drawerProbe, downloads, sync, editors, sidebar, palette, formsExternal, archiveParent, projectsFail, big, olderPages, olderPagesNow, promptIndexFail]) => {
  const fixtureOptions = parseOptions(options) as TimelineFixtureOptions & { hold?: string[]; nestedSideChat?: boolean; flakyMedia?: string };
  const { core } = createTimelineFixture(fixtureOptions);
  if (fixtureOptions.storedThumbs) watchStoredMedia(core, fixtureOptions.flakyMedia);
  if (fixtureOptions.hold) holdCalls(core, fixtureOptions.hold);
  if (fixtureOptions.nestedSideChat) nestSideChats(core);
  if (big) inflate(core, Number(big));
  if (olderPages) installOlderPages(core, olderPages, olderPagesNow);
  // `app.host.send("dev.indicator-report", { seq })`: the looping indicators now, into storage (headless tests read it).
  host.on("dev.indicator-report", (payload) => {
    const seq = (payload as { seq?: number } | null)?.seq ?? 0;
    void Storage.setItem("@hoorse:dev/indicator-loops", `${seq}:${indicatorLoopsRunning()}`);
  });
  // A test changes appearance as Settings does (`updateAppearance`, applied at once and saved):
  // `app.host.send("dev.session-appearance", { chatWidth: "wide" })`.
  host.on("dev.session-appearance", (payload) => {
    if (payload && typeof payload === "object") updateAppearance(payload as Partial<AppearanceSettings>);
  });
  // A test deletes a session as another client would (the fixture's DELETE route emits session.deleted).
  // `app.host.send("dev.session-delete", { sessionID })`.
  host.on("dev.session-delete", (payload) => {
    const sessionID = (payload as { sessionID?: string } | null)?.sessionID ?? fixtureIds.longTimeline;
    void fixtureTransport(core)
      .call({ method: "DELETE", path: `/api/session/${sessionID}` })
      .catch((failure: unknown) => console.warn("dev session delete failed", failure));
  });
  // A test streams turns into a session as its agent would (shown or not): `app.host.send("dev.session-stream",
  // { sessionID, turns, reply })` (`reply`: a short text and no tool call, else the fixture's reply). Storage
  // "@hoorse:dev/session-streamed" then holds "<sessionID>:<turns>".
  host.on("dev.session-stream", (payload) => {
    const { sessionID, turns = 1, reply } = payload as { sessionID: string; turns?: number; reply?: string };
    void (async () => {
      const fake = fixtureTransport(core);
      for (let turn = 1; turn <= turns; turn++) {
        await fake.streamTurn(sessionID, { prompt: `Streamed turn ${turn}`, ...(reply ? { text: reply, tool: false } : {}) });
        // The fixture keeps its test logs (every event, call and call signal): a soak drops them so the heap shows the app's.
        fake.emitted.length = 0;
        fake.calls.length = 0;
        fake.callSignals.length = 0;
      }
      await Storage.setItem("@hoorse:dev/session-streamed", `${sessionID}:${turns}`);
    })();
  });
  // A test streams one turn into a session piece by piece, as an agent working would:
  // `app.host.send("dev.session-work", { sessionID, op, ... })`. `begin` starts the turn, `think` adds a reasoning part
  // (`text`; `stream` sends its words one by one), `tool` a finished call (`name`), `toolrun` a call that keeps running until
  // `toolok` finishes the oldest one running, `end` finishes the turn.
  let work: { sessionID: string; at: Record<string, unknown> } | undefined;
  const running: string[] = [];
  host.on("dev.session-work", (payload) => {
    const { sessionID, op, text = "Check the loop bounds.", texts, name = "shell", stream } = payload as {
      sessionID: string;
      op: "begin" | "think" | "tool" | "tools" | "toolrun" | "toolok" | "end";
      text?: string;
      texts?: string[];
      name?: string;
      stream?: boolean;
    };
    const fake = fixtureTransport(core);
    const location = fake.sessions.get(sessionID)!.location;
    if (op === "begin") {
      const inboxID = createMessageID();
      fake.emit("session.inbox.enqueued", { sessionID, inboxID, item: { type: "user", delivery: "queue", payload: { text: "Work on it." } } });
      fake.emit("session.inbox.delivered", { sessionID, inboxID });
      fake.emit("session.execution.started", { sessionID }, { location });
      work = { sessionID, at: { sessionID, assistantMessageID: createMessageID() } };
      fake.emit("session.step.started", { ...work.at, agent: "build", model: fake.sessions.get(sessionID)!.model, started: Date.now() });
      return;
    }
    const at = work!.at;
    if (op === "think") {
      fake.emit("session.reasoning.started", at);
      for (const word of stream ? text.split(/(?<= )/) : [text]) fake.emit("session.reasoning.delta", { ...at, delta: word });
      fake.emit("session.reasoning.ended", { ...at, text });
    } else if (op === "toolrun") {
      // A call that is still running: `toolok` finishes the oldest one running.
      const id = `call_run_${createMessageID().slice(-10)}`;
      const input = { command: text, workdir: location.directory };
      fake.emit("session.tool.input.started", { ...at, id, name });
      fake.emit("session.tool.input.ended", { ...at, id, text: JSON.stringify(input) });
      fake.emit("session.tool.called", { ...at, id, input, executed: true });
      running.push(id);
    } else if (op === "toolok") {
      fake.emit("session.tool.success", { ...at, id: running.shift()!, content: [{ type: "text", text: "ok" }], metadata: { exit: 0 }, executed: true });
    } else if (op === "tool" || op === "tools") {
      // One host event can carry a batch of finished calls (setup for a test opening a group's sheet):
      // they reach the app in one turn, as a host's burst does, without restarting the group's shimmer per call.
      for (const command of op === "tools" ? (texts ?? []) : [text]) {
        const id = `call_${createMessageID().slice(-10)}`;
        const input = { command, workdir: location.directory };
        fake.emit("session.tool.input.started", { ...at, id, name });
        fake.emit("session.tool.input.ended", { ...at, id, text: JSON.stringify(input) });
        fake.emit("session.tool.called", { ...at, id, input, executed: true });
        fake.emit("session.tool.success", { ...at, id, content: [{ type: "text", text: "ok" }], metadata: { exit: 0 }, executed: true });
      }
    } else {
      fake.emit("session.step.ended", { ...at, finish: "stop", cost: 0.02, tokens: { input: 900, output: 240 } });
      fake.emit("session.execution.succeeded", { sessionID }, { location });
    }
  });
  recordForms(core);
  recordDemandCalls(core);
  // `app.host.send("dev.fork-title", { title })` titles the newest fork, as OpenCode does after a Side chat's first message.
  host.on("dev.fork-title", (payload) => {
    const fake = fixtureTransport(core);
    fake.emit("session.renamed", { sessionID: fake.forks.at(-1)!.forkID, title: (payload as { title: string }).title });
  });
  // `app.host.send("dev.session-emit", { type, data })` emits one host event (a hidden-screen demand probe).
  host.on("dev.session-emit", (payload) => {
    const { type, data } = payload as { type: string; data?: Record<string, unknown> };
    fixtureTransport(core).emit(type, data ?? {});
  });
  if (archiveParent) archiveFixtureParent(core);
  if (promptIndexFail) failPromptIndexOnce(core);
  if (route === "new") lagCreatedSession(core);
  // The archive-exit pending probe: every projects read fails, and each attempt is recorded.
  if (projectsFail) {
    const fake = fixtureTransport(core);
    const failure = new Error("projects offline (probe)");
    fake.failures.set("GET /api/project", failure);
    fake.failures.set("POST /api/rpc/opencode-improved/projects.list", failure);
    let reads = 0;
    const call = fake.call.bind(fake);
    fake.call = async (input) => {
      if (input.path === "/api/project" || input.path.endsWith("projects.list")) {
        reads += 1;
        void Storage.setItem(PROJECTS_FAIL_RECORD_KEY, JSON.stringify({ reads }));
      }
      return call(input);
    };
  }
  if (editors) recordEditorLaunches();
  if (sync !== null) installSyncControls(core, Number(sync) || 0);
  if (downloads === "save" || downloads === "share") recordDownloads(downloads);
  registerNewSessionFeature(core);
  registerSessionFeature(core);
  // Storage "@hoorse:dev/session-sidebar" set registers the sidebar (the question-draft journey leaves
  // through its rows; other tests keep the sidebar-less frame they were written against).
  if (sidebar) registerSidebarFeature();
  // Storage "@hoorse:dev/session-palette" set registers the Command Center (the child-tab Side
  // chat journey); other tests keep the palette-less frame they were written against.
  if (palette) registerPaletteFeature();
  if (formsExternal) installExternalFormControls(core);
  const ready = signal(false);
  mount(() => (
    <HoorseApp core={core}>
      <If when={!ready()}>
        <View />
      </If>
      {drawerProbe ? (
        <View class="absolute left-0 top-0" style={{ pointerEvents: "none" }}>
          <Text testID="dev-drawer-state">{`drawer:${settledMobilePanel()}`}</Text>
        </View>
      ) : null}
    </HoorseApp>
  ));
  ready.set(true);
  navigate(parseRoute(route), { replace: true });
});

/** Older-page anchor sweep: replaces the long timeline with `turns` turns of uniquely marked, mixed-height rows ("80", or "80:runs" / "80:todos": see `olderPageMessages`). */
function installOlderPages(core: Core, spec: string, storedNow: string | null) {
  const [turns, mode] = spec.split(":");
  const now = storedNow ? Number(storedNow) : Date.now();
  if (!storedNow) void Storage.setItem(OLDER_PAGES_NOW_KEY, String(now));
  const fake = fixtureTransport(core);
  const timeline = fake.timelines.get(fixtureIds.longTimeline)!;
  fake.timelines.set(fixtureIds.longTimeline, { ...timeline, messages: olderPageMessages(now, Number(turns), mode === "runs" || mode === "todos" ? mode : "plain") });
}

/** Profiling only: `count` messages: older copies of the long timeline (new ids, earlier times) before the original, untouched tail. */
function inflate(core: Core, count: number) {
  const fake = fixtureTransport(core);
  const timeline = fake.timelines.get(fixtureIds.longTimeline)!;
  const base = timeline.messages;
  const older: Array<(typeof base)[number]> = [];
  const need = Math.max(0, count - base.length);
  let round = 0;
  const firstAt = Date.now() - 400 * 60_000 - need * 20_000;
  let at = firstAt;
  while (older.length < need) {
    round++;
    for (const message of base) {
      if (older.length >= need) break;
      at += 15_000;
      const clone = JSON.parse(JSON.stringify(message)) as Record<string, any>;
      clone.id = createMessageID(at);
      if (clone.time) clone.time.created = at;
      if (Array.isArray(clone.content)) for (const part of clone.content) if (part.type === "tool") part.id = `${part.id}_r${round}`;
      older.push(clone as (typeof base)[number]);
    }
  }
  fake.timelines.set(fixtureIds.longTimeline, { ...timeline, messages: [...older, ...base] });
}
