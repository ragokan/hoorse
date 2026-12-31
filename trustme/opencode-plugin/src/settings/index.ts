// Registers Trustme's non-GenUI tools on the one Trustme plugin: Google (Gmail and Calendar),
// Ardia's browser_act, agent-to-agent messaging, memory, the agent's files, Dashboard cards and show_image; keeps what
// people attach in the agent's folder; and gives the model the turn's author (turn-context.ts). Per-agent settings come
// from trustme-agents.json; options come from the instance's opencode.json plugin entry.
import type { Plugin } from "@opencode/plugin";
import type { Info } from "@opencode/plugin/promise/tool";
import { createArdiaTools } from "../ardia/tools";
import { createCardTools } from "../cards/tools";
import { registerAttachments } from "../files/attachments";
import { createFileTools } from "../files/tools";
import { createGoogleTools } from "../google/tools";
import { registerAutoMemory } from "../memory/auto";
import { createMemoryTools } from "../memory/tools";
import { createMessagingTools } from "../messaging/tools";
import { createShowImageTool } from "../show-image";
import { parseOptions } from "./options";
import { holdToSettings } from "./permissions";
import { registerTurnContext } from "./turn-context";

export async function register(ctx: Plugin.Context): Promise<Plugin.Cleanup> {
  const options = parseOptions(ctx.options);
  const held = await holdToSettings(ctx, options);
  const ardia = await createArdiaTools(ctx, options);
  const tools: Info[] = [
    ...createGoogleTools(ctx, options),
    ...createMessagingTools(ctx, options),
    ...createMemoryTools(ctx, options),
    ...createFileTools(ctx, options),
    ...createCardTools(ctx, options),
    createShowImageTool(ctx),
    ...ardia.tools,
  ];
  const registration = await ctx.tool.transform((editor) => {
    // Offered to the model directly: OpenCode puts a plugin's tool in Code Mode (`execute`) unless it says otherwise, and
    // agents don't have that (src/sandbox/tools.ts).
    for (const tool of tools)
      editor.add({ ...tool, options: { codemode: false, ...tool.options } });
  });
  const attachments = await registerAttachments(ctx, options);
  const turnContext = await registerTurnContext(ctx, options);
  const autoMemory = await registerAutoMemory(ctx, options);
  return async () => {
    await registration.dispose().catch(() => null);
    await held.dispose().catch(() => null);
    await attachments?.dispose().catch(() => null);
    await turnContext?.dispose().catch(() => null);
    await autoMemory?.dispose().catch(() => null);
    await ardia.close();
  };
}
