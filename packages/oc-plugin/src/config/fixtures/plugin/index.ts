import { Plugin } from "@opencode/plugin";
import { setup } from "../../../index";
import { globalConfigPath } from "../../file";

export default Plugin.define({
  id: "opencode-improved",
  setup(ctx) {
    return setup(ctx, {
      delegation: { wrap: (original) => original, tools: [] },
      // No client writes MCP display names any more; a test seeds the saved ones.
      rpc: [
        {
          methods: { "test.names": { input: {}, output: {} } },
          handlers: {
            "test.names": async () => {
              const key = `config.mcp.names/${encodeURIComponent(globalConfigPath())}`;
              const labels = { tools: "Team tools", inherited: "Inherited tools" };
              await ctx.storage.set(key, { revision: "saved", labels });
              return {};
            },
          },
        },
      ],
    });
  },
});
