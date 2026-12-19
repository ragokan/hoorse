// `work.state`: the Work card's live state RPC. Answers the record's links from the process-wide gh
// cache and the session folder's repository state from git; a gh or git failure is an answer, not
// an exception. Only an unknown session, an unreachable own service or a cancelled call is a
// policy refusal.
import type { Plugin } from "@opencode/plugin";
import type { RpcHandlers } from "@opencode/plugin/promise/rpc";
import type { RpcContribution } from "../index";
import { ownService, OwnServiceError, type OwnServiceClient } from "../runtime/own-service";
import { isRecord } from "../shared/record";
import { ghStatus } from "./gh";
import { workStateMethods } from "./rpc";
import { createWorkState, WorkStateError, type WorkStateDeps } from "./state";

export interface WorkStateOptions {
  ownService?: () => Promise<Pick<OwnServiceClient, "session">>;
  ghStatus?: (signal?: AbortSignal) => Promise<"ok" | "missing" | "signed-out">;
  now?: () => number;
}

/** `work.state` with the real own service and gh status; tests inject either. */
export function workStateDeps(_ctx: Plugin.Context, options: WorkStateOptions = {}): WorkStateDeps {
  const client = options.ownService ?? ownService;
  return {
    ownService: async () => {
      const service = await client();
      return { session: service.session };
    },
    ghStatus: options.ghStatus ?? ghStatus,
    now: options.now,
  };
}

const methods = {
  "work.state": workStateMethods["work.state"],
} as const;

export function createWorkStateRpc(
  ctx: Plugin.Context,
  options: WorkStateOptions = {},
): RpcContribution {
  const handler = createWorkState(workStateDeps(ctx, options));
  const handlers: RpcHandlers<{
    id: "opencode-improved";
    methods: typeof methods;
    events: {};
  }> = {
    "work.state": async (input, context) => {
      try {
        if (!isRecord(input) || typeof input.sessionID !== "string")
          throw new WorkStateError("session_not_found", "Session not found");
        return await handler({ sessionID: input.sessionID }, context.signal);
      } catch (error) {
        if (error instanceof WorkStateError)
          return context.error("work.policy", error.message, { code: error.code });
        if (error instanceof OwnServiceError)
          return context.error("work.policy", error.code, { code: error.code });
        if (context.signal.aborted)
          return context.error("work.policy", "The work state read was cancelled", {
            code: "cancelled",
          });
        throw error;
      }
    },
  };
  return { methods, handlers };
}
