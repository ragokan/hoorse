// A throwaway entry for the ext live smoke test (ext-smoke.test.tsx): connects to the local daemon
// through createCore and runs every ext module's read path once, reporting counts only.
// Read-only: lists and gets, never writes (no config.write, no usage refresh, no service actions).
import { effect, signal } from "nsh";
import { useCore } from "../../core";
import { SmokeLine, mountSmoke, smokeSkip } from "../../smoke/harness";
import type { HostStore } from "../../stores/host-store";
import { hostAutomations, isAutomationsDisabled } from "../automations/store";
import { hostConfig } from "../config";
import { extDaemon } from "../daemon";
import { hostOverview } from "../host-overview";
import { hostLogs } from "../logs/store";
import { MachineMonitor } from "../machine/store";
import { hostMcp } from "../mcp/store";
import { hostProjects } from "../projects/store";
import type { ExtResource, Retainable } from "../resource";
import { modelsSettings } from "../settings-catalog";
import { claudePool } from "../usage/store";

const TIMEOUT_MS = 25_000;
const STEP_MS = 15_000;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error)).replace(/\s+/g, "_").slice(0, 80);

/** Keeps `target` retained until every resource settles (ready or error), then releases it. */
async function settle(target: Retainable, resources: ExtResource<any>[]): Promise<void> {
  const release = target.retain();
  const start = Date.now();
  try {
    while (resources.some((resource) => resource.phase() !== "ready" && resource.phase() !== "error")) {
      if (Date.now() - start > STEP_MS) throw new Error("timed out");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const failed = resources.find((resource) => resource.phase() === "error");
    if (failed) throw failed.error();
  } finally {
    release();
  }
}

async function readAll(host: HostStore): Promise<string> {
  const fields: string[] = [`server=${host.link.serverInfo()?.serverId ?? "?"}`];
  const step = async (name: string, run: () => Promise<string>) => {
    try {
      fields.push(`${name}=${await run()}`);
    } catch (error) {
      fields.push(`${name}=error(${message(error)})`);
    }
  };
  await step("config", async () => {
    const config = await hostConfig(host).load();
    return `agents:${Object.keys(config.agents).length}/mcp:${Object.keys(config.mcp).length}`;
  });
  await step("models", async () => {
    const groups = await modelsSettings(host).load();
    return `${groups.length}/${groups.reduce((sum, group) => sum + group.models.length, 0)}`;
  });
  await step("mcp", async () => {
    const mcp = hostMcp(host);
    const config = await mcp.catalog.load();
    const project = host.projects().find((entry) => entry.canonical !== host.controlFolder());
    if (!project) return `${Object.keys(config.mcp).length}/folder:none`;
    const folder = mcp.folder(project.canonical);
    await settle(folder, [folder.policy.resource, folder.definitions.resource]);
    return `${Object.keys(config.mcp).length}/folder:${Object.keys(folder.policy.data()?.servers ?? {}).length}`;
  });
  await step("claude", async () => {
    const pool = claudePool(host);
    try {
      await settle(pool, [pool.quota]);
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      if (typeof code === "string") return `unavailable(${code})`;
      throw error;
    }
    return String(pool.quota.data()?.accounts.length ?? 0);
  });
  await step("automations", async () => {
    const list = hostAutomations(host).list();
    try {
      await settle(list, [list.resource]);
    } catch (error) {
      if (isAutomationsDisabled(error)) return "disabled";
      throw error;
    }
    return String(list.data()?.length ?? 0);
  });
  await step("machine", async () => {
    // The host's own Mac (machine.snapshot), as Machine reads it through the host's own route.
    const monitor = new MachineMonitor(`host:${host.id}`, [{ serverId: host.id, remote: null }], (id) =>
      id === host.id ? extDaemon(host) : null,
    );
    const stop = monitor.start({ poll: (read) => void read() });
    const start = Date.now();
    try {
      while (monitor.reading().kind === "loading" && Date.now() - start < STEP_MS)
        await new Promise((resolve) => setTimeout(resolve, 20));
      const reading = monitor.reading();
      return reading.kind === "live" ? `live:${reading.snapshot.groups.length}` : reading.kind;
    } finally {
      stop();
    }
  });
  await step("logs", async () => {
    const listing = await hostLogs(host).load();
    return `${listing.daemon.entries.length}`;
  });
  await step("daemon", async () => {
    const overview = hostOverview(host);
    await settle(overview, [overview.daemonStatus]);
    return `pid:${overview.daemonStatus.data()?.pid ?? "?"}`;
  });
  await step("service", async () => {
    const overview = hostOverview(host);
    const release = overview.retain();
    const start = Date.now();
    try {
      while (overview.opencode.state().phase === "loading" || overview.opencode.state().phase === "disconnected") {
        if (Date.now() - start > STEP_MS) throw new Error("timed out");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const service = overview.opencode.state();
      if (service.phase === "error") throw service.error;
      return service.phase === "ready" ? service.data?.version ?? "unavailable" : service.phase;
    } finally {
      release();
    }
  });
  await step("projects", async () => {
    const projects = hostProjects(host);
    const hidden = await projects.refreshHidden();
    return `${projects.visible().length}/hidden:${hidden.projectIDs.length}`;
  });
  return fields.join(" ");
}

function Report() {
  const core = useCore();
  const text = signal("connecting");
  const done = signal(false);
  const timer = setTimeout(() => {
    if (done()) return;
    const host = core.host("local");
    text.set(`EXT_SMOKE_SKIP timed out (${host?.link.status() ?? "no host"}/${host?.phase() ?? "-"})`);
    done.set(true);
  }, TIMEOUT_MS);
  let started = false;
  effect(() => {
    const host = core.host("local");
    const early = started && host ? null : smokeSkip("EXT_SMOKE", host);
    if (early !== null || !host) {
      text.set(early ?? "");
      return done.set(true);
    }
    if (started || host.phase() !== "ready") return;
    started = true;
    clearTimeout(timer);
    text.set("reading");
    void readAll(host).then((line) => {
      text.set(`EXT_SMOKE_OK ${line}`);
      done.set(true);
    });
  });
  return <SmokeLine done={done()} text={text()} />;
}

mountSmoke(Report);
