// `work.search` and `work.resolve`: the composer's `#` shortcut. Like `work.state` they answer from
// gh and git and never throw for either; an unknown session or a cancelled call is a policy refusal.
import type { RpcContribution } from "../index";
import { area } from "../runtime/rpc";
import { workPolicy, workStateDeps, type WorkStateOptions } from "./register";
import { createWorkSearch } from "./search";
import { workSearchMethods } from "./search-rpc";

const CANCELLED = "The GitHub read was cancelled";

export function createWorkSearchRpc(options: WorkStateOptions = {}): RpcContribution {
  const { search, resolve } = createWorkSearch(workStateDeps(options));
  return area(workSearchMethods, {
    "work.search": (input, context) =>
      workPolicy(context, CANCELLED, () => search(input, context.signal)),
    "work.resolve": (input, context) =>
      workPolicy(context, CANCELLED, () => resolve(input, context.signal)),
  });
}
