import {
  startOpenCode,
  type OpenCodeConfig,
  type OpenCodeOptions,
  type OpenCodeService,
} from "../../test-utils/opencode.js";
import { installTestOpenCode, testOpenCodeVersion } from "../../test-utils/opencode-binary.js";
import { startFakeModel, type ModelTurn } from "../../test-utils/opencode-model.js";
import { scriptedCall } from "./fixture-tools.js";
import { chmod, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { problemsPlugin } from "../../test-utils/fixtures.js";
import type { PermissionRuleset, SessionPromptInput } from "@opencode/client";

export interface FixtureOptions {
  /** Load `problemsPlugin` so the test can read the plugin's reported problems. */
  problems?: boolean;
  commands?: OpenCodeConfig["commands"];
  /** Run plain `serve` (registered by the harness) instead of `--service`. */
  plain?: OpenCodeOptions["plain"];
  idleTimeout?: string;
  /** Experimental depth limit; `null` leaves it unset, so OpenCode's default applies (2 since 2.6.0). */
  subagentDepth?: number | null;
  /** Keep OpenCode's native General and Explore; the fixture disables them unless set. */
  nativeAgents?: boolean;
  /** Extra Agents merged over the fixture's own, e.g. one without a configured model. */
  agents?: OpenCodeConfig["agents"];
  autoArchiveAfterMs?: number;
  automations?: boolean;
  fullCodeMode?: boolean;
  /** Turn on OpenCode's experimental `todowrite` tool (off by default). */
  todo?: boolean;
  shadowDiscovery?: boolean;
  gateLaunchValidation?: boolean;
  gateChildPrompt?: boolean;
  gateRootPrompt?: boolean;
  gateSynthetic?: "admission" | "wake";
  dropPeerWakeAck?: boolean;
  peerLookupFault?: "drop" | "hold";
  peerPromptSuffix?: string;
  gateWatchRegistration?: boolean;
  gateStatusContext?: boolean;
  gateStatusActive?: boolean;
  /** Expose a barrier for a specific inbox item in the source watcher's published snapshot. */
  waitForWatcherInbox?: boolean;
  /** Record the executor input after native schema repair, not the raw historical tool input. */
  recordSubagentInput?: boolean;
  workerPermissions?: PermissionRuleset;
  holdNativeAdmissionEvents?: boolean;
  /**
   * Make an archive's second interrupt find nothing running, as when it lands before native has
   * woken the parent with a cancelled child's notice: the wake then starts behind it.
   */
  skipSecondInterrupt?: boolean;
  archiveUpdateFault?: "before-second" | "after-second";
  /**
   * Extra process environment for the isolated OpenCode, e.g. a lower `BUN_CONFIG_MAX_HTTP_REQUESTS`
   * so a test can reach Bun's process-wide fetch limit with a handful of requests.
   */
  env?: Record<string, string>;
  /** Count the open native event subscriptions of the first Location's own-service client. */
  countEventSubscriptions?: boolean;
  /**
   * Record the process's shared event streams, which every Location's plugin copy uses, as
   * `[key prefix, subscribers]` pairs.
   */
  recordEventStreams?: boolean;
}

export type Fixture = Awaited<ReturnType<typeof prepareService>>;

function environment(options: FixtureOptions) {
  return options.env ?? {};
}

/** Setup code for the fetch-capacity tests: count own-service event streams. */
function capacityHooks(root: string, options: FixtureOptions) {
  const streams = !options.recordEventStreams
    ? ""
    : `
  if (!globalThis.__fixtureStreamTimer) {
    const { writeFileSync } = await import("node:fs");
    globalThis.__fixtureStreamTimer = setInterval(() => {
      const streams = sharedEventStreams().map(({ key, subscribers }) => [key.split(":", 2).join(":"), subscribers]);
      writeFileSync(${JSON.stringify(join(root, "event-streams.json"))}, JSON.stringify(streams));
    }, 100);
    globalThis.__fixtureStreamTimer.unref?.();
  }`;
  if (!options.countEventSubscriptions) return streams;
  return `${streams}
  if (!globalThis.__fixtureEventCount) {
    // Every Location runs setup; wrap the shared own-service client once per process.
    const client = await ownService();
    const subscribe = client.event.subscribe;
    const counts = (globalThis.__fixtureEventCount = { open: 0, max: 0 });
    const file = ${JSON.stringify(join(root, "event-subscriptions.json"))};
    const { writeFileSync } = await import("node:fs");
    const write = () => writeFileSync(file, JSON.stringify(counts));
    write();
    client.event.subscribe = (options) =>
      (async function* () {
        counts.open++;
        counts.max = Math.max(counts.max, counts.open);
        write();
        try {
          yield* subscribe(options);
        } finally {
          counts.open--;
          write();
        }
      })();
  }`;
}

function fixtureConfig(base: OpenCodeConfig, options: FixtureOptions): OpenCodeConfig {
  return {
    ...base,
    ...(options.commands ? { commands: options.commands } : {}),
    agents: {
      ...base.agents,
      ...(options.nativeAgents ? {} : { general: { disabled: true }, explore: { disabled: true } }),
      worker: {
        mode: "all",
        model: "hoorse-test/worker",
        ...(options.workerPermissions ? { permissions: options.workerPermissions } : {}),
      },
      relay: { mode: "all", model: "hoorse-test/relay" },
      ...options.agents,
    },
    permissions: [{ action: "*", resource: "*", effect: "allow" }],
    ...(options.automations === undefined ? {} : { automations: options.automations }),
    experimental: {
      ...(options.subagentDepth === null ? {} : { subagent_depth: options.subagentDepth ?? 8 }),
      ...(options.fullCodeMode ? { full_codemode: true } : {}),
      ...(options.todo ? { todo: true } : {}),
      location_idle_timeout: options.idleTimeout ?? "10 minutes",
    },
  };
}

// The harness owns managed startup/teardown; the override preserves only this
// fixture's temporary state across service restarts.
async function prepareService(options: FixtureOptions = {}) {
  const root = await mkdtemp(join(tmpdir(), "s8-service-"));
  const directory = join(root, "project");
  const plugin = join(root, "plugin");
  await mkdir(directory);
  await mkdir(plugin);
  await Bun.write(
    join(plugin, "index.ts"),
    `import nativePlugin, { setup } from ${JSON.stringify(resolve(import.meta.dir, "../index.ts"))};
import { ownService } from ${JSON.stringify(resolve(import.meta.dir, "../runtime/own-service.ts"))};
import { runtime } from ${JSON.stringify(resolve(import.meta.dir, "./runtime.ts"))};
import { sharedEventStreams } from ${JSON.stringify(resolve(import.meta.dir, "../runtime/event-hub.ts"))};
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
export default { ...nativePlugin, async setup(ctx) {
  if (${JSON.stringify(options.peerPromptSuffix ?? false)}) {
    await ctx.session.hook("prompt", async (event) => {
      if (event.prompt.text === "Apply the installed prompt hook")
        event.prompt.text += " " + ${JSON.stringify(options.peerPromptSuffix ?? "")};
    });
  }
  const rpc = ${JSON.stringify(Boolean(options.waitForWatcherInbox))} ? [{
    methods: { "fixture.watcher_inbox": { input: {type: "object", additionalProperties: true}, output: {} } },
    handlers: {
      async "fixture.watcher_inbox"({sessionID, inboxID}, {signal}) {
        const watcher = [...runtime.watchers.values()].find(({observation}) => observation.sessionIDs.has(sessionID));
        if (!watcher) throw new Error("Missing watcher for " + sessionID);
        const {observation} = watcher;
        while (!observation.closed) {
          const {latest, version} = observation;
          if (latest?.inbox?.some((item) => item.id === inboxID)) return {permissions: latest.permissions};
          await observation.changed(version, signal);
        }
        throw new Error("Watcher closed before publishing the invalidation snapshot");
      },
    },
  }] : [];
  if (${JSON.stringify(options.archiveUpdateFault ?? "")}) {
    const client = await ownService();
    const update = client.session.update;
    let archiveUpdates = 0;
    client.session.update = async (input, options) => {
      const fail = input.archived === true && ++archiveUpdates === 2;
      if (fail && ${JSON.stringify(options.archiveUpdateFault)} === "before-second") throw new Error("private archive fault");
      const result = await update(input, options);
      if (fail && ${JSON.stringify(options.archiveUpdateFault)} === "after-second") throw new Error("private archive fault");
      return result;
    };
  }
  if (${JSON.stringify(options.skipSecondInterrupt ?? false)}) {
    const client = await ownService();
    const interrupt = client.session.interrupt;
    let calls = 0;
    client.session.interrupt = async (...args) => {
      if (++calls === 2) return { interrupted: false };
      return interrupt(...args);
    };
  }
${capacityHooks(root, options)}  if (${JSON.stringify(options.holdNativeAdmissionEvents ?? false)}) {
    const client = await ownService();
    const subscribe = client.event.subscribe;
    client.event.subscribe = (options) => {
      if (options.types?.length !== 1 || options.types[0] !== "session.inbox.enqueued") return subscribe(options);
      return (async function* () {
        yield { type: "server.connected", data: {} };
        await new Promise<void>((resolve) => {
          if (options.signal?.aborted) resolve();
          else options.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
      })();
    };
  }
  if (${JSON.stringify(options.recordSubagentInput === true)}) {
    await ctx.tool.hook("execute.before", async (event) => {
      if (event.tool === "subagent")
        await writeFile(${JSON.stringify(join(root, "subagent-input.json"))}, JSON.stringify(event.input));
    });
  }
  if (${JSON.stringify(options.gateStatusActive === true)}) {
    const client = await ownService();
    const active = client.session.active;
    let gated = false;
    client.session.active = async (...args) => {
      const gate = await readFile(${JSON.stringify(join(root, "active-gate"))}, "utf8").catch((error) => { if (error.code !== "ENOENT") throw error; });
      if (gate && !gated) { gated = true; await fetch(gate); }
      return active(...args);
    };
  }
  if (${JSON.stringify(options.shadowDiscovery ?? false)}) {
    const state = ${JSON.stringify(join(root, "discovery-state"))};
    await mkdir(state + "/opencode", { recursive: true, mode: 0o700 });
    await copyFile(${JSON.stringify(join(root, "state/opencode/service.json"))}, state + "/opencode/service.json", constants.COPYFILE_EXCL).catch((error) => { if (error.code !== "EEXIST") throw error; });
    process.env.XDG_STATE_HOME = state;
  }
  if (${JSON.stringify(options.gateLaunchValidation ?? false)}) {
    const agent = ctx.agent;
    ctx = { ...ctx, agent: { ...agent, async list(...args) {
      const gate = await readFile(${JSON.stringify(join(root, "validation-gate"))}, "utf8").catch((error) => { if (error.code !== "ENOENT") throw error; });
      if (gate) await fetch(gate);
      return agent.list(...args);
    } } };
  }
  if (${JSON.stringify([options.gateChildPrompt, options.gateRootPrompt].some(Boolean))}) {
    const session = ctx.session;
    ctx = { ...ctx, session: { ...session, async prompt(...args) {
      const child = await session.get({ sessionID: args[0].sessionID });
      const eligible = child.parentID === undefined ? ${JSON.stringify(options.gateRootPrompt === true)} : ${JSON.stringify(options.gateChildPrompt === true)};
      const gate = !eligible ? undefined : await readFile(${JSON.stringify(join(root, "prompt-gate"))}, "utf8").catch((error) => { if (error.code !== "ENOENT") throw error; });
      if (gate) await fetch(gate);
      return session.prompt(...args);
    } } };
  }
  if (${JSON.stringify(options.gateStatusContext ?? false)}) {
    const client = await ownService();
    const context = client.session.context;
    client.session.context = async (...args) => {
      const gate = await readFile(${JSON.stringify(join(root, "context-gate"))}, "utf8").catch((error) => { if (error.code !== "ENOENT") throw error; });
      if (gate) { const value = JSON.parse(gate); if (value.sessionID === args[0].sessionID) await fetch(value.url); }
      return context(...args);
    };
  }
  if (${JSON.stringify(Boolean(options.gateSynthetic || options.dropPeerWakeAck || options.peerLookupFault))}) {
    const client = await ownService();
    const synthetic = client.session.synthetic;
    const get = client.session.get;
    let lookup;
    let looked = 0;
    client.session.get = async (...args) => {
      if (lookup === args[0].sessionID) {
        looked++;
        if (${JSON.stringify(options.peerLookupFault ?? null)} === "drop" && looked === 1)
          throw new Error("Fixture lost the post-admission target lookup");
        if (${JSON.stringify(options.peerLookupFault ?? null)} === "hold" && looked === 2) {
          const gate = await readFile(${JSON.stringify(join(root, "peer-lookup-gate"))}, "utf8");
          await fetch(gate);
        }
      }
      return get(...args);
    };
    let dropped = false;
    client.session.synthetic = async (...args) => {
      const [input, request] = args;
      const phase = input.resume === false ? "admission" : "wake";
      if (input.metadata?.source === "opencode-improved.peer" && ${JSON.stringify(options.gateSynthetic)} === phase) {
        const gate = await readFile(${JSON.stringify(join(root, "synthetic-gate"))}, "utf8");
        await fetch(gate);
      }
      const result = await synthetic(...args);
      if (input.resume === false && input.metadata?.source === "opencode-improved.peer") {
        lookup = input.sessionID;
        looked = 0;
      }
      if (${JSON.stringify(Boolean(options.dropPeerWakeAck))} && !dropped &&
          input.resume !== false && input.metadata?.source === "opencode-improved.peer") {
        dropped = true;
        // The acknowledgement hangs until the plugin's own timeout aborts the call; a test that
        // has already covered that wait writes "reset" to lose it at once instead.
        const mode = await readFile(${JSON.stringify(join(root, "peer-ack-mode"))}, "utf8").catch(() => "hang");
        if (mode === "reset") throw new Error("Fixture lost the wake acknowledgement");
        const signal = request.signal;
        signal.throwIfAborted();
        await new Promise((_, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      }
      return result;
    };
  }
  if (${JSON.stringify(options.gateWatchRegistration ?? false)}) {
    const storage = ctx.storage;
    let gated = false;
    ctx = { ...ctx, storage: { ...storage, async get(key) {
      if (!gated && key.startsWith("delegation/notice/")) {
        const gate = await readFile(${JSON.stringify(join(root, "registration-gate"))}, "utf8").catch((error) => { if (error.code !== "ENOENT") throw error; });
        if (gate) { gated = true; await fetch(gate); }
      }
      return storage.get(key);
    } } };
  }
  return setup({ ...ctx, options: { ...ctx.options, autoArchiveAfterMs: ${JSON.stringify(options.autoArchiveAfterMs ?? 600000)} } }, { rpc });
} };`,
  );
  const defaultTurns = (text: string): ModelTurn[] => Array.from({ length: 512 }, () => ({ text }));
  const turns = defaultTurns("Scripted parent finished");
  const worker = defaultTurns("Scripted child finished");
  const relay = defaultTurns("Relay finished");
  const model = startFakeModel({ turns, scripts: { worker, relay } });
  const realBinary =
    process.env.HOORSE_TEST_OPENCODE_BIN ??
    (await installTestOpenCode({ version: testOpenCodeVersion() })).binary;
  const binary = join(root, "managed.py");
  await Bun.write(
    binary,
    `#!/usr/bin/env python3
import json, os, pathlib, shutil, sys
root=pathlib.Path(${JSON.stringify(root)})
real=${JSON.stringify(realBinary)}
if "--version" in sys.argv:
    os.execv(real,[real,*sys.argv[1:]])
source=pathlib.Path(os.environ["XDG_CONFIG_HOME"])/"opencode"/"opencode.json"
config=root/"config"/"opencode"
config.mkdir(parents=True,exist_ok=True)
shutil.copyfile(source,config/"opencode.json")
if (source.parent/"service.json").exists():
    shutil.copyfile(source.parent/"service.json",config/"service.json")
    (config/"service.json").chmod(0o600)
for key,folder in [("XDG_CONFIG_HOME","config"),("XDG_DATA_HOME","data"),("XDG_STATE_HOME","state"),("XDG_CACHE_HOME","cache")]:
    os.environ[key]=str(root/folder)
# Default home-relative paths must share the persisted fixture's isolation boundary.
os.environ["HOME"]=str(root)
os.environ["OPENCODE_TEST_HOME"]=str(root)
os.environ.update(json.loads(${JSON.stringify(JSON.stringify(environment(options)))}))
os.environ["OPENCODE_CONFIG_DIR"]=str(config)
os.environ["OPENCODE_DB"]=str(root/"opencode.db")
os.execv(real,[real,*sys.argv[1:]])
`,
  );
  await chmod(binary, 0o700);
  const config = fixtureConfig(model.config, options);
  const startOptions: OpenCodeOptions = {
    binary,
    ...(options.plain ? { plain: options.plain } : { managed: true }),
    config,
    plugins: fixturePlugins(plugin, options),
  };
  let service: OpenCodeService;
  function install(started: OpenCodeService) {
    service = started;
  }
  function adapt() {
    const client = service.client;
    return {
      ...client,
      session: {
        ...client.session,
        async prompt(
          input: SessionPromptInput,
          ...args: Parameters<typeof client.session.prompt> extends [unknown, ...infer Rest]
            ? Rest
            : never
        ) {
          if (input.text.startsWith("script:")) {
            const scripted = JSON.parse(input.text.slice(7));
            const index = model.requests.filter((request) => request.model === "scripted").length;
            turns[index] = { toolCalls: [scriptedCall(scripted.name, scripted.input)] };
            turns[index + 1] = { text: "Scripted parent finished" };
          }
          return client.session.prompt(input, ...args);
        },
      },
    };
  }
  let currentDirectory = directory;
  let generation = 0;
  return {
    startOptions,
    install,
    root,
    get directory() {
      return currentDirectory;
    },
    model,
    worker,
    relay,
    turns,
    get client() {
      return adapt();
    },
    get url() {
      return service.url;
    },
    get password() {
      return service.password;
    },
    get pid() {
      return service.pid;
    },
    async stopForRestart() {
      await service.stop();
    },
    /**
     * Stop what the last case of a shared service (shared-service.ts) left running; whether the
     * service is idle again. Sessions of the finished case stay, in their own Location.
     */
    async quiesce() {
      const deadline = Date.now() + 10_000;
      for (;;) {
        const active = Object.keys(await service.client.session.active());
        if (active.length === 0) return true;
        if (Date.now() > deadline) return false;
        await Promise.all(
          active.map((sessionID) =>
            service.client.session.interrupt({ sessionID, resume: false }).catch(() => undefined),
          ),
        );
        await Bun.sleep(25);
      }
    },
    /**
     * Start the next case of a shared service from a fresh fake model and a Location of its own:
     * a new directory runs its own plugin instance for about a tenth of the cost of a boot.
     */
    async reset() {
      model.reset();
      for (const [script, text] of [
        [turns, "Scripted parent finished"],
        [worker, "Scripted child finished"],
        [relay, "Relay finished"],
      ] as const)
        script.splice(0, script.length, ...defaultTurns(text));
      // A gate file left by the last case would hold this one on a fixture that is gone.
      for (const name of await readdir(root))
        if (name.endsWith("-gate")) await rm(join(root, name), { force: true });
      currentDirectory = join(root, `project-${++generation}`);
      await mkdir(currentDirectory);
    },
    async restart() {
      await service.stop();
      install(await startOpenCode(startOptions));
    },
    /** The process's shared event streams as `[key prefix, subscribers]`; needs `recordEventStreams`. */
    async eventStreams(): Promise<[string, number][]> {
      return await Bun.file(join(root, "event-streams.json")).json();
    },
    /** Open and peak own-service event subscriptions; needs `countEventSubscriptions`. */
    async eventSubscriptions(): Promise<{ open: number; max: number }> {
      return await Bun.file(join(root, "event-subscriptions.json")).json();
    },
    async logs() {
      const files = await readdir(join(root, "data", "opencode", "log"));
      return Promise.all(
        files.map((file) => Bun.file(join(root, "data", "opencode", "log", file)).text()),
      );
    },
    async close() {
      try {
        if (service) await service.stop();
      } finally {
        await model.stop();
        await rm(root, { recursive: true, force: true });
      }
    },
  };
}

function fixturePlugins(plugin: string, options: FixtureOptions) {
  return [pathToFileURL(plugin).href, ...(options.problems ? [problemsPlugin] : [])];
}

export async function startService(options: FixtureOptions = {}) {
  const fixture = await prepareService(options);
  try {
    fixture.install(await startOpenCode(fixture.startOptions));
    return fixture;
  } catch (error) {
    await fixture.close();
    throw error;
  }
}
