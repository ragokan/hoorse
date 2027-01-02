// Dev entry for the sidebar package: the shell over the fixture Core with the sidebar registered.
//   nsh build src/features/sidebar/dev/Entry.tsx -o .nsh/sidebar-out
//   nsh test src/features/sidebar/dev/list.test.tsx
// A scenario in Storage "@hoorse:dev/sidebar-scenario" picks the fixture: "default", "sync-error"
// (the local host's snapshot read fails: a callout), "loading" (reads never finish: the skeleton),
// "empty" (a host with no projects: the empty state), "many" (a group past its seven-row preview), "many-running"
// ("many" with its oldest chat running: a live row past the preview), "many-pinned" ("many" with all eleven done chats
// pinned: a Pinned group past the preview, which folds no row), "never-run" (the fixture plus an empty
// session: its row says Idle, but Mark as done has no execution boundary to mark),
// "links" and "links-300" (sessions with Work links: dev/links-fixture.ts), "outdated" (the fixture daemon runs another release, 0.0.18 unless Storage
// "@hoorse:dev/sidebar-daemon-version" says otherwise: the daemon-outdated callout), "outdated-remote"/
// "outdated-remote-child"/"outdated-remote-archived" (dev/outdated-remote.ts: this Mac current, the
// remote host outdated; its remembered session live, archived with a live parent, or archived alone:
// outdated-selection.test.tsx), "large" (500+ sessions: dev/large-fixture.ts), "callouts" (the default fixture with a desktop callout,
// dismissible and remembered, over a native one, through the shell's registry), "no-pins" (the local daemon's
// marks read is refused: its rows offer no Pin). Every scenario has the ext fixtures (usage figures for the
// footer's Usage line) and the Add project and Usage features registered. In "large", the host event "dev.sidebar.insert"
// (`app.host.send("dev.sidebar.insert", { directory, title })` in a test) creates a session.
import { host, mount, Storage } from "nsh";
import { HoorseApp, showSidebarCallout } from "../../../app";
import { coreFromStores, HostStore, SidebarPrefs, type Core, type SessionInfo } from "../../../core";
import { extFixture, fixtureOpenCodeLimits, fixtureOpenDesignQuota, withExtFixtures } from "../../../core/ext/fixtures";
import { buildFixture, createFixtureCore, FakeCallError, FakeLink, FakeTransport, fixtureIds, fixtureLink, fixtureTransport, FOLDERS, type FixtureSnapshot } from "../../../core/fixtures";
import { registerAddProjectFeature } from "../../add-project";
import { registerPaletteFeature } from "../../palette";
import { registerUsageFeature } from "../../usage";
import { registerSidebarFeature } from "../register";
import { buildLargeFixture } from "./large-fixture";
import { outdatedRemoteCore } from "./outdated-remote";
import { buildLinks300Fixture, buildLinksFixture, workRecord } from "./links-fixture";
import { projectColourCore } from "../../project-colour/dev/fixture";

export const SCENARIO_KEY = "@hoorse:dev/sidebar-scenario";
export const OPENDESIGN_KEY = "@hoorse:dev/sidebar-opendesign";
export const OPENCODE_KEY = "@hoorse:dev/sidebar-opencode";
const WORKTREE_DIRTY_KEY = "@hoorse:dev/sidebar-worktree-dirty";
const CALLS_KEY = "@hoorse:dev/sidebar-calls";
const WORKTREE_RISK_KEY = "@hoorse:dev/sidebar-worktree-risk";
export const DAEMON_VERSION_KEY = "@hoorse:dev/sidebar-daemon-version";

function emptyCore(): Core {
  const data = { ...buildFixture(), sessions: [], archived: [], projects: [], active: [] };
  const entry = { id: "local", kind: "local" as const, label: "", url: "ws://127.0.0.1:3737/ws" };
  const store = new HostStore("local", () => entry, new FakeLink(new FakeTransport(data)));
  return coreFromStores({ stores: [store], sidebar: new SidebarPrefs(), fixture: true });
}

/**
 * The local fixture plus ten done sessions in Signal Lab: a group past its seven-row preview. `running`: the
 * oldest of them runs instead (a live row past the preview).
 */
function manyCore(running = false, pinned = false): Core {
  const data = buildFixture();
  const template = data.sessions.find((session) => session.id === "ses_fx_done");
  const stay = data.done.find((entry) => entry.sessionID === "ses_fx_done")?.stay ?? 0;
  if (template) {
    for (let i = 0; i < 10; i++) {
      const id = `ses_fx_more_${i}`;
      const at = template.time.updated - (i + 1) * 3_600_000;
      data.sessions.push({ ...template, id, title: `Archived experiment ${i + 1}`, time: { ...template.time, created: at, updated: at } });
      if (running && i === 9) data.active.push(id);
      else data.done.push({ sessionID: id, stay });
    }
    // "many-pinned": all eleven done chats pinned, past the preview a status group folds into "Show more".
    if (pinned) {
      const ids = ["ses_fx_done", ...Array.from({ length: 10 }, (_, i) => `ses_fx_more_${i}`)];
      data.pins = ids.map((sessionID, i) => ({ sessionID, pinnedAt: 1_000 + i }));
    }
  }
  const entry = { id: "local", kind: "local" as const, label: "", url: "ws://127.0.0.1:3737/ws" };
  const store = new HostStore("local", () => entry, new FakeLink(new FakeTransport(data)));
  return coreFromStores({ stores: [store], sidebar: new SidebarPrefs(), fixture: true });
}

/**
 * The local fixture plus a session that never ran: its row says Idle, but there is no execution
 * boundary for Mark as done (the host would refuse it).
 */
function neverRunCore(): Core {
  const data = buildFixture();
  const template = data.sessions.find((session) => session.id === fixtureIds.idle)!;
  const at = template.time.updated;
  const neverRun: SessionInfo = { ...template, id: "ses_fx_never_run", title: "Never run", time: { created: at, updated: at } };
  // No finished execution: no outcome, and no time.idle (OpenCode writes both with the turn).
  delete neverRun.outcome;
  data.sessions.push(neverRun);
  const entry = { id: "local", kind: "local" as const, label: "", url: "ws://127.0.0.1:3737/ws" };
  const store = new HostStore("local", () => entry, new FakeLink(new FakeTransport(data)));
  return coreFromStores({ stores: [store], sidebar: new SidebarPrefs(), fixture: true });
}

/** A local host over `data`. */
function snapshotCore(data: FixtureSnapshot): Core {
  const entry = { id: "local", kind: "local" as const, label: "", url: "ws://127.0.0.1:3737/ws" };
  const store = new HostStore("local", () => entry, new FakeLink(new FakeTransport(data)));
  return coreFromStores({ stores: [store], sidebar: new SidebarPrefs(), fixture: true });
}

/** 500+ sessions; a host event adds one more (the list keeps the reader's place). */
function largeCore(): Core {
  const transport = new FakeTransport(buildLargeFixture());
  const entry = { id: "local", kind: "local" as const, label: "", url: "ws://127.0.0.1:3737/ws" };
  const store = new HostStore("local", () => entry, new FakeLink(transport));
  host.on("dev.sidebar.insert", (payload) => {
    const input = payload as { directory: string; title?: string };
    void transport.call({ method: "POST", path: "/api/session", body: { location: { directory: input.directory }, title: input.title } });
  });
  return coreFromStores({ stores: [store], sidebar: new SidebarPrefs(), fixture: true });
}

function scenarioCore(scenario: string | null, daemonVersion: string | null = null): Core {
  if (scenario === "project-colour") return projectColourCore();
  if (scenario === "many") return manyCore();
  if (scenario === "never-run") return neverRunCore();
  if (scenario === "many-running") return manyCore(true);
  if (scenario === "many-pinned") return manyCore(false, true);
  if (scenario === "large") return largeCore();
  if (scenario === "links") return snapshotCore(buildLinksFixture());
  if (scenario === "links-300") return snapshotCore(buildLinks300Fixture());
  if (scenario === "loading") return createFixtureCore({ latencyMs: 600_000, offlineHost: false });
  if (scenario === "empty") return emptyCore();
  if (scenario === "outdated-remote") return outdatedRemoteCore("live");
  if (scenario === "outdated-remote-child") return outdatedRemoteCore("archived-child");
  if (scenario === "outdated-remote-archived") return outdatedRemoteCore("archived-root");
  // "no-pins": a refused marks snapshot leaves Pin unavailable (and Done unsupported); an older daemon version can pair with it.
  if (scenario === "no-pins")
    return createFixtureCore({ marksSnapshotError: new Error("Session marks are unavailable"), ...(daemonVersion ? { refusedDaemonVersion: daemonVersion } : {}) });
  // "outdated": the daemon runs another release than the app, so the sidebar shows its callout.
  const core = createFixtureCore(scenario === "outdated" || daemonVersion ? { refusedDaemonVersion: daemonVersion ?? "0.0.18" } : {});
  if (scenario === "sync-error") {
    const transport = fixtureTransport(core);
    transport.call = async () => {
      throw new Error("Fixture read failed");
    };
    void core.host("local")?.sync().catch(() => {});
  }
  return core;
}

registerSidebarFeature();
registerAddProjectFeature();
registerUsageFeature();
registerPaletteFeature();

function showDevCallouts() {
  showSidebarCallout({
    id: "dev-desktop",
    dismissalKey: "dev-desktop",
    title: "Desktop update ready",
    description: ["Restart to finish updating."],
    actions: [{ label: "Restart", variant: "primary", onPress: () => {} }, { label: "Later", onPress: () => {} }],
    priority: 1,
    testID: "dev-desktop-callout",
  });
  showSidebarCallout({
    id: "dev-native",
    title: "Host out of date",
    description: "Update the host to use every feature.",
    native: true,
    dismissible: false,
    testID: "dev-native-callout",
  });
}
/**
 * Remove worktree: the local host's worktree writes go to Storage "@hoorse:dev/sidebar-calls"; with Storage
 * "@hoorse:dev/sidebar-worktree-dirty" = "true" the fixture's worktree holds changes, so removing it needs force.
 * "@hoorse:dev/sidebar-worktree-risk" (JSON) says what else removing it would lose: `commits` on no branch (null:
 * they cannot be read), `branchError` when keeping them fails, and `elsewhere`, which moves its running subagent to
 * another folder under the worktree's own session.
 */
function recordWorktreeCalls(core: Core, dirty: boolean, risk: { commits?: number | null; branchError?: string; elsewhere?: boolean }) {
  let transport: FakeTransport;
  try {
    transport = fixtureTransport(core);
  } catch {
    return;
  }
  if (dirty) transport.dirtyWorktrees.add(FOLDERS.auroraWorktree);
  if (risk.commits !== undefined) transport.git.unreachable.set(FOLDERS.auroraWorktree, risk.commits);
  if (risk.elsewhere) {
    const child = transport.data.sessions.find((session) => session.id === "ses_fx_child_running")!;
    Object.assign(child, { parentID: "ses_fx_worktree", location: { directory: FOLDERS.aurora } });
  }
  const log: unknown[] = [];
  const record = (entry: unknown) => {
    log.push(entry);
    void Storage.setItem(CALLS_KEY, JSON.stringify(log));
  };
  transport.addRoute((call) => {
    if (call.path !== "/api/worktree" || call.method === "GET") return undefined;
    record({ method: call.method, path: call.path, body: call.body });
    return undefined;
  });
  const checkout = transport.git.checkoutBranch.bind(transport.git);
  transport.git.checkoutBranch = (directory, input) => {
    record({ method: "BRANCH", path: directory, body: input });
    return risk.branchError ? { error: risk.branchError } : checkout(directory, input);
  };
}
void Promise.all([Storage.getItem(SCENARIO_KEY), Storage.getItem(OPENDESIGN_KEY), Storage.getItem(DAEMON_VERSION_KEY), Storage.getItem(OPENCODE_KEY), Storage.getItem(WORKTREE_DIRTY_KEY), Storage.getItem(WORKTREE_RISK_KEY)].map((read) => read.catch(() => null)))
  .then(([scenario, opendesign, daemonVersion, opencode, worktreeDirty, worktreeRisk]) => {
    const core = scenarioCore(scenario, daemonVersion);
    recordWorktreeCalls(core, worktreeDirty === "true", JSON.parse(worktreeRisk ?? "{}"));
    host.on("dev.sidebar.daemon-version", (payload) => {
      const input = payload as { version?: string; hostId?: string };
      if (input.version) fixtureLink(core, input.hostId ?? "local").refuse(input.version);
    });
    // `app.host.send("dev.sidebar.branch", { directory, branch })`: the folder's repository changes branch, and the
    // daemon says so with vcs.branch.updated (`event: false` changes it without telling anyone).
    // Test/screenshot gates: `app.host.send("dev.sidebar.hold-rpc", { method, fail? })` holds
    // the next plugin RPC of that name until `dev.sidebar.release-rpc`, refusing with `fail` when given.
    const held = new Map<string, () => void>();
    host.on("dev.sidebar.hold-rpc", (payload) => {
      const input = payload as { method?: string; fail?: string };
      if (!input.method) return;
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      held.set(input.method, release);
      let armed = true;
      fixtureTransport(core).addRpcHandler(async (method) => {
        if (!armed || method !== input.method) return undefined;
        armed = false;
        await gate;
        if (input.fail) throw new FakeCallError(500, { message: input.fail });
        return undefined;
      });
    });
    host.on("dev.sidebar.release-rpc", (payload) => {
      const input = payload as { method?: string };
      if (!input.method) return;
      const release = held.get(input.method);
      if (!release) return;
      held.delete(input.method);
      release();
    });
    // `app.host.send("dev.sidebar.diff-refusal", { directory, message })`: the folder's diff reads answer 503 with
    // `message` (no message: they answer again).
    // `app.host.send("dev.sidebar.fail-call", { call: "PATCH /api/…", message })`: the local host's calls to that route
    // fail with `message` (no message: they answer again).
    // `app.host.send("dev.sidebar.work", { sessionID, links: [[number, kind, title], …] })`: the session's Work record
    // changes to those links, as the plugin's write announces it (session.metadata.updated).
    host.on("dev.sidebar.work", (payload) => {
      const input = payload as { sessionID: string; links: [number, "issue" | "pr", string][] };
      const transport = fixtureTransport(core);
      const session = transport.sessions.get(input.sessionID);
      if (!session) return;
      const metadata = { ...session.metadata, "opencode-improved.work": workRecord(input.sessionID, input.links) };
      transport.emit("session.metadata.updated", { sessionID: input.sessionID, metadata });
    });
    host.on("dev.sidebar.fail-call", (payload) => {
      const input = payload as { call: string; message?: string };
      const failures = fixtureTransport(core).failures;
      if (input.message) failures.set(input.call, new Error(input.message));
      else failures.delete(input.call);
    });
    host.on("dev.sidebar.diff-refusal", (payload) => {
      const input = payload as { directory: string; message?: string };
      fixtureTransport(core).git.repo(input.directory).diffRefusal = input.message;
    });
    host.on("dev.sidebar.branch", (payload) => {
      const input = payload as { directory: string; branch: string; event?: boolean };
      const transport = fixtureTransport(core);
      transport.git.repo(input.directory).branch.current = input.branch;
      if (input.event !== false) transport.emit("vcs.branch.updated", {}, { location: { directory: input.directory } });
    });
    // `app.host.send("dev.sidebar.agent-worktree-session", { title })`: an agent's worktree of Aurora, made with OpenCode's
    // worktree.create (the fake, like OpenCode 2.6.4, leaves the project's sandboxes alone), then a session in it.
    host.on("dev.sidebar.agent-worktree-session", (payload) => {
      const input = payload as { title: string };
      const local = core.host("local");
      if (!local) return;
      const directory = fixtureTransport(core).createWorktree("prj_aurora", "row-check");
      void local.createSession({ directory, title: input.title });
    });
    // `app.host.send("dev.sidebar.finish-running", null)`: the fixture's running subagent finishes (as the host
    // reports a finished turn), so archiving its parent has no running work to stop.
    host.on("dev.sidebar.finish-running", () => {
      const transport = fixtureTransport(core);
      const info = transport.sessions.get(fixtureIds.childRunning);
      if (info) transport.emit("session.execution.succeeded", { sessionID: fixtureIds.childRunning }, { location: info.location });
    });
    withExtFixtures(core);
    // Storage "@hoorse:dev/sidebar-opendesign": "quota" has the daemon answer an OpenDesign quota.
    if (opendesign === "quota") extFixture(core).daemon.opendesign = { kind: "quota", quota: fixtureOpenDesignQuota() };
    // "noreading": a quota whose weekly window has no reading (no limit), so its percent is null.
    if (opendesign === "noreading") {
      const quota = fixtureOpenDesignQuota();
      extFixture(core).daemon.opendesign = {
        kind: "quota",
        quota: { ...quota, windows: quota.windows.map((window) => (window.durationSeconds === 604800 ? { ...window, used: 0, limit: 0, remaining: 0 } : window)) },
      };
    }
    // Storage "@hoorse:dev/sidebar-opencode": "go" has OpenCode answer a Go reading (off by default).
    if (opencode === "go") fixtureTransport(core).openCodeUsageLimits = fixtureOpenCodeLimits();
    if (scenario === "callouts") showDevCallouts();
    mount(() => <HoorseApp core={core} />);
  });