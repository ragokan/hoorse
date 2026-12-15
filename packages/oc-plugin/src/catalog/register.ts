import type { Plugin } from "@opencode/plugin";
import { LocationActivationTimeoutError } from "../runtime/activation";
import { ownService, OwnServiceError } from "../runtime/own-service";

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

// OpenCode (2.5.1) activates a Location on its first request and meanwhile answers its catalogs
// from what has loaded: nothing, then everything but the config's providers. These RPCs answer
// about a second before the inventory lists this plugin, so a caller that skipped that wait got an
// empty or partial picker. Wait for the inventory once per Location. A host without its own service,
// or a Location still activating after the wait's bound, answers with what it has.
function activated(ctx: Plugin.Context): () => Promise<void> {
  let ready: Promise<void> | undefined;
  return () =>
    (ready ??= ownService()
      .then((service) => service.location.ready({ directory: ctx.location.directory }))
      .catch((error: unknown) => {
        ready = undefined;
        if (!(error instanceof OwnServiceError || error instanceof LocationActivationTimeoutError))
          throw error;
      }));
}

export function createCatalogRpc(ctx: Plugin.Context) {
  const ready = activated(ctx);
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
        await ready();
        const { location, data } = await ctx.agent.list();
        return {
          location: { directory: location.directory },
          data: data.map((agent) => pick(agent, agentKeys)),
        };
      },
      async "catalog.model.list"() {
        await ready();
        const { location, data } = await ctx.model.list();
        return {
          location: { directory: location.directory },
          data: data.map((model) => projectModel(model)),
        };
      },
      async "catalog.model.default"() {
        await ready();
        const { location, data } = await ctx.model.default();
        return {
          location: { directory: location.directory },
          data: data === null ? null : projectModel(data),
        };
      },
      async "catalog.provider.list"() {
        await ready();
        const { location, data } = await ctx.provider.list();
        return {
          location: { directory: location.directory },
          data: data.map((provider) => pick(provider, providerKeys)),
        };
      },
      async "catalog.reference.list"() {
        await ready();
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
