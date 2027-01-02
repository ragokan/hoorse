import { afterEach, expect, test, test as it, describe } from "nsh/test";
import { openCodeVersion, serviceVersionMessage, settingsWritesAllowed } from "./settings/version";
import { isModeAgent } from "./settings/agent-modes";
import { FOLDERS, fixtureModel, fixtureProvider, disposeFixtureCores } from "../fixtures";
import { extReady, rpcCalls, sleep, until } from "./test-support";
import { hostMcp } from "./mcp/store";
import { groupModels } from "../model/catalog";
import { modelLimits, modelsSettings } from "./settings-catalog";
import { settingsError } from "./config";
import { HostOverview } from "./host-overview";

afterEach(disposeFixtureCores);

describe("settings version", () => {
  test("the OpenCode version comparison keeps the Settings warnings and allows newer versions", () => {
    const older = openCodeVersion("2.1.0");
    const newer = openCodeVersion("99.0.0");
    expect(serviceVersionMessage(older)).toContain("is older than the tested");
    expect(serviceVersionMessage(newer)).toContain("is newer than the tested");
    expect(settingsWritesAllowed({ phase: "ready", data: older }, null).allowed).toBe(false);
    expect(settingsWritesAllowed({ phase: "ready", data: newer }, null)).toEqual({ allowed: true, banner: null });
  });

  test("the tested OpenCode version leaves Settings writable in QuickJS", () => {
    const supported = openCodeVersion("opencode v2.7.0+build");
    expect(supported.comparison).toBe("equal");
    expect(settingsWritesAllowed({ phase: "ready", data: supported }, null)).toEqual({
      allowed: true,
      banner: null,
    });
    expect(openCodeVersion("2.7.0-rc.1").comparison).toBe("older");
  });

  test("a pass-through refusal disables writes even while the service reports a supported version", () => {
    const mismatch = "The daemon refused the write for this OpenCode version.";
    expect(settingsWritesAllowed({ phase: "ready", data: openCodeVersion("99.0.0") }, mismatch))
      .toEqual({ allowed: false, banner: mismatch });
  });
});

describe("agent modes", () => {
  it("treats only the built-in build and plan as modes", () => {
    expect(isModeAgent({ id: "build", mode: "primary" })).toBe(true);
    expect(isModeAgent({ id: "plan", mode: "primary" })).toBe(true);
    expect(isModeAgent({ id: "plan" })).toBe(true);
    // In 2.2.6 an Agent defined in config without a mode is primary, so primary alone is not a mode.
    expect(isModeAgent({ id: "Opus 5.5", mode: "primary" })).toBe(false);
    expect(isModeAgent({ id: "reviewer", mode: "subagent" })).toBe(false);
    expect(isModeAgent({ id: "Custom" })).toBe(false);
    // A user's own subagent named plan is an Agent.
    expect(isModeAgent({ id: "plan", mode: "subagent" })).toBe(false);
  });
});

describe("settings resource", () => {
  test("a folder's policy read does not wait for info.get when the host already has the control folder", async () => {
    const { core, host, ext } = await extReady();
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    ext.transport.addRoute(async (call, next) => {
      if (call.path.endsWith("/info.get")) await gate;
      return next();
    });
    const folder = hostMcp(host).folder(FOLDERS.aurora);
    const release = folder.retain();
    await sleep(50);
    expect(rpcCalls(ext, "mcp.folder.get")).toBe(1);
    open();
    release();
  });
});

describe("settings catalog", () => {
  describe("models", () => {
    test("groups selectable models by provider in name order, from the control folder", async () => {
      const { core, host, ext } = await extReady();
      const models = modelsSettings(host);
      const release = models.retain();
      await until(() => models.state().phase === "ready", "the models read");
      const groups = models.data()!;
      expect(groups.map((group) => group.name)).toEqual(["Anthropic", "OpenAI"]);
      expect(groups[0]!.models.map((model) => model.name)).toEqual(["Claude Haiku 5.5", "Claude Opus 5.5", "Claude Sonnet 5.5"]);
      expect(models.controlFolder()).toBe("/Users/demo/.hoorse/control");
      const call = ext.transport.calls.find((entry) => entry.path.endsWith("/catalog.model.list"))!;
      expect(call.query?.["location[directory]"]).toBe("/Users/demo/.hoorse/control");
      expect(modelLimits(groups[0]!.models[0]!)).toEqual(["Context: 400,000", "Output: 32,000"]);
      const before = rpcCalls(ext, "catalog.model.list");
      ext.emit("provider.updated");
      await until(() => rpcCalls(ext, "catalog.model.list") > before, "a re-read on provider.updated");
      release();
    });

    test("drops deprecated, disabled and redundant fast variants", () => {
      const groups = groupModels(
        [
          fixtureModel({ id: "a", providerID: "p", name: "A (latest)" }),
          fixtureModel({ id: "a-fast", providerID: "p", name: "A fast", experimental: { speed: { base: "a", id: "fast", faster: true } } }),
          fixtureModel({ id: "old", providerID: "p", name: "Old", status: "deprecated" }),
          fixtureModel({ id: "off", providerID: "p", name: "Off", enabled: false }),
        ],
        [fixtureProvider({ id: "p", name: "Provider" })],
      );
      expect(groups[0]!.models.map((model) => model.id)).toEqual(["a"]);
    });
  });

  describe("config", () => {
    test("the shared config re-reads on config events and keeps its value offline", async () => {
      const { core, host, ext, link } = await extReady();
      const config = hostMcp(host).catalog;
      const release = config.retain();
      await until(() => config.state().phase === "ready", "the config read");
      ext.config.mcp.github!.value = { ...ext.config.mcp.github!.value, disabled: true };
      ext.emit("config.updated");
      await until(() => config.data()?.mcp.github?.value.disabled === true, "the re-read");
      link.setStatus("offline");
      expect(config.state().phase).toBe("disconnected");
      expect(config.data()?.mcp.github?.value.disabled).toBe(true);
      release();
    });

    test("names refusal codes", () => {
      expect(settingsError(Object.assign(new Error("x"), { code: "parse_error" }))).toBe(
        "The config file contains invalid JSON. Correct it before saving.",
      );
      expect(settingsError(new Error("Plain failure"))).toBe("Plain failure");
    });
  });
});

describe("host overview", () => {
  describe("host overview", () => {
    test("reads OpenCode's version again when its stream resets", async () => {
      const { core, host, ext } = await extReady();
      const overview = new HostOverview(host, () => ext.daemon);
      const release = overview.retain();
      try {
        await until(() => overview.opencode.phase() === "ready", "the native version read");
        expect(settingsWritesAllowed(overview.opencode.state(), null).allowed).toBe(true);
        ext.transport.openCodeVersion = "2.1.0";
        ext.transport.frame({ type: "reset", reason: "restart" });
        await until(() => overview.opencode.data()?.version === "2.1.0", "the replacement version");
        const verdict = settingsWritesAllowed(overview.opencode.state(), null);
        expect(verdict.allowed).toBe(false);
        expect(verdict.banner).toContain("OpenCode 2.1.0");
      } finally {
        release();
        core.dispose();
      }
    });

    test("the daemon restart waits for a new worker", async () => {
      const { core, host, ext } = await extReady();
      const overview = new HostOverview(host, () => ext.daemon);
      const release = overview.retain();
      try {
        await until(() => overview.daemonStatus.phase() === "ready", "the daemon status");
        expect(overview.daemonStatus.data()?.pid).toBe(4242);
        await overview.restartDaemon();
        expect(ext.daemon.pid).toBe(4243);
        expect(overview.daemonRestartError()).toBeNull();
      } finally {
        release();
        core.dispose();
      }
    });
  });
});
