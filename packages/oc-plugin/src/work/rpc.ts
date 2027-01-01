// The `work.state` method, shared by the part that answers it and the TUI that asks. ./shared.ts types both sides.
import { answer, input } from "../runtime/rpc";
import type { WorkStateRequest, WorkStateResponse } from "./shared";

export type { WorkStateRequest, WorkStateResponse };

const text = { type: "string", minLength: 1 } as const;

export const workPolicyErrors = {
  "work.policy": {
    type: "object",
    additionalProperties: false,
    required: ["code"],
    properties: { code: text },
  },
} as const;

export const workStateMethods = {
  "work.state": {
    input: input<WorkStateRequest>({
      type: "object",
      additionalProperties: false,
      required: ["sessionID"],
      properties: { sessionID: text },
    }),
    output: answer<WorkStateResponse>(),
    errors: workPolicyErrors,
  },
} as const;

/** The method alone, for `client.rpc(…)`: the server registers it with the other areas' methods. */
export const WorkStateRpc = {
  id: "opencode-improved",
  methods: workStateMethods,
  events: {},
} as const;
