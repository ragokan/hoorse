import { expect, test } from "bun:test";
import { isRecord } from "../../shared/record";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { startIsolated, until, type IsolatedOptions } from "./isolated";

// cc-proxy's models.json as deployed: the picker list `cc-proxy run` injects into SDK launches.
const models: NonNullable<IsolatedOptions["models"]> = {
  list: [
    { model: "claude-opus-5-5", label: "Claude Opus 5.5", behavesAs: "claude-opus-5-5" },
    { model: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", behavesAs: "claude-sonnet-5-5" },
    { model: "claude-haiku-5-5", label: "Claude Haiku 5.5", behavesAs: "claude-haiku-5-5" },
    { model: "claude-fable-5-2", label: "Claude Fable 5.2", behavesAs: "claude-fable-5-1" },
  ],
};
const efforts = ["low", "medium", "high", "xhigh", "max"];
type ModelList = typeof models;
const listing = (list: ModelList) =>
  list.list.map((model) => ({
    id: model.model,
    name: model.label,
    context: model.contextWindow ?? 1_000_000,
    variants: efforts,
  }));
const pluginStorageKey = (id: string, key: string) =>
  `plugin:${Array.from(id, (char) => char.charCodeAt(0).toString(16).padStart(4, "0")).join("")}:${key}`;
const catalogKey = pluginStorageKey("opencode.provider.claude-agent", "models");
const verifiedKey = pluginStorageKey("opencode-improved", "claude.catalog.v1");
// What a probe of plain `claude` saved on the hosts: Claude Code's built-in aliases, each with a
// learned window (CM1, on the main host), so only the list itself tells it apart.
const aliases = {
  models: [
    { id: "opus", name: "Opus", efforts, contextWindow: 1_000_000 },
    { id: "sonnet", name: "Sonnet", efforts, contextWindow: 1_000_000 },
    { id: "haiku", name: "Haiku", efforts, contextWindow: 1_000_000 },
  ],
};

// No providers["claude-agent"] block: the list must come from cc-proxy alone.
async function start(env?: Record<string, string>, list = models) {
  return startIsolated({
    models: list,
    env,
    config: {
      model: "claude-agent/claude-opus-5-5#xhigh",
    },
  });
}

type Service = Awaited<ReturnType<typeof start>>;

async function catalog(service: Service) {
  const query = `?location[directory]=${encodeURIComponent(service.root)}`;
  const response: {
    data: {
      providerID: string;
      id: string;
      name: string;
      limit: { context: number };
      variants?: { id: string }[];
      status?: string;
    }[];
  } = await service.call(`/api/model${query}`);
  return response.data
    .filter((model) => model.providerID === "claude-agent" && model.status !== "deprecated")
    .map((model) => ({
      id: model.id,
      name: model.name,
      context: model.limit.context,
      variants: (model.variants ?? []).map((variant) => variant.id),
    }));
}

async function defaultModel(service: Service) {
  const query = `?location[directory]=${encodeURIComponent(service.root)}`;
  const response: {
    data: { providerID: string; id: string } | null;
  } = await service.call(`/api/model/default${query}`);
  return response.data && `${response.data.providerID}/${response.data.id}`;
}

// Waits for the expected catalog, then returns whatever is there so a failure shows the actual list.
async function settled(service: Service, list = models, timeout = 20_000) {
  const end = Date.now() + timeout;
  let current = await catalog(service);
  while (Date.now() < end && JSON.stringify(current) !== JSON.stringify(listing(list))) {
    await Bun.sleep(100);
    current = await catalog(service);
  }
  return current;
}

async function expectCatalog(service: Service, list = models) {
  expect(await settled(service, list)).toEqual(listing(list));
  await until(async () => (await defaultModel(service)) === "claude-agent/claude-opus-5-5");
  expect(await defaultModel(service)).toBe("claude-agent/claude-opus-5-5");
}

// Native can publish the picker before the plugin records the probe it saw. Tests
// of a subsequent start need that background verification to have finished.
async function expectVerified(service: Service, list = models) {
  const expected = JSON.stringify(
    listing(list)
      .map(({ id, context }) => [id, context] as const)
      .sort(([a], [b]) => a.localeCompare(b)),
  );
  using database = new Database(join(service.root, "opencode.db"), { readonly: true });
  const read = database.query<{ value: string }, [string]>("SELECT value FROM kv WHERE key = ?");
  await until(async () => {
    const row = read.get(verifiedKey);
    return row !== null && JSON.parse(row.value) === expected;
  });
}

// Model probes are the launches without a routing marker, so cc-proxy sees them without --session.
async function probes(service: Service) {
  return (await service.records(".proxy")).filter((record) => !record.argv.includes("--session"))
    .length;
}

// The plugin checks the saved model list once, at startup: it verifies the list, or records why it
// could not. A test that says a start must not probe again waits for that check to stop; a fixed
// pause only guesses how long a probe takes.
async function checkStopped(service: Service) {
  const end = Date.now() + 20_000;
  for (;;) {
    const { output } = await service.client.rpc.call({
      rpcID: "opencode-improved",
      method: "fixture.catalog_check",
      input: {},
      location: { directory: service.root },
    });
    if (!isRecord(output)) throw new Error("Invalid catalog check");
    const state = output;
    if (state.done || (state.observation !== null && !state.running)) return state;
    if (Date.now() > end)
      throw new Error(`The model list check never stopped: ${JSON.stringify(state)}`);
    await Bun.sleep(50);
  }
}

async function connections(service: Service) {
  const query = `?location[directory]=${encodeURIComponent(service.root)}`;
  const response: {
    data: { connections: { type: string; id?: string }[] };
  } = await service.call(`/api/integration/claude-agent${query}`);
  return response.data.connections.map((connection) => connection.id);
}

function setSavedCatalog(database: Database, value: unknown) {
  database.run("DELETE FROM kv WHERE key = ?", [catalogKey]);
  if (value !== undefined)
    database.run("INSERT INTO kv (key, value, time_created, time_updated) VALUES (?, ?, ?, ?)", [
      catalogKey,
      JSON.stringify(value),
      Date.now(),
      Date.now(),
    ]);
}

// Chats with Opus 5.5 when listed, else with what the stale list offers, as a user would.
async function chat(service: Service) {
  const listed = (await catalog(service)).map((model) => model.id);
  const id = listed.includes("claude-opus-5-5") ? "claude-opus-5-5" : listed[0];
  const response: { data: { id: string } } = await service.call("/api/session", {
    title: "Catalog check",
    location: { directory: service.root },
    model: { providerID: "claude-agent", id },
  });
  const session = response.data.id;
  await service.call(`/api/session/${session}/prompt`, { text: "Reply OK." });
  await service.call(`/api/experimental/session/${session}/wait`, {});
  const result: { data: { outcome: string } } = await service.call(`/api/session/${session}`);
  expect(result.data.outcome).toBe("succeeded");
}

// The launcher, its feeder and cc-proxy exec in place, so a proxied Claude keeps cc-proxy's PID.
// A launch that missed setup's ccProxyPath resolves cc-proxy by name and hits the PATH shadow.
async function launchesWithoutProxy(service: Service) {
  const proxied = new Set((await service.records(".proxy")).map((record) => record.pid));
  const direct = (await service.records()).filter((record) => !proxied.has(record.pid)).length;
  const fallback = (
    await Bun.file(service.env.S1_LOG + ".fallback")
      .text()
      .catch(() => "")
  )
    .split("\n")
    .filter(Boolean).length;
  return direct + fallback;
}

test("a cold start with an empty saved catalog lists cc-proxy's models with their context", async () => {
  const service = await start();
  try {
    await expectCatalog(service);
    // The Claude connection now exists, as on every installed host; only the saved list is gone.
    await service.restart((database) => setSavedCatalog(database, undefined));
    await expectCatalog(service);
    expect(await launchesWithoutProxy(service)).toBe(0);
    // A start whose saved list a probe produced neither probes again nor touches the connection.
    await expectVerified(service);
    const before = { probes: await probes(service), connections: await connections(service) };
    await service.restart();
    await expectCatalog(service);
    expect(await checkStopped(service)).toMatchObject({ done: true });
    expect({ probes: await probes(service), connections: await connections(service) }).toEqual(
      before,
    );
  } finally {
    await service.cleanup();
  }
}, 180_000);

test("a model whose real window is under OpenCode's fallback is verified like the others", async () => {
  // Native 2.6 shows 1M for a window it has not learned, so no window value says "not learned":
  // Haiku's real 200k is a learned window, and the saved list is as verified as any other.
  const small = {
    list: models.list.map((model) =>
      model.model === "claude-haiku-5-5" ? { ...model, contextWindow: 200_000 } : model,
    ),
  };
  const service = await start(undefined, small);
  try {
    await expectCatalog(service, small);
    await expectVerified(service, small);
    const before = { probes: await probes(service), connections: await connections(service) };
    await service.restart();
    await expectCatalog(service, small);
    expect(await checkStopped(service)).toMatchObject({ done: true });
    expect({ probes: await probes(service), connections: await connections(service) }).toEqual(
      before,
    );
  } finally {
    await service.cleanup();
  }
}, 180_000);

test("a warm start with a stale alias catalog lists cc-proxy's models with their context", async () => {
  const service = await start();
  try {
    await expectCatalog(service);
    for (let round = 0; round < 3; round++) {
      await service.restart((database) => setSavedCatalog(database, aliases));
      await expectCatalog(service);
    }
    expect(await launchesWithoutProxy(service)).toBe(0);
    // Each check reuses a spare connection rather than adding one.
    expect((await connections(service)).length).toBe(2);
  } finally {
    await service.cleanup();
  }
}, 180_000);

test("a chat after a stale start keeps cc-proxy's models with their context", async () => {
  const service = await start();
  try {
    await expectCatalog(service);
    await service.restart((database) => setSavedCatalog(database, aliases));
    // Whatever the start shows, a chat's own Claude report must not drop the learned windows.
    await settled(service, models, 5_000);
    await chat(service);
    await expectCatalog(service);
    await service.restart();
    await expectCatalog(service);
  } finally {
    await service.cleanup();
  }
}, 180_000);

test("a model cc-proxy adds later gets its context by the next start", async () => {
  const service = await start();
  try {
    await expectCatalog(service);
    const added = {
      list: [
        ...models.list,
        { model: "claude-opus-6", label: "Claude Opus 6", behavesAs: "claude-opus-5-5" },
      ],
    };
    await Bun.write(service.env.S1_MODELS, JSON.stringify(added));
    // The chat's report lists the new model, without a window for it: OpenCode 2.6.0's fallback.
    await chat(service);
    expect((await catalog(service)).find((model) => model.id === "claude-opus-6")?.context).toBe(
      1_000_000,
    );
    await service.restart();
    await expectCatalog(service, added);
  } finally {
    await service.cleanup();
  }
}, 180_000);

test("a startup probe that cc-proxy fails is left to the next start, without a connection switch", async () => {
  const service = await start();
  try {
    await expectCatalog(service);
    const before = { probes: await probes(service), connections: await connections(service) };
    await Bun.write(service.env.S1_FAIL_PROBES, "1");
    await service.restart((database) => setSavedCatalog(database, undefined));
    // OpenCode activates a Location, and with it the startup probe, on its first request.
    await until(async () => {
      await catalog(service);
      return (await Bun.file(service.env.S1_FAIL_PROBES).text()) === "0";
    });
    // A retry would fail the same way: the check records the failure and stops, without a retry.
    expect(await checkStopped(service)).toMatchObject({ observation: "native_probe_failed" });
    expect(await catalog(service)).toEqual([]);
    expect({ probes: await probes(service), connections: await connections(service) }).toEqual({
      probes: before.probes + 1,
      connections: before.connections,
    });
    await service.restart();
    await expectCatalog(service);
    expect(await launchesWithoutProxy(service)).toBe(0);
  } finally {
    await service.cleanup();
  }
}, 180_000);

test("a startup probe that outran setup's ccProxyPath is checked again through cc-proxy", async () => {
  // The launcher gives up before the slowed setup publishes ccProxyPath.
  const service = await start({
    OPENCODE_IMPROVED_CC_PROXY_WAIT_MS: "300",
    S1_SETUP_DELAY_MS: "2000",
  });
  try {
    await expectCatalog(service);
    await service.restart((database) => setSavedCatalog(database, undefined));
    await expectCatalog(service);
    // The one launch that missed the path fell back to `cc-proxy` by name: the PATH shadow.
    expect(await launchesWithoutProxy(service)).toBe(1);
  } finally {
    await service.cleanup();
  }
}, 180_000);

test("native per-model limits preserve discovered Claude and OpenAI output when explicitly supplied", async () => {
  for (const shape of ["baseline", "context-only", "context-and-output"] as const) {
    const claudeLimit =
      shape === "context-only" ? { context: 730_000 } : { context: 730_000, output: 0 };
    const openaiLimit =
      shape === "context-only" ? { context: 370_000 } : { context: 370_000, output: 128_000 };
    const service = await startIsolated({
      models,
      config: {
        providers: {
          "claude-agent": {
            models: shape === "baseline" ? {} : { "claude-opus-5-5": { limit: claudeLimit } },
          },
          openai: {
            settings: { apiKey: "fixture-not-a-credential" },
            models: shape === "baseline" ? {} : { "gpt-6.1-sol": { limit: openaiLimit } },
          },
        },
      },
    });
    try {
      const query = `?location[directory]=${encodeURIComponent(service.root)}`;
      let data: {
        providerID: string;
        id: string;
        limit: { context: number; input?: number; output: number };
      }[] = [];
      await until(async () => {
        data = (await service.call(`/api/model${query}`)).data;
        return data.some(
          (model) =>
            model.providerID === "claude-agent" &&
            model.id === "claude-sonnet-5-5" &&
            model.limit.context === 1_000_000,
        );
      });
      const claude = data.find(
        (model) => model.providerID === "claude-agent" && model.id === "claude-opus-5-5",
      )!;
      const openai = data.find(
        (model) => model.providerID === "openai" && model.id === "gpt-6.1-sol",
      )!;
      expect(claude.limit).toEqual({
        context: shape === "baseline" ? 1_000_000 : 730_000,
        output: 0,
      });
      expect(openai.limit).toEqual({
        context: shape === "baseline" ? 1_050_000 : 370_000,
        input: 922_000,
        output: 128_000,
      });
      expect(
        data.find(
          (model) => model.providerID === "claude-agent" && model.id === "claude-sonnet-5-5",
        )?.limit,
      ).toEqual({ context: 1_000_000, output: 0 });
      console.log(JSON.stringify({ shape, claude: claude.limit, openai: openai.limit }));
    } finally {
      await service.cleanup();
    }
  }
}, 180_000);

test("explicit Claude output zero avoids the pre-discovery fallback output", async () => {
  for (const explicitOutput of [false, true]) {
    const service = await startIsolated({
      models,
      holdProbes: true,
      config: {
        providers: {
          "claude-agent": {
            models: {
              "claude-opus-5-5": {
                limit: explicitOutput ? { context: 730_000, output: 0 } : { context: 730_000 },
              },
            },
          },
        },
      },
    });
    try {
      const query = `?location[directory]=${encodeURIComponent(service.root)}`;
      interface Entry {
        providerID: string;
        id: string;
        limit: { context: number; output: number };
      }
      const read = async (): Promise<Entry[]> => (await service.call(`/api/model${query}`)).data;
      let before: Entry[] = [];
      await until(async () => {
        before = await read();
        return before.some(
          (item) => item.providerID === "claude-agent" && item.id === "claude-opus-5-5",
        );
      });
      expect(
        before.find(
          (item) => item.providerID === "claude-agent" && item.id === "claude-sonnet-5-5",
        ),
      ).toBeUndefined();
      expect(
        before.find((item) => item.providerID === "claude-agent" && item.id === "claude-opus-5-5")
          ?.limit,
      ).toEqual({ context: 730_000, output: explicitOutput ? 0 : 32_000 });
      await Bun.write(service.env.S1_PROBE_GATE, "release");
      let after: Entry[] = [];
      await until(async () => {
        after = await read();
        return after.some(
          (item) =>
            item.providerID === "claude-agent" &&
            item.id === "claude-sonnet-5-5" &&
            item.limit.context === 1_000_000,
        );
      });
      const settledLimit = after.find(
        (item) => item.providerID === "claude-agent" && item.id === "claude-opus-5-5",
      )?.limit;
      expect(settledLimit).toEqual({ context: 730_000, output: 0 });
      console.log(
        JSON.stringify({
          explicitOutput,
          before: before.find(
            (item) => item.providerID === "claude-agent" && item.id === "claude-opus-5-5",
          )?.limit,
          settled: settledLimit,
        }),
      );
    } finally {
      await Bun.write(service.env.S1_PROBE_GATE, "release");
      await service.cleanup();
    }
  }
}, 120_000);
