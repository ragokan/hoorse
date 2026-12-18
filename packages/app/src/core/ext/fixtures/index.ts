// Fixtures for the ext modules, composed over the core fixtures without changing them:
// `withExtFixtures(core)` answers the ext routes (config, MCP, accounts/usage, automations,
// project writes) in front of each fixture host's FakeTransport, and registers a fake daemon
// (machine, cc-proxy, OpenCode service, daemon status, problem logs) for `extDaemon(host)`.
//
//   const core = createFixtureCore();
//   const ext = withExtFixtures(core).get("local")!;
//   ext.emit("rpc.opencode-improved.config.changed");   // a config change elsewhere
//
// The ext answers go in through FakeTransport's extension points (`addRpcHandler`, `addRoute`):
// unknown routes still reach the core fixture, and every call stays in `transport.calls`.
import { createHash } from "crypto";
import type { AutomationInfo, McpServer } from "@opencode/client";
import { signal, type Signal } from "nsh";
import type { CcProxyCheck, CcProxyQuota } from "@hoorse/protocol/cc-proxy";
import type { MachineEntry, MachineSnapshot, MachineSort } from "@hoorse/protocol/machine";
import type { ProblemEntry } from "@hoorse/protocol/problem-log";
import { OpenDesignQuotaSchema, type OpenDesignQuota } from "@hoorse/protocol/opendesign";
import type { Core } from "../../core";
import { FakeCallError, FakeLink, FakeTransport, FIXTURE_CONTROL, FIXTURE_HOME, FOLDERS } from "../../fixtures";
import type { HostStore } from "../../stores/host-store";
import type { OpenCodeCall, OpenCodeCallResult } from "../../transport";
import type { Project } from "../../types";
import { setExtDaemon, type DaemonStatus, type ExtDaemon, type HostLogsListing, type OpenDesignUsageReply, type RemoteMachineSnapshotReply } from "../daemon";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

function json(data: unknown, status = 200): OpenCodeCallResult {
  return { status, headers: { "content-type": "application/json" }, body: { encoding: "json", data } };
}
function empty(): OpenCodeCallResult {
  return { status: 204, headers: {}, body: { encoding: "empty" } };
}
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** A host's OpenCode Go reading for the dev entries (rolling 23%, weekly 41% at the 2026-12-08 clock). */
export function fixtureOpenCodeLimits() {
  const rollingResetsAt = Date.parse("2026-12-08T17:57:39.000Z");
  const weeklyResetsAt = Date.parse("2026-12-15T12:57:39.000Z");
  return {
    workspace: { id: "wrk_fixture", name: "Fixture", usageURL: "https://console.example/usage" },
    budgets: [],
    go: {
      rolling: { percent: 23, limited: false, resetsAt: rollingResetsAt },
      weekly: { percent: 41, limited: false, resetsAt: weeklyResetsAt },
      monthly: { percent: 68, limited: false, resetsAt: Date.parse("2027-01-08T17:57:39.000Z") },
    },
  };
}
/** A host's OpenDesign coding-plan reading (`usage.opendesign.get`): the 5-hour and 7-day windows in credits. */
export function fixtureOpenDesignQuota(): OpenDesignQuota {
  return OpenDesignQuotaSchema.assert({
    plan: "go",
    observedAt: Date.parse("2026-12-08T13:30:00.000Z"),
    stale: false,
    windows: [
      { durationSeconds: 18000, used: 3379, limit: 50000, remaining: 46621, resetsAt: Date.parse("2026-12-08T17:57:39.000Z") },
      { durationSeconds: 604800, used: 3379, limit: 150000, remaining: 146621, resetsAt: Date.parse("2026-12-15T12:57:39.000Z") },
    ],
  });
}

/** A plugin policy refusal as the plugin answers it (`{ message, data: { code } }`). */
export class FixtureRefusal extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 409,
  ) {
    super(message);
  }
}

type Effective = { value: any; source: string; editable: boolean; displayName?: string };
export interface FixtureConfig {
  path: string;
  revision: string;
  model: Effective | null;
  defaultAgent: Effective | null;
  agents: Record<string, Effective>;
  mcp: Record<string, Effective>;
}

export function fixtureConfig(): FixtureConfig {
  return {
    path: `${FIXTURE_HOME}/.config/opencode/opencode.json`,
    revision: "rev_1",
    model: { value: "anthropic/claude-sonnet-5-5#high", source: "host", editable: true },
    defaultAgent: { value: "build", source: "host", editable: true },
    agents: {
      reviewer: {
        value: { description: "Reviews diffs before merge", model: "anthropic/claude-opus-5-5#high", requestHeaders: [] },
        source: "host",
        editable: true,
      },
      legacy: { value: { description: "Old helper", disabled: true, requestHeaders: [] }, source: "host", editable: true },
    },
    mcp: {
      github: {
        value: { type: "remote", url: "https://api.githubcopilot.com/mcp/" },
        source: "host",
        editable: true,
        displayName: "GitHub",
      },
      docs: { value: { type: "local", command: ["bunx", "docs-mcp"] }, source: "host", editable: true, displayName: "Docs" },
      sentry: {
        value: { type: "remote", url: "http://127.0.0.1:8123/mcp", disabled: true },
        source: `${FOLDERS.aurora}/opencode.json`,
        editable: false,
      },
    },
  };
}

export function fixtureAutomations(now: number): AutomationInfo[] {
  return [
    {
      id: "aut_fx_standup",
      name: "Morning standup notes",
      projectID: "prj_aurora",
      sessionID: "ses_fx_working",
      directory: FOLDERS.aurora,
      trigger: { type: "cron", cron: "0 9 * * 1-5", tz: "UTC" },
      tz: "UTC",
      action: { type: "prompt", prompt: "Summarize yesterday's commits", to: { session: "ses_fx_working" } },
      status: "active",
      nextDueAt: now + 5 * HOUR,
      runCount: 12,
      lastRunAt: now - 19 * HOUR,
      lastOutcome: "fired",
      time: { created: now - 20 * DAY, updated: now - 19 * HOUR },
    },
    {
      id: "aut_fx_deps",
      name: "Check dependency updates",
      projectID: "prj_harbor",
      directory: FOLDERS.harbor,
      trigger: { type: "every", every: "6 hours" },
      tz: "UTC",
      action: { type: "code", code: "await tools.shell({ command: 'bun outdated' })" },
      timeout: "5 minutes",
      status: "paused",
      runCount: 3,
      lastRunAt: now - 2 * DAY,
      lastOutcome: "skipped",
      time: { created: now - 9 * DAY, updated: now - 2 * DAY },
    },
    {
      id: "aut_fx_release",
      name: "Cut the release branch",
      projectID: "prj_aurora",
      sessionID: "ses_fx_working",
      directory: FOLDERS.aurora,
      trigger: { type: "at", at: new Date(now - 3 * DAY).toISOString() },
      tz: "UTC",
      action: { type: "prompt", prompt: "Create release/1.4", to: { subagent: "general" } },
      status: "done",
      runCount: 1,
      lastRunAt: now - 3 * DAY,
      lastOutcome: "fired",
      lastOutput: "Started subagent ses_aut_fx_release_1",
      time: { created: now - 4 * DAY, updated: now - 3 * DAY },
    },
  ];
}

const ICON_KEYS = ["a".repeat(64), "b".repeat(64), "c".repeat(64)];
/** A 1×1 transparent PNG. */
export const FIXTURE_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

export function fixtureMachineSnapshot(sort: MachineSort): MachineSnapshot {
  const groups = [
    { id: "g_code", name: "Code", iconKey: ICON_KEYS[0]!, processCount: 14, cpu: 12.5, memory: 2_400_000_000, processes: [{ pid: 501, name: "Code Helper", cpu: 6.1, memory: 900_000_000 }] },
    { id: "g_opencode", name: "opencode", iconKey: ICON_KEYS[1]!, processCount: 3, cpu: 31.2, memory: 1_100_000_000, processes: [{ pid: 777, name: "opencode", cpu: 30.9, memory: 1_000_000_000 }] },
    { id: "g_safari", name: "Safari", iconKey: ICON_KEYS[2]!, processCount: 9, cpu: 2.4, memory: 3_200_000_000, processes: [{ pid: 612, name: "Safari", cpu: 1.2, memory: 800_000_000 }] },
    { id: "g_daemon", name: "hoorse", iconKey: null, processCount: 1, cpu: 0.8, memory: 180_000_000, processes: [{ pid: 4242, name: "node", cpu: 0.8, memory: 180_000_000 }] },
  ];
  groups.sort((a, b) => (sort === "cpu" ? (b.cpu ?? 0) - (a.cpu ?? 0) : b.memory - a.memory));
  return {
    model: "MacBook Pro (M4 Max)",
    cores: 16,
    uptime: 3 * 86_400 + 4 * 3_600,
    cpu: { total: 18.4, user: 12.1, system: 6.3, load: [3.2, 2.8, 2.5] },
    memory: { used: 41_000_000_000, total: 64_000_000_000, wired: 6_000_000_000, compressed: 2_000_000_000 },
    disk: { used: 620_000_000_000, total: 1_000_000_000_000, free: 380_000_000_000 },
    swap: { used: 0, total: 0 },
    groups,
    other: { processCount: 412, cpu: 4.1, memory: 9_000_000_000, groupCount: 61 },
  };
}

/** A Mac's ID as `machine.list` gives it (32 hex digits, a hash of its hardware UUID): here, of `seed`. */
export function fixtureMachineId(seed: string): string {
  return createHash("sha256").update(seed).digest("hex").slice(0, 32);
}

export function fixtureCcProxyQuota(now: number): CcProxyQuota {
  const iso = (ms: number) => new Date(ms).toISOString();
  const window = (key: string, utilization: number, resetIn: number) => ({
    key,
    utilization,
    resetAt: iso(now + resetIn),
    status: "allowed",
    observedAt: iso(now - MIN),
    source: "header" as const,
    fresh: true,
    threshold: 0.9,
  });
  const account = (id: string, label: string, five: number, week: number) => ({
    id,
    label,
    email: `${id}@example.com`,
    plan: "max",
    accountUuid: `uuid_${id}`,
    enabled: true,
    state: "ok" as const,
    reason: null,
    eligible: true,
    windows: [window("5h", five, 2 * HOUR), window("7d", week, 4 * DAY)],
    cooldowns: [],
    activeSessions: 1,
  });
  return {
    at: iso(now),
    accounts: [account("claude_a", "Claude A", 0.35, 0.52), account("claude_b", "Claude B", 0.71, 0.44)],
    pool: { accounts: 2, eligible: 2, activeSessions: 2, nextResetAt: iso(now + 2 * HOUR) },
  };
}

function problem(id: string, level: "warn" | "error", message: string, at: number, count = 1): ProblemEntry {
  const iso = new Date(at).toISOString();
  return {
    id,
    level,
    source: "daemon",
    message,
    stack: null,
    count,
    firstSeenAt: new Date(at - (count - 1) * HOUR).toISOString(),
    lastSeenAt: iso,
    contexts: [{ at: iso, fields: { component: "fixture" } }],
  };
}

/** A daemon's listing: its own log, and `clients` always empty (it keeps no client logs). */
export function fixtureLogs(now: number): HostLogsListing {
  const view = (entries: ProblemEntry[]) => ({ entries, refused: 0, bytes: 2_048 * entries.length, maxBytes: 1_048_576 });
  return {
    daemon: view([
      problem("prb_daemon_1", "error", "OpenCode exited with code 1", now - 3 * HOUR, 2),
      problem("prb_daemon_2", "warn", "Relay reconnect took 12 s", now - 30 * MIN),
    ]),
    clients: [],
  };
}

/** The fake daemon side of a fixture host. */
export class FakeExtDaemon implements ExtDaemon {
  readonly grants: Signal<readonly string[]> = signal<readonly string[]>([
    "session.read",
    "session.write",
    "files.read",
    "daemon.manage",
    "automation.manage",
  ]);
  machineCalls = 0;
  iconCalls = 0;
  /** Set to make machine reads answer unsupported (not a Mac) or fail. */
  machineMode: "live" | "unsupported" | "error" = "live";
  /** `machine.list`: this host's own Mac and those it reads over SSH, or "error" (the list read fails). */
  machines: MachineEntry[] | "error";
  listCalls = 0;
  /** Milliseconds machine.list waits before answering (a pending list); 0 answers at once. */
  listDelayMs = 0;
  /** `machine.remote.snapshot` answers by destination; one not listed is refused as the daemon refuses it. */
  readonly remoteMachines = new Map<string, RemoteMachineSnapshotReply>();
  /** The destinations `machine.remote.snapshot` was asked for, in order. */
  readonly remoteCalls: string[] = [];
  /**
   * `usage.opendesign.get` answers: `{ kind: "quota", quota }` (null: no OpenDesign account on the host)
   * or `"error"` (the read fails, a refusal included, as the live boundary throws it).
   */
  opendesign: OpenDesignUsageReply | "error";
  /** The plugin's cc-proxy pool (`ccproxy.quota.get`, answered by the ext's RPC handler). */
  quota: CcProxyQuota;
  /** Set to make `ccproxy.quota.get` refuse with this code (`unavailable`: cc-proxy not running). */
  quotaError: { code: string; message: string } | null = null;
  logs: HostLogsListing;
  pid = 4242;

  constructor(
    private readonly link: FakeLink,
    readonly serverId: string,
    private readonly clientIdValue: string,
    now: number,
  ) {
    this.quota = fixtureCcProxyQuota(now);
    this.opendesign = { kind: "quota", quota: null };
    this.logs = fixtureLogs(now);
    this.machines = [{ id: fixtureMachineId(serverId), name: `${serverId}.local`, remote: null }];
  }

  connected() {
    return this.link.status() === "online";
  }
  permissions() {
    return this.grants();
  }
  clientId() {
    return this.clientIdValue;
  }
  private online() {
    if (!this.connected()) throw Object.assign(new Error("Host is not connected"), { code: "not_connected" });
  }

  async getMachineSnapshot(sort: MachineSort) {
    this.online();
    this.machineCalls++;
    if (this.machineMode === "error") throw new Error("machine snapshot failed");
    return { kind: "snapshot" as const, snapshot: this.machineMode === "unsupported" ? null : fixtureMachineSnapshot(sort) };
  }
  async listMachines() {
    this.online();
    this.listCalls++;
    if (this.listDelayMs > 0) await new Promise<void>((done) => setTimeout(done, this.listDelayMs));
    if (this.machines === "error") throw new Error("machine list failed");
    return { kind: "machines" as const, machines: this.machines.map((entry) => ({ ...entry })) };
  }
  async getRemoteMachineSnapshot(remote: string, _sort: MachineSort): Promise<RemoteMachineSnapshotReply> {
    this.online();
    this.remoteCalls.push(remote);
    const answer = this.remoteMachines.get(remote);
    if (!answer) throw Object.assign(new Error(`${remote} is not in this host's machines`), { code: "invalid_request" });
    return { snapshot: answer.snapshot ? clone(answer.snapshot) : null, reason: answer.reason };
  }
  /** `usage.opendesign.get`: the daemon's own reading, or its refusals. */
  openDesignReads = 0;
  openDesignRefreshes = 0;
  async getOpenDesignUsage(options?: { refresh?: boolean }): Promise<OpenDesignUsageReply> {
    this.online();
    this.openDesignReads++;
    if (options?.refresh) this.openDesignRefreshes++;
    if (this.opendesign === "error") throw new Error("OpenDesign quota read failed");
    return clone(this.opendesign);
  }
  async getMachineIcon(_key: string) {
    this.online();
    this.iconCalls++;
    return { png: FIXTURE_PNG };
  }

  /** `ccproxy.quota.get` reads (through the plugin). */
  quotaReads = 0;
  /** The plugin's `ccproxy.quota.get`. */
  ccProxyQuota(): CcProxyQuota {
    this.quotaReads++;
    if (this.quotaError) throw new FixtureRefusal(this.quotaError.code, this.quotaError.message, 503);
    return clone(this.quota);
  }
  /** The plugin's `ccproxy.accounts.check`. */
  checkCcProxyAccount(accountID: string): CcProxyCheck {
    const account = this.quota.accounts.find((entry) => entry.id === accountID) ?? null;
    return {
      accountId: accountID,
      ok: account !== null,
      steps: [{ step: "token", ok: account !== null, detail: account ? "valid" : "unknown account" }],
      account,
    };
  }

  async getDaemonStatus(): Promise<DaemonStatus> {
    this.online();
    return {
      serverId: this.serverId,
      version: "0.8.20",
      pid: this.pid,
      nodePath: "/usr/local/bin/node",
      startedAt: new Date(Date.now() - 2 * HOUR).toISOString(),
      listen: "127.0.0.1:3737",
      passwordRequired: false,
      addresses: [{ address: "192.168.0.20", port: 3737, kind: "lan", interface: "en0" }],
    };
  }
  async restartServer(_reason?: string) {
    this.online();
    this.pid++;
    return {};
  }

  async listDaemonLogs() {
    this.online();
    return clone(this.logs);
  }
  async deleteDaemonLogs(input: { log: { kind: "daemon" } | { kind: "client"; clientId: string }; ids: string[] }) {
    this.online();
    const ids = new Set(input.ids);
    // A daemon names nothing with a client log; it answers the delete.
    if (input.log.kind === "daemon") this.logs.daemon.entries = this.logs.daemon.entries.filter((entry) => !ids.has(entry.id));
    return input.ids;
  }
  async clearDaemonLogs(input?: { log?: { kind: "daemon" } | { kind: "client"; clientId: string } }) {
    this.online();
    const log = input?.log;
    if (!log || log.kind === "daemon") this.logs.daemon.entries = [];
  }
}

/** The ext side of one fixture host: its state, routes and fake daemon. */
export class ExtFixtureHost {
  config: FixtureConfig = fixtureConfig();
  /** Per folder: server → project setting. */
  readonly mcpOverrides = new Map<string, Record<string, boolean>>();
  readonly mcpRevisions = new Map<string, number>();
  readonly mcpConnections: Record<string, McpServer["status"]> = {
    github: { status: "connected" },
    docs: { status: "failed", error: "MCP error -32000: Connection closed" },
    sentry: { status: "failed", error: "ECONNREFUSED: Unable to connect. Is the computer able to access the url?" },
  };
  automations: AutomationInfo[];
  hidden: { projectIDs: string[]; rev: number } = { projectIDs: [], rev: 1 };
  /** Presentation edits (`PATCH /api/project/{id}`) over the transport's projects. */
  readonly projectEdits = new Map<string, { name?: string; icon?: Record<string, string> }>();
  /** When each project update happened, so the newest edit wins across hosts like OpenCode's `time.updated`. */
  readonly projectUpdated = new Map<string, number>();
  /** Makes the project update refuse for these project ids, or all when true. */
  refuseProjectUpdate: boolean | ((projectID: string) => boolean) = false;
  /** A refusal text for every `mcp.folder.reconnect`; null reconnects. */
  refuseMcpReconnect: string | null = null;
  /** Delays project update answers (for in-flight UI tests). */
  projectUpdateDelayMs = 0;
  readonly daemon: FakeExtDaemon;
  private configRevision = 1;

  constructor(
    readonly host: HostStore,
    readonly transport: FakeTransport,
    link: FakeLink,
    readonly now: number,
  ) {
    this.automations = fixtureAutomations(now);
    this.daemon = new FakeExtDaemon(link, transport.serverId, `cid_fixture_${host.id}`, now);
  }

  /** Emits an event on the host's stream. */
  /** opencode-improved relays a cc-proxy event: the pool is stale. */
  emitCcProxy() {
    this.emit("rpc.opencode-improved.ccproxy.event", { type: "account", accountId: "claude_a", state: "ok", reason: "probe", at: Date.now() });
  }

  emit(type: string, data: Record<string, unknown> = {}) {
    this.transport.emit(type, data);
  }

  private bumpConfig() {
    this.config.revision = `rev_${++this.configRevision}`;
    this.emit("rpc.opencode-improved.config.changed");
  }

  /** Applies `config.write` edits the way the plugin's writer merges them. */
  private writeConfig(input: { expectedRevision?: string; edits?: Record<string, any>[] }) {
    if (input.expectedRevision !== this.config.revision)
      throw new FixtureRefusal("stale_revision", "The config changed since it was read.");
    for (const edit of input.edits ?? []) {
      switch (edit.op) {
        case "mcp.set": {
          const current = this.config.mcp[edit.name] ?? { value: {}, source: "host", editable: true };
          const server = { ...(edit.server as Record<string, any>) };
          for (const [key, value] of Object.entries(server))
            if (value && typeof value === "object" && (value as { keep?: unknown }).keep === true) delete server[key];
          current.value = { ...current.value, ...server };
          if (typeof edit.displayName === "string") current.displayName = edit.displayName;
          this.config.mcp[edit.name] = current;
          break;
        }
        case "mcp.remove":
          delete this.config.mcp[edit.name];
          break;
        default:
          throw new FixtureRefusal("invalid_edit", `Unknown edit ${String(edit.op)}`, 400);
      }
    }
    this.bumpConfig();
    return { applied: "now" };
  }

  /** `mcp.folder.get` for a folder. */
  mcpPolicy(directory: string) {
    const overrides = this.mcpOverrides.get(directory) ?? {};
    const control = directory === FIXTURE_CONTROL;
    const servers = Object.fromEntries(
      Object.entries(this.config.mcp).map(([name, entry]) => {
        const override = overrides[name];
        const enabled = override ?? entry.value.disabled !== true;
        return [
          name,
          {
            enabled,
            source: control ? "control" : override === undefined ? "default" : "folder",
            canSet: !control,
            canReset: override !== undefined,
            canReconnect: enabled,
            reason: null,
            connection: enabled ? (this.mcpConnections[name] ?? { status: "pending" }) : { status: "disabled" },
          },
        ];
      }),
    );
    return { directory, revision: `mcp_${this.mcpRevisions.get(directory) ?? 1}`, overrides, servers };
  }

  private setMcp(directory: string, input: { server: string; enabled?: boolean; expectedRevision: string }, reset: boolean) {
    if (input.expectedRevision !== this.mcpPolicy(directory).revision)
      throw new FixtureRefusal("revision_conflict", "The MCP selection changed.");
    const overrides = { ...(this.mcpOverrides.get(directory) ?? {}) };
    if (reset) delete overrides[input.server];
    else overrides[input.server] = input.enabled === true;
    this.mcpOverrides.set(directory, overrides);
    this.mcpRevisions.set(directory, (this.mcpRevisions.get(directory) ?? 1) + 1);
    this.emit("rpc.opencode-improved.mcp.changed", { directory });
    return this.mcpPolicy(directory);
  }

  /** Answers a plugin RPC it owns, else undefined. */
  rpc(method: string, input: any, directory: string | undefined): { output: unknown } | undefined {
    switch (method) {
      case "config.read": {
        const config = clone(this.config);
        // A folder sees definitions its own config adds; the fixture's folders add none.
        return { output: config };
      }
      case "config.write":
        return { output: this.writeConfig(input ?? {}) };
      case "mcp.folder.get":
        return { output: this.mcpPolicy(directory ?? FIXTURE_CONTROL) };
      case "mcp.folder.set":
        return { output: this.setMcp(directory ?? FIXTURE_CONTROL, input, false) };
      case "mcp.folder.reset":
        return { output: this.setMcp(directory ?? FIXTURE_CONTROL, input, true) };
      case "mcp.folder.reconnect":
        if (this.refuseMcpReconnect !== null) throw new Error(this.refuseMcpReconnect);
        this.mcpConnections[input.server] = { status: "connected" };
        this.emit("mcp.status.changed", { server: input.server });
        return { output: {} };
      // The Claude pool through the plugin; the core fixture's own pool (`FakeTransport.ccProxyQuota`) wins when set.
      case "ccproxy.quota.get":
        if (this.transport.ccProxyQuota !== null) return undefined;
        return { output: this.daemon.ccProxyQuota() };
      case "ccproxy.accounts.check":
        return { output: this.daemon.checkCcProxyAccount(String(input?.accountID ?? "")) };
      case "projects.hidden.list":
        return { output: clone(this.hidden) };
      case "projects.hide": {
        const ids = new Set(this.hidden.projectIDs);
        if (input?.hidden) ids.add(input.projectID);
        else ids.delete(input.projectID);
        this.hidden = { projectIDs: [...ids], rev: this.hidden.rev + 1 };
        return { output: clone(this.hidden) };
      }
    }
    return undefined;
  }

  /** Answers OpenCode's `PATCH /api/project/{id}` (a name and an icon), else undefined. */
  async project(call: OpenCodeCall): Promise<OpenCodeCallResult | undefined> {
    const match = call.method === "PATCH" ? /^\/api\/project\/([^/]+)$/.exec(call.path) : null;
    if (!match) return undefined;
    const projectID = decodeURIComponent(match[1]!);
    const input = (call.body ?? {}) as { name?: unknown; icon?: Record<string, string> };
    if (this.projectUpdateDelayMs > 0) await new Promise<void>((done) => setTimeout(done, this.projectUpdateDelayMs));
    if (this.refuseProjectUpdate === true || (typeof this.refuseProjectUpdate === "function" && this.refuseProjectUpdate(projectID))) {
      return json({ _tag: "ConflictError", message: "The host refused the project update." }, 409);
    }
    const edit = this.projectEdits.get(projectID) ?? {};
    if (typeof input.name === "string") edit.name = input.name;
    if (input.icon) edit.icon = { ...(edit.icon ?? {}), ...input.icon };
    const current = this.transport.data.projects.find((project) => project.id === projectID)?.time.updated ?? 0;
    this.projectUpdated.set(projectID, Math.max(Date.now(), current + 1, (this.projectUpdated.get(projectID) ?? 0) + 1));
    this.projectEdits.set(projectID, edit);
    this.emit("project.updated", { projectID });
    return json({ id: projectID });
  }

  /** Applies presentation edits to a projects list the transport answered. */
  editedProjects(projects: Project[]): Project[] {
    return projects.map((project) => {
      const edit = this.projectEdits.get(project.id);
      if (!edit) return project;
      const icon = { ...(project.icon ?? {}), ...(edit.icon ?? {}) } as Record<string, string>;
      for (const key of Object.keys(icon)) if (icon[key] === "") delete icon[key];
      return {
        ...project,
        ...(edit.name !== undefined ? { name: edit.name || undefined } : {}),
        icon: Object.keys(icon).length ? icon : undefined,
        time: { ...project.time, updated: Math.max(project.time.updated, this.projectUpdated.get(project.id) ?? 0) },
      } as Project;
    });
  }

  /** Answers a native automation route, else undefined. */
  automation(call: OpenCodeCall): OpenCodeCallResult | undefined {
    const base = "/api/experimental/automation";
    if (!call.path.startsWith(base)) return undefined;
    const rest = call.path.slice(base.length);
    const body = (call.body ?? {}) as Record<string, any>;
    if (!rest && call.method === "GET") {
      const sessionID = call.query?.sessionID;
      return json({ data: clone(this.automations.filter((entry) => !sessionID || entry.sessionID === sessionID)) });
    }
    const match = /^\/([^/]+)(?:\/(pause|resume))?$/.exec(rest);
    if (!match) return undefined;
    const automation = this.automations.find((entry) => entry.id === match[1]);
    if (!automation) return json({ name: "NotFoundError", data: { message: "Automation not found" } }, 404);
    if (call.method === "GET" && !match[2]) return json({ data: clone(automation) });
    if (call.method === "DELETE" && !match[2]) {
      this.automations = this.automations.filter((entry) => entry !== automation);
      return empty();
    }
    if (call.method === "POST" && match[2]) {
      automation.status = match[2] === "pause" ? "paused" : "active";
      automation.time.updated = Date.now();
      return json({ data: clone(automation) });
    }
    // An update changes only the fields it carries; `false` removes an expiry or timeout (a time, here, is an instant).
    if (call.method === "PATCH" && !match[2]) {
      if (body.name !== undefined) automation.name = body.name;
      if (body.trigger !== undefined) automation.trigger = body.trigger;
      if (body.action !== undefined) automation.action = body.action;
      if (body.expires === false) delete automation.expires;
      else if (body.expires !== undefined) automation.expires = Date.parse(body.expires);
      if (body.timeout === false) delete automation.timeout;
      else if (body.timeout !== undefined) automation.timeout = body.timeout;
      automation.time.updated = Date.now();
      return json({ data: clone(automation) });
    }
    return undefined;
  }
}

const installed = new WeakMap<HostStore, ExtFixtureHost>();

/**
 * Adds the ext fixtures to every fixture host of `core` (once per host); returns them by host id.
 * Call it right after `createFixtureCore`, before the ext modules read.
 */
export function withExtFixtures(core: Core, options: { now?: number } = {}): Map<string, ExtFixtureHost> {
  const now = options.now ?? Date.now();
  const hosts = new Map<string, ExtFixtureHost>();
  for (const host of core.hosts()) {
    if (!(host.transport instanceof FakeTransport) || !(host.link instanceof FakeLink)) continue;
    let fixture = installed.get(host);
    if (!fixture) {
      const transport = host.transport;
      const created = new ExtFixtureHost(host, transport, host.link, now);
      fixture = created;
      installed.set(host, created);
      setExtDaemon(host, created.daemon);
      // Plugin RPCs the ext owns; a policy refusal answers as the plugin does.
      transport.addRpcHandler(async (method, input, directory) => {
        try {
          return created.rpc(method, input, directory);
        } catch (error) {
          if (error instanceof FixtureRefusal)
            throw new FakeCallError(error.status, { _tag: "RpcError", message: error.message, data: { code: error.code } }, error.message);
          throw error;
        }
      });
      // Project edits show in the core fixture's `projects.list`; automations are ext routes.
      transport.addRoute(async (call, next) => {
        if (call.method === "POST" && call.path === "/api/rpc/opencode-improved/projects.list") {
          const result = await next();
          const data = result.body.encoding === "json" ? (result.body.data as { output: Project[] }) : null;
          return data ? json({ output: created.editedProjects(data.output) }) : result;
        }
        return (await created.project(call)) ?? created.automation(call);
      });
    }
    hosts.set(host.id, fixture);
  }
  return hosts;
}

/** The ext fixture of a host (after `withExtFixtures`). */
export function extFixture(core: Core, hostId = "local"): ExtFixtureHost {
  const host = core.host(hostId);
  const fixture = host && installed.get(host);
  if (!fixture) throw new Error(`${hostId} has no ext fixtures; call withExtFixtures(core) first.`);
  return fixture;
}
