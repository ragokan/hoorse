import { expect, test } from "bun:test";
import { startIsolated, until } from "./isolated";
import {
  catalog,
  connections,
  efforts,
  expectCatalog,
  launchesWithoutProxy,
  models,
  setSavedCatalog,
  settled,
  start,
  type Service,
} from "./models-fixture";

// What a probe of plain `claude` saved on the hosts: Claude Code's built-in aliases, each with a
// learned window (CM1, on the main host), so only the list itself tells it apart.
const aliases = {
  models: [
    { id: "opus", name: "Opus", efforts, contextWindow: 1_000_000 },
    { id: "sonnet", name: "Sonnet", efforts, contextWindow: 1_000_000 },
    { id: "haiku", name: "Haiku", efforts, contextWindow: 1_000_000 },
  ],
};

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

test("a cold start with an empty saved catalog lists cc-proxy's models with their context", async () => {
  const service = await start();
  try {
    await expectCatalog(service);
    // The Claude connection now exists, as on every installed host; only the saved list is gone.
    await service.restart((database) => setSavedCatalog(database, undefined));
    await expectCatalog(service);
    expect(await launchesWithoutProxy(service)).toBe(0);
    expect(await connections(service)).toHaveLength(1);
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
    // OpenCode's own startup probe finds the list. A connection switch would find it too, but OpenCode
    // hides every Claude model until the probe behind a switch ends.
    expect(await connections(service)).toHaveLength(1);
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
