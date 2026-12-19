import type { Plugin } from "@opencode/plugin";
import type { SessionContext } from "@opencode/plugin/promise/session";
import type { Registration } from "@opencode/plugin/promise/registration";
import { Effect } from "effect";
import { diagnosticReason } from "../runtime/problems";
import { WORK_TOOL_NAMES } from "./tools";

/**
 * The Work card belongs to root sessions: a subagent never sees the Work tools, so it can't file a
 * need or link an item, and `registerWorkGuidance`, which only speaks to a request that still has
 * `needs_user`, says nothing to it. A subagent asks its parent with the question tool instead.
 *
 * OpenCode builds each request's tool list from this hook's `tools` after every plugin ran, and
 * refuses a call to a tool the request left out ("Tool is not available for this request"), so the
 * model neither sees the tools nor can force a call. Compaction and generate requests share the main
 * turn's tools, so they lose the same ones and keep its prompt-cache prefix.
 *
 * Register it before `registerWorkGuidance`: hooks run in registration order, and the guidance
 * reads the tools this one left. A session lookup or tools read that fails hides the tools: the card is the root's.
 */
export async function registerWorkRootOnly(ctx: Plugin.Context) {
  const registrations: Registration[] = [];
  const hide = async (event: SessionContext) => {
    // OpenCode stops a request's hooks at the first that throws, so nothing here may throw: the
    // guidance and every later plugin's hook still run.
    try {
      if (!WORK_TOOL_NAMES.some((name) => event.tools[name])) return;
      const session = await ctx.session.get({ sessionID: event.sessionID });
      if (session.parentID === undefined) return;
    } catch (error) {
      Effect.runSync(
        Effect.logWarning({ code: "work.root_only_failed", reason: diagnosticReason(error) }),
      );
    }
    for (const name of WORK_TOOL_NAMES) delete event.tools[name];
  };
  for (const kind of ["context", "compaction", "generate"] as const)
    registrations.push(await ctx.session.hook(kind, hide));
  return async () => {
    await Promise.all(registrations.map((registration) => registration.dispose()));
  };
}
