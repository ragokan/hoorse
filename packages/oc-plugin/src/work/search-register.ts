// `work.search` and `work.resolve`: the composer's `#` shortcut. Like `work.state` they answer from
// gh and git and never throw for either; an unknown session or a cancelled call is a policy refusal.
import type { Plugin } from "@opencode/plugin";
import type { RpcHandlers } from "@opencode/plugin/promise/rpc";
import type { RpcContribution } from "../index";
import { OwnServiceError } from "../runtime/own-service";
import { isRecord } from "../shared/record";
import { workStateDeps, type WorkStateOptions } from "./register";
import { createWorkSearch } from "./search";
import { workSearchMethods } from "./search-rpc";
import type { WorkSearchRequest } from "./search-shared";
import { WorkStateError } from "./state";

function isSearch(input: unknown): input is WorkSearchRequest {
  return (
    isRecord(input) &&
    typeof input.query === "string" &&
    ("folder" in input ? typeof input.folder === "string" : typeof input.sessionID === "string")
  );
}

function isResolve(input: unknown): input is { sessionID: string; numbers: number[] } {
  return (
    isRecord(input) &&
    typeof input.sessionID === "string" &&
    Array.isArray(input.numbers) &&
    input.numbers.every(Number.isInteger)
  );
}

/** What a policy refusal says for an error a call ended with; undefined for any other (it is rethrown). */
function refusal(
  error: unknown,
  signal: AbortSignal,
): { message: string; code: string } | undefined {
  if (error instanceof WorkStateError) return { message: error.message, code: error.code };
  if (error instanceof OwnServiceError) return { message: error.code, code: error.code };
  if (signal.aborted) return { message: "The GitHub read was cancelled", code: "cancelled" };
  return undefined;
}

export function createWorkSearchRpc(
  ctx: Plugin.Context,
  options: WorkStateOptions = {},
): RpcContribution {
  const { search, resolve } = createWorkSearch(workStateDeps(ctx, options));
  const handlers: RpcHandlers<{
    id: "opencode-improved";
    methods: typeof workSearchMethods;
    events: {};
  }> = {
    "work.search": async (input, context) => {
      try {
        if (!isSearch(input)) throw new WorkStateError("session_not_found", "Session not found");
        return await search(input, context.signal);
      } catch (error) {
        const refused = refusal(error, context.signal);
        if (refused) return context.error("work.policy", refused.message, { code: refused.code });
        throw error;
      }
    },
    "work.resolve": async (input, context) => {
      try {
        if (!isResolve(input)) throw new WorkStateError("session_not_found", "Session not found");
        return await resolve(input, context.signal);
      } catch (error) {
        const refused = refusal(error, context.signal);
        if (refused) return context.error("work.policy", refused.message, { code: refused.code });
        throw error;
      }
    },
  };
  return { methods: workSearchMethods, handlers };
}
