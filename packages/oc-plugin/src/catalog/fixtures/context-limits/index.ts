import { Plugin } from "@opencode/plugin";
import { createCatalogRpc } from "../../register";

export default Plugin.define({
  id: "opencode-improved",
  async setup(ctx) {
    // Provider-discovered inventory, rather than late explicit per-model config overrides.
    await ctx.provider.transform((editor) => {
      for (const providerID of ["claude-agent", "openai"]) {
        editor.update(providerID, (provider) => {
          provider.activation = "enabled";
          provider.package = "@opencode/ai/providers/openai-compatible";
          provider.settings = { baseURL: String(ctx.options.url), apiKey: "fixture-only" };
        });
        for (const [id, context] of [
          ["fixture", 1_000_000],
          ["small", 128_000],
          ["unknown", 0],
        ] as const)
          editor.models.update(providerID, id, (model) => {
            model.modelID = model.id;
            model.package = "@opencode/ai/providers/openai-compatible";
            model.limit = {
              context,
              output: 4096,
              ...(id === "fixture" && typeof ctx.options.seedInput === "number"
                ? { input: ctx.options.seedInput }
                : {}),
            };
            model.capabilities.tools = true;
            model.enabled = true;
          });
      }
    });
    const rpc = createCatalogRpc(ctx);
    await ctx.rpc.register(
      {
        id: "opencode-improved",
        methods: {
          ...rpc.methods,
          "fixture.model.reload": { input: { type: "null" }, output: { type: "null" } },
        },
        events: {},
      },
      {
        ...rpc.handlers,
        async "fixture.model.reload"() {
          await ctx.model.reload();
          return null;
        },
      },
    );
  },
});
