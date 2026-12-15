import { Plugin } from "@opencode/plugin/tui";
import { alertOpenSessions } from "./session-attention";

// Opt-in: cli.json lists this folder after "-opencode.notifications". Not part of ./tui.
export default Plugin.define({
  id: "opencode-improved.session-attention",
  setup: (context) => alertOpenSessions(context),
});
