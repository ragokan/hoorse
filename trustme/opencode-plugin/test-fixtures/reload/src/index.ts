// Test stand-in for the line the integrator adds to the Trustme plugin's setup: reload the agents when
// trustme-agents.json changes. Loaded beside the real plugin by agents-reload.test.ts.
import type { Plugin } from "@opencode/plugin";
import { watchTrustmeAgents } from "../../../src/agents/register";

const plugin: Plugin.Plugin = {
  id: "trustme-reload-fixture",
  setup(ctx) {
    return watchTrustmeAgents(() => ctx.agent.reload());
  },
};

export default plugin;
