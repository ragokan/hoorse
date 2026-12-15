import type { Plugin } from "@opencode/plugin";

const agentKeys = [
  "id",
  "name",
  "description",
  "mode",
  "hidden",
  "color",
  "steps",
  "model",
  "permissions",
] as const;
const modelKeys = [
  "id",
  "modelID",
  "providerID",
  "canonical",
  "type",
  "family",
  "name",
  "capabilities",
  "time",
  "cost",
  "status",
  "enabled",
  "limit",
] as const;
const providerKeys = ["id", "canonical", "integrationID", "name", "activation"] as const;
const referenceKeys = ["name", "path", "description", "hidden"] as const;

function pick(value: object, keys: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(
    keys.flatMap((key) =>
      key in value && Reflect.get(value, key) !== undefined ? [[key, Reflect.get(value, key)]] : [],
    ),
  );
}

function shape(keys: readonly string[]) {
  return {
    type: "object",
    additionalProperties: false,
    properties: Object.fromEntries(keys.map((key) => [key, {}])),
  } as const;
}
const modelShape = shape([...modelKeys, "variants", "settings"]);

export function createCatalogRpc(ctx: Plugin.Context) {
  const envelope = (data: object) => ({
    type: "object",
    additionalProperties: false,
    required: ["location", "data"],
    properties: {
      location: {
        type: "object",
        required: ["directory"],
        properties: { directory: { type: "string" } },
      },
      data,
    },
  });
  const input = { type: "object", additionalProperties: false } as const;
  const array = (items: object) => ({ type: "array", items });
  const projectModel = (model: Awaited<ReturnType<typeof ctx.model.list>>["data"][number]) => ({
    ...pick(model, modelKeys),
    variants: model.variants.map((variant) => ({ id: variant.id })),
    // Only public effort choices cross this boundary; provider settings can contain credentials.
    settings: {
      ...(typeof model.settings?.reasoningEffort === "string"
        ? { reasoningEffort: model.settings.reasoningEffort }
        : {}),
      ...(typeof model.settings?.thinking?.effort === "string"
        ? { thinking: { effort: model.settings.thinking.effort } }
        : {}),
    },
  });
  return {
    methods: {
      "catalog.agent.list": { input, output: envelope(array(shape(agentKeys))) },
      "catalog.model.list": { input, output: envelope(array(modelShape)) },
      "catalog.model.default": {
        input,
        output: envelope({ anyOf: [modelShape, { type: "null" }] }),
      },
      "catalog.provider.list": { input, output: envelope(array(shape(providerKeys))) },
      "catalog.reference.list": {
        input,
        output: envelope(array(shape([...referenceKeys, "sourceType"]))),
      },
    },
    handlers: {
      async "catalog.agent.list"() {
        const { location, data } = await ctx.agent.list();
        return {
          location: { directory: location.directory },
          data: data.map((agent) => pick(agent, agentKeys)),
        };
      },
      async "catalog.model.list"() {
        const { location, data } = await ctx.model.list();
        return {
          location: { directory: location.directory },
          data: data.map((model) => projectModel(model)),
        };
      },
      async "catalog.model.default"() {
        const { location, data } = await ctx.model.default();
        return {
          location: { directory: location.directory },
          data: data === null ? null : projectModel(data),
        };
      },
      async "catalog.provider.list"() {
        const { location, data } = await ctx.provider.list();
        return {
          location: { directory: location.directory },
          data: data.map((provider) => pick(provider, providerKeys)),
        };
      },
      async "catalog.reference.list"() {
        const { location, data } = await ctx.reference.list();
        return {
          location: { directory: location.directory },
          data: data.map((reference) =>
            Object.assign(pick(reference, referenceKeys), { sourceType: reference.source.type }),
          ),
        };
      },
    },
  };
}
