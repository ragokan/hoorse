// What the plugin adds to OpenCode's permission rules, for every Agent that works in an agent's folder: whoever calls
// them, sending mail and creating events ask, and web search and image generation follow the folder agent's settings.
import type { Plugin } from "@opencode/plugin";
import { webAndImages } from "../../../daemon/agent-tools";
import { readTrustmeAgents } from "../agents/register";
import { ACTING_TOOLS } from "../google/names";
import { agentFolderOf } from "../sandbox/policy";
import type { TrustmeToolsOptions } from "./options";

const SWITCHES = new Map<string, "web" | "images">([
  ["websearch", "web"],
  ["webfetch", "web"],
  ["generate_image", "images"],
]);

export const TURNED_OFF = "This is turned off in the agent's settings.";
export const UNLOADED = "Trustme is restarting, so nothing was done. Try again in a moment.";

/**
 * An Agent whose rules allow everything (`trustme`, `general`) would send without a question. The denies its folder's
 * agent gives it (agents/register.ts) miss the Agents OpenCode adds afterwards (`.opencode/agents/*.md`), so the
 * switches are read again here, on every call. A folder without a valid entry has them off.
 */
export function holdToSettings(
  ctx: Pick<Plugin.Context, "location" | "permission">,
  { settingsFile, agentsDir }: TrustmeToolsOptions,
) {
  return ctx.permission.hook("evaluate", (event) => {
    if (event.effect === "allow" && ACTING_TOOLS.has(event.action)) event.effect = "ask";
    const on = SWITCHES.get(event.action);
    if (!on || event.effect === "deny" || !agentsDir) return;
    const id = agentFolderOf(ctx.location.directory, agentsDir)?.id;
    const entry = settingsFile && readTrustmeAgents(settingsFile).find((agent) => agent.id === id);
    if (entry && webAndImages(entry.permissions)[on]) return;
    event.effect = "deny";
    event.message = TURNED_OFF;
  });
}

/**
 * The context the plugin's tools get. A step that is running when OpenCode unloads the plugin keeps the plugin's tools
 * after its hooks are gone, so from then on nothing they ask for is allowed: not a call that comes later, and not one
 * whose answer was on its way.
 */
export function refuseOnceUnloaded(ctx: Plugin.Context): {
  ctx: Plugin.Context;
  unload: () => void;
} {
  let unloaded = false;
  const check = () => {
    if (unloaded) throw new Error(UNLOADED);
  };
  return {
    ctx: {
      ...ctx,
      permission: {
        ...ctx.permission,
        async assert(...request) {
          check();
          await ctx.permission.assert(...request);
          check();
        },
      },
    },
    unload() {
      unloaded = true;
    },
  };
}
