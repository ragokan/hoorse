import * as solid from "@opentui/solid";
import { Plugin } from "@opencode/plugin/tui";
import { registerUsageSidebar } from "./sidebar";
import { plainTerminalTitles } from "./terminal-title";

export default Plugin.define({
  id: "opencode-improved.cli",
  setup(context) {
    const titles = plainTerminalTitles(context.renderer, context);
    const sidebar = registerUsageSidebar(context, solid);
    return () => {
      sidebar();
      titles();
    };
  },
});
