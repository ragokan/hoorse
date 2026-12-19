import { expect, test } from "bun:test";
import { isRecord } from "../shared/record";
import { join } from "node:path";
import { startOpenCode } from "../../test-utils/opencode";
import { startFakeModel } from "../../test-utils/opencode-model";

const providers = [
  ["claude-agent", 730_000],
  ["openai", 370_000],
] as const;

test.each(providers)(
  "%s native per-model configuration is reflected in both catalogs",
  async (providerID, cap) => {
    const fake = startFakeModel({ turns: [] });
    const service = await startOpenCode({
      config: {
        ...fake.config,
        providers: {
          ...fake.config.providers,
          [providerID]: {
            models: {
              fixture: { limit: { context: cap, output: 4096 } },
              alias: { modelID: "fixture", limit: { context: cap, output: 4096 } },
              "untouched-alias": { modelID: "fixture" },
              "small-alias": { modelID: "small" },
              "unknown-alias": { modelID: "unknown" },
              "configured-small": { limit: { context: 64_000, output: 4096 } },
              "configured-zero": { limit: { context: 0, output: 4096 } },
              "configured-large": { limit: { context: 1_000_000, output: 4096 } },
            },
          },
          unrelated: {
            canonical: providerID,
            settings: { apiKey: "fixture-only" },
            models: {
              alias: { modelID: "fixture" },
              "small-alias": { modelID: "small" },
              "unknown-alias": { modelID: "unknown" },
            },
          },
        },
      },
      plugins: [
        { package: join(import.meta.dir, "fixtures/context-limits"), options: { url: fake.url } },
      ],
    });
    try {
      const location = { directory: service.directory };
      const check = async () => {
        // The RPC client waits for the fixture plugin; a prior native model
        // request could see a partial catalog before its transform runs.
        const { output } = await service.client.rpc.call({
          rpcID: "opencode-improved",
          method: "catalog.model.list",
          input: {},
          location,
        });
        const native = (await service.client.model.list({ location })).data;
        if (!isRecord(output) || !Array.isArray(output.data) || !output.data.every(isRecord))
          throw new Error("Expected catalog models");
        for (const models of [native, output.data]) {
          for (const [id, context] of [
            ["fixture", cap],
            ["alias", cap],
            ["untouched-alias", 1_000_000],
            ["small", 128_000],
            ["unknown", 0],
            ["small-alias", 128_000],
            ["unknown-alias", 0],
            ["configured-small", 64_000],
            ["configured-zero", 0],
            ["configured-large", 1_000_000],
          ] as const)
            expect(
              models.find((model) => model.providerID === providerID && model.id === id)?.limit,
            ).toEqual({ context, output: 4096 });
          for (const [id, context] of [
            ["alias", 1_000_000],
            ["small-alias", 128_000],
            ["unknown-alias", 0],
          ] as const)
            expect(
              models.find((model) => model.providerID === "unrelated" && model.id === id)?.limit,
            ).toEqual({ context, output: 4096 });
        }
      };
      await check();
      await service.client.rpc.call({
        rpcID: "opencode-improved",
        method: "fixture.model.reload",
        input: null,
        location,
      });
      await check();
      expect(fake.requests).toHaveLength(0);
    } finally {
      await service.stop();
      await fake.stop();
    }
  },
  60_000,
);
