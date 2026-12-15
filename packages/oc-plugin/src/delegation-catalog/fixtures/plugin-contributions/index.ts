import { Plugin } from "@opencode/plugin";
import { setup } from "../../../index";

export default Plugin.define({
  id: "opencode-improved",
  setup(ctx) {
    return setup(ctx, {
      delegation: {
        wrap(original) {
          return {
            ...original,
            description: `${original.description} Catalog contribution.`,
            input: { type: "object", properties: { catalogProbe: { type: "boolean" } } },
            options: { codemode: false },
          };
        },
        tools: [
          {
            name: "catalog_companion",
            description: "Catalog companion contribution",
            input: { type: "object" },
            async execute() {
              return { content: "companion" };
            },
          },
        ],
        async close() {
          await ctx.storage.set("integration/closed", true);
        },
      },
      rpc: [
        {
          methods: { "integration.catalog": { input: { type: "null" }, output: {} } },
          handlers: {
            async "integration.catalog"() {
              const subagent = (await ctx.tool.list()).find((tool) => tool.id === "subagent");
              return {
                input: subagent?.input,
                options: subagent?.options,
                closed: (await ctx.storage.get("integration/closed")) === true,
              };
            },
          },
        },
        {
          methods: { "integration.second": { input: { type: "null" }, output: {} } },
          handlers: {
            async "integration.second"() {
              return { ok: true };
            },
          },
        },
      ],
    });
  },
});
