import { Plugin } from "@opencode/plugin";
import { setup } from "../../../index";

export default Plugin.define({
  id: "opencode-improved",
  async setup(ctx) {
    await ctx.provider.transform((editor) => {
      editor.update("hoorse-test", (provider) => {
        provider.headers = { ...provider.headers, "x-plugin": "CATALOG_SECRET_plugin" };
      });
    });
    return setup(ctx, {
      delegation: { wrap: (original) => original, tools: [] },
    });
  },
});
