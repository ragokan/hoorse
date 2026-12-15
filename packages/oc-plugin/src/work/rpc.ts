// The `work.state` method, shared by the part that answers it and the TUI that asks. P2 tightens the
// output schema to the types in ./shared.ts; the TS types stay the contract.
import type { WorkStateRequest, WorkStateResponse } from "./shared";

export type { WorkStateRequest, WorkStateResponse };

export const workStateMethods = {
  "work.state": {
    input: {
      type: "object",
      additionalProperties: false,
      required: ["sessionID"],
      properties: { sessionID: { type: "string", minLength: 1 } },
    },
    output: { type: "object", additionalProperties: true },
  },
} as const;

/** The method alone, for `client.rpc(…)`: the server registers it with the other areas' methods. */
export const WorkStateRpc = {
  id: "opencode-improved",
  methods: workStateMethods,
  events: {},
} as const;
