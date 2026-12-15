import { Plugin } from "@opencode/plugin";
import { setup } from "../../../index";

export default Plugin.define({
  id: "opencode-improved",
  setup(ctx) {
    return setup(ctx, {
      delegation: { wrap: (original) => original, tools: [] },
    });
  },
});
