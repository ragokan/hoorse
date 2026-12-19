import type { Plugin } from "@opencode/plugin";
import type { Registration } from "@opencode/plugin/promise/registration";

/**
 * `subagent_send` steers or answers a descendant. A request that has no `subagent` tool belongs to
 * a session that cannot have one (OpenCode hides the tool at its depth limit), so the tool could
 * only refuse there and its 1.2k characters are dead weight in every request of every such child.
 * A child still replies to its parent through its final answer, the question tool and
 * `peer_send`, none of which this touches.
 *
 * Same mechanism as `registerWorkRootOnly`: OpenCode builds each request's tool list from this
 * hook's `tools` after every plugin ran, and refuses a call to a tool the request left out. Compaction
 * and generate requests share the main turn's tools, so they lose it too and keep its prefix.
 */
export async function registerSendWithSubagent(ctx: Plugin.Context) {
  const registrations: Registration[] = [];
  const hide = (event: { tools: Record<string, unknown> }) => {
    if (!event.tools.subagent) delete event.tools.subagent_send;
  };
  for (const kind of ["context", "compaction", "generate"] as const)
    registrations.push(await ctx.session.hook(kind, hide));
  return async () => {
    await Promise.all(registrations.map((registration) => registration.dispose()));
  };
}
