// Registers Trustme's non-GenUI tools on the one Trustme plugin: Google (Gmail and Calendar),
// Ardia's browser_act, agent-to-agent messaging, memory, Dashboard cards and show_image, and the turn's author for the model (turn-context.ts). Per-agent settings come from
// trustme-agents.json; options come from the instance's opencode.json plugin entry.
import type { Plugin } from "@opencode/plugin";
import type { Info } from "@opencode/plugin/promise/tool";
import { createArdiaTools } from "../ardia/tools";
import { createCardTools } from "../cards/tools";
import { createGoogleTools } from "../google/tools";
import { registerAutoMemory } from "../memory/auto";
import { createMemoryTools } from "../memory/tools";
import { createMessagingTools } from "../messaging/tools";
import { createShowImageTool } from "../show-image";
import { parseOptions } from "./options";
import { registerTurnContext } from "./turn-context";

export async function register(ctx: Plugin.Context): Promise<Plugin.Cleanup> {
  const options = parseOptions(ctx.options);
  const ardia = await createArdiaTools(ctx, options);
  const tools: Info[] = [
    ...createGoogleTools(ctx, options),
    ...createMessagingTools(ctx, options),
    ...createMemoryTools(ctx, options),
    ...createCardTools(ctx, options),
    createShowImageTool(ctx),
    ...ardia.tools,
  ];
  const registration = await ctx.tool.transform((editor) => {
    for (const tool of tools) editor.add(tool);
  });
  const turnContext = await registerTurnContext(ctx, options);
  const autoMemory = await registerAutoMemory(ctx, options);
  return async () => {
    await registration.dispose().catch(() => null);
    await turnContext?.dispose().catch(() => null);
    await autoMemory?.dispose().catch(() => null);
    await ardia.close();
  };
}
