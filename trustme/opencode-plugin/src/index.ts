// Trustme's OpenCode plugin (docs/trustme.md). Only the Trustme OpenCode instance loads it (trustme/instance/config.ts
// writes its config); a coding OpenCode never does. At run time it imports only its own files and Node built-ins, so
// OpenCode loads it straight from the Hoorse checkout with no install of its own (plugin.test.ts).
import type { Plugin } from "@opencode/plugin";
import { TRUSTME_AGENT } from "./agents";
import { registerTrustmeAgents, watchTrustmeAgents } from "./agents/register";
import { registerGenui } from "./genui/tools";
import { keepGeminiNeonOnly } from "./gemini";
import { keepImageModelsOf, saveImagesInAgentFolder } from "./images";
import { registerSandbox } from "./sandbox/index";
import { register } from "./settings/index";
import { parseOptions } from "./settings/options";

const plugin: Plugin.Plugin = {
  id: "trustme",
  async setup(ctx) {
    const { imageProvider, root, agentsDir } = parseOptions(ctx.options);
    // Every Trustme instance names its root, so agents' commands run in their computers (src/sandbox); only a test or a
    // bare checkout loads the plugin without one.
    const sandboxed = root !== undefined && agentsDir !== undefined;
    // OpenCode disposes the registration when it unloads the plugin.
    await ctx.agent.transform((editor) => {
      editor.update(TRUSTME_AGENT.id, (agent) => {
        // A branded string; its constructor is a run-time import of @opencode/plugin, which this file avoids.
        agent.name = TRUSTME_AGENT.name as typeof agent.name;
        agent.description = TRUSTME_AGENT.description;
        agent.mode = TRUSTME_AGENT.mode;
        agent.instructions = TRUSTME_AGENT.instructions;
      });
      registerTrustmeAgents(editor, { computers: sandboxed });
      editor.default(TRUSTME_AGENT.id);
    });
    await ctx.provider.transform(keepGeminiNeonOnly);
    if (imageProvider)
      await ctx.provider.transform((editor) => keepImageModelsOf(editor, imageProvider));
    await saveImagesInAgentFolder(ctx);
    // After the picture folder hook, so the computer rules see the path it chose.
    const sandbox = sandboxed ? await registerSandbox(ctx, { root, agentsDir }) : undefined;
    await registerGenui(ctx);
    const cleanup = await register(ctx);
    // An owner's edit rewrites trustme-agents.json (the daemon's trustme.agent.update): the agents are read again, so the
    // next turn has the new model, thinking level and instructions without a restart.
    const stopWatching = watchTrustmeAgents(() => ctx.agent.reload());
    return async () => {
      stopWatching();
      await cleanup();
      await sandbox?.();
    };
  },
};

export default plugin;
