import { expect, test } from "bun:test";
import { isRecord } from "../shared/record";
import path from "node:path";
import { startOpenCode } from "../../test-utils/opencode";
import { startFakeModel } from "../../test-utils/opencode-model";
import { awaitLocationPlugins } from "../runtime/activation";
import { createCatalogRpc } from "./register";
import { memoryContext } from "../runtime/fixtures/storage";

test("the model catalog does not expose experimental metadata", async () => {
  const speed = { base: "scripted", id: "fast", faster: true };
  const cost = [{ input: 2, output: 4, cache: { read: 0, write: 0 } }];
  const location = { directory: "/fixture" };
  const model = {
    providerID: "fixture",
    name: "scripted",
    modelID: "scripted",
    time: { released: 1 },
    cost,
    status: "active" as const,
    enabled: true,
    limit: { context: 1000, output: 100 },
    capabilities: { tools: false, input: ["text"], output: ["text"] },
  };
  const unused = async (): Promise<never> => {
    throw new Error("Unexpected model operation");
  };
  const ctx = {
    ...memoryContext(),
    model: {
      transform: unused,
      reload: unused,
      default: unused,
      list: async () => ({
        location,
        data: [
          {
            ...model,
            id: "scripted",
            variants: [],
            experimental: { speed: undefined, private: "not public" },
          },
          {
            ...model,
            id: "scripted-fast",
            variants: [],
            experimental: { speed: { ...speed, private: "not public" }, private: "not public" },
          },
        ],
      }),
    },
  };
  const { data } = await createCatalogRpc(ctx).handlers["catalog.model.list"]();
  expect(data[0]).not.toHaveProperty("experimental");
  expect(data[1]).toMatchObject({ id: "scripted-fast", cost });
  expect(data[1]).not.toHaveProperty("experimental");
});

test("catalogs project native records without config or plugin secrets", async () => {
  const model = startFakeModel({ turns: [] });
  const service = await startOpenCode({
    plugins: [path.join(import.meta.dir, "fixtures/plugin")],
    config: {
      ...model.config,
      providers: {
        "hoorse-test": {
          ...model.config.providers?.["hoorse-test"],
          headers: { authorization: "CATALOG_SECRET_provider" },
          models: {
            scripted: {
              settings: { reasoningEffort: "max", token: "CATALOG_SECRET_setting" },
              body: { credential: "CATALOG_SECRET_model" },
              variants: [{ id: "opaque", headers: { authorization: "CATALOG_SECRET_variant" } }],
            },
            "scripted-fast": {
              name: "Fast fixture",
              cost: [{ input: 2, output: 4 }],
            },
          },
        },
      },
      agents: {
        general: {},
        explore: {},
        "blocked-helper": { disabled: true },
        worker: {
          mode: "subagent",
          permissions: [{ action: "*", resource: "*", effect: "allow" }],
          request: { headers: { authorization: "CATALOG_SECRET_agent" } },
        },
      },
      references: {
        remote: { repository: "https://user:CATALOG_SECRET_git@example.invalid/repository.git" },
      },
    },
  });
  try {
    const location = { directory: service.directory };
    await awaitLocationPlugins({
      base: new URL(`${service.url}/`),
      headers: { authorization: `Basic ${btoa(`opencode:${service.password}`)}` },
      directory: location.directory,
    });
    // The native boundary must actually contain the markers for this to guard the projections.
    for (const [read, markers] of [
      [() => service.client.provider.list({ location }), ["provider", "plugin"]],
      [() => service.client.model.list({ location }), ["model", "setting", "variant"]],
      [() => service.client.agent.list({ location }), ["agent"]],
      [() => service.client.reference.list({ location }), ["git"]],
    ] as const) {
      const native = JSON.stringify(await read());
      for (const marker of markers) expect(native).toContain(`CATALOG_SECRET_${marker}`);
    }
    for (const method of [
      "agent.list",
      "model.list",
      "model.default",
      "provider.list",
      "reference.list",
    ]) {
      const { output } = await service.client.rpc.call({
        rpcID: "opencode-improved",
        method: `catalog.${method}`,
        input: {},
        location,
      });
      if (!isRecord(output)) throw new Error("Expected catalog output");
      expect(Object.keys(output).sort()).toEqual(["data", "location"]);
      expect(output).toEqual(expect.objectContaining({ location }));
      expect(JSON.stringify(output)).not.toContain("CATALOG_SECRET_");
      if (method === "agent.list") {
        const agents = output.data;
        if (!Array.isArray(agents) || !agents.every(isRecord))
          throw new Error("Expected catalog agents");
        expect(agents.map((agent) => agent.id)).toContain("worker");
        const native = (await service.client.agent.list({ location })).data.find(
          (agent) => agent.id === "worker",
        );
        expect(native?.permissions).toContainEqual({ action: "*", resource: "*", effect: "allow" });
        expect(agents.find((agent) => agent.id === "worker")?.permissions).toEqual(
          native?.permissions,
        );
        for (const id of ["general", "explore"])
          expect(agents.map((agent) => agent.id)).toContain(id);
        expect(agents.map((agent) => agent.id)).not.toContain("blocked-helper");
      }
      if (method === "model.default")
        expect(output).toEqual(
          expect.objectContaining({
            data: expect.objectContaining({
              providerID: "hoorse-test",
              id: "scripted",
              settings: { reasoningEffort: "max" },
              variants: [{ id: "opaque" }],
            }),
          }),
        );
      if (method === "model.list") {
        const native = (await service.client.model.list({ location })).data.find(
          (entry) => entry.id === "scripted-fast",
        );
        expect(output).toMatchObject({
          data: expect.arrayContaining([
            expect.objectContaining({
              id: "scripted-fast",
              cost: native!.cost,
            }),
          ]),
        });
      }
      if (method === "reference.list")
        expect(output).toEqual(
          expect.objectContaining({
            data: [expect.objectContaining({ name: "remote", sourceType: "git" })],
          }),
        );
    }
    expect(model.requests).toHaveLength(0);
  } finally {
    await service.stop();
    await model.stop();
  }
}, 30_000);
