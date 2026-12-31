// Trustme's OpenCode plugin (docs/trustme.md). Only the Trustme OpenCode instance loads it (trustme/instance/config.ts
// writes its config); a coding OpenCode never does. At run time it imports only its own files and Node built-ins, so
// OpenCode loads it straight from the Hoorse checkout with no install of its own (plugin.test.ts).
import type { Plugin } from "@opencode/plugin";
import { TRUSTME_AGENT } from "./agents";
import {
  registerTrustmeAgents,
  watchTrustmeAgents,
  type TrustmeAgentEditor,
} from "./agents/register";
import { registerGenui } from "./genui/tools";
import { keepGeminiModels } from "./gemini";
import { keepImageModelsOf, saveImagesInAgentFolder } from "./images";
import { registerSandbox } from "./sandbox/index";
import { agentFolderOf } from "./sandbox/policy";
import { register } from "./settings/index";
import { parseOptions } from "./settings/options";
import { refuseOnceUnloaded } from "./settings/permissions";

const plugin: Plugin.Plugin = {
  id: "trustme",
  async setup(context) {
    const { ctx, unload } = refuseOnceUnloaded(context);
    const { imageProvider, root, agentsDir, settingsFile } = parseOptions(ctx.options);
    // Every Trustme instance names its root, so agents' commands run in their computers (src/sandbox); only a test or a
    // bare checkout loads the plugin without one.
    const sandboxed = root !== undefined && agentsDir !== undefined;
    // OpenCode disposes the registration when it unloads the plugin.
    await ctx.agent.transform((editor) => {
      // The draft view takes the name as plain text: the Agent name's brand has a run-time constructor in
      // @opencode/plugin, which this file avoids.
      const drafts: TrustmeAgentEditor = editor;
      drafts.update(TRUSTME_AGENT.id, (agent) => {
        agent.name = TRUSTME_AGENT.name;
        agent.description = TRUSTME_AGENT.description;
        agent.mode = TRUSTME_AGENT.mode;
        agent.instructions = TRUSTME_AGENT.instructions;
      });
      const folderAgent = agentsDir && agentFolderOf(ctx.location.directory, agentsDir)?.id;
      registerTrustmeAgents(editor, { computers: sandboxed, folderAgent });
      editor.default(TRUSTME_AGENT.id);
    });
    await ctx.provider.transform(keepGeminiModels);
    if (imageProvider)
      await ctx.provider.transform((editor) => keepImageModelsOf(editor, imageProvider));
    await saveImagesInAgentFolder(ctx);
    // After the picture folder hook, so the computer rules see the path it chose.
    const sandbox = sandboxed
      ? await registerSandbox(ctx, { root, agentsDir, settingsFile })
      : undefined;
    await registerGenui(ctx);
    const cleanup = await register(ctx);
    // An owner's edit rewrites trustme-agents.json (the daemon's trustme.agent.update): the agents are read again, so the
    // next turn has the new model, thinking level and instructions without a restart.
    const stopWatching = watchTrustmeAgents(() => ctx.agent.reload());
    return async () => {
      unload();
      stopWatching();
      await cleanup();
      await sandbox?.();
    };
  },
};

export default plugin;
