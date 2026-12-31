// `work.state`: the Work card's live state RPC. Answers the record's links from the process-wide gh
// cache and the session folder's repository state from git; a gh or git failure is an answer, not
// an exception. Only an unknown session, an unreachable own service or a cancelled call is a
// policy refusal.
import type { RpcCallContext } from "@opencode/plugin/promise/rpc";
import type { RpcContribution } from "../index";
import { ownService, OwnServiceError, type OwnServiceClient } from "../runtime/own-service";
import { area } from "../runtime/rpc";
import { ghStatus } from "./gh";
import { workPolicyErrors, workStateMethods } from "./rpc";
import { createWorkState, WorkStateError, type WorkStateDeps } from "./state";

export interface WorkStateOptions {
  ownService?: () => Promise<Pick<OwnServiceClient, "session">>;
  ghStatus?: (signal?: AbortSignal) => Promise<"ok" | "missing" | "signed-out">;
  now?: () => number;
}

/** `work.state` with the real own service and gh status; tests inject either. */
export function workStateDeps(options: WorkStateOptions = {}): WorkStateDeps {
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

type PolicyContext = RpcCallContext<{ input: {}; output: {}; errors: typeof workPolicyErrors }>;

/** Runs a Work call; an error it can end with becomes a policy refusal, any other is rethrown. */
export async function workPolicy<T>(
  context: PolicyContext,
  cancelled: string,
  run: () => Promise<T>,
) {
  try {
    return await run();
  } catch (error) {
    if (error instanceof WorkStateError)
      return context.error("work.policy", error.message, { code: error.code });
    if (error instanceof OwnServiceError)
      return context.error("work.policy", error.code, { code: error.code });
    if (context.signal.aborted)
      return context.error("work.policy", cancelled, { code: "cancelled" });
    throw error;
  }
}

export function createWorkStateRpc(options: WorkStateOptions = {}): RpcContribution {
  const state = createWorkState(workStateDeps(options));
  return area(workStateMethods, {
    "work.state": (input, context) =>
      workPolicy(context, "The work state read was cancelled", () => state(input, context.signal)),
  });
}
