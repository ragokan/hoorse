// Registers Trustme's non-GenUI tools on the one Trustme plugin: Google (Gmail and Calendar),
// Ardia's browser_act, and agent-to-agent messaging, and the turn's author for the model (turn-context.ts). Per-agent settings come from
// trustme-agents.json; options come from the instance's opencode.json plugin entry.
import type { Plugin } from "@opencode/plugin";
import type { Info } from "@opencode/plugin/promise/tool";
import { createArdiaTools } from "../ardia/tools";
import { createGoogleTools } from "../google/tools";
import { createMessagingTools } from "../messaging/tools";
import { parseOptions } from "./options";
import { registerTurnContext } from "./turn-context";

export async function register(ctx: Plugin.Context): Promise<Plugin.Cleanup> {
  const options = parseOptions(ctx.options);
  const ardia = await createArdiaTools(ctx, options);
  const tools: Info[] = [
    ...createGoogleTools(ctx, options),
    ...createMessagingTools(ctx, options),
    ...ardia.tools,
  ];
  const registration = await ctx.tool.transform((editor) => {
    for (const tool of tools) editor.add(tool);
  });
  const turnContext = await registerTurnContext(ctx, options.root);
  return async () => {
    await registration.dispose().catch(() => null);
    await turnContext?.dispose().catch(() => null);
    await ardia.close();
  };
}
