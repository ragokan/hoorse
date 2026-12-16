// The one work op the TUI calls over RPC: dismissing a `needs_user` item. The server's
// `annotations.apply` accepts it beside the annotation ops; this client definition keeps the
// call typed without importing the server's ArkType schema.
import { WORK_LIMITS } from "../work/shared";

export const NeedsResolveRpc = {
  id: "opencode-improved",
  methods: {
    "annotations.apply": {
      input: {
        type: "object",
        additionalProperties: false,
        required: ["sessionID", "ops"],
        properties: {
          sessionID: { type: "string", minLength: 1 },
          ops: {
            type: "array",
            minItems: 1,
            items: {
              type: "object",
              additionalProperties: false,
              required: ["op", "id"],
              properties: {
                op: { const: "needs.resolve" },
                id: { type: "string", minLength: 1, maxLength: WORK_LIMITS.title + 64 },
              },
            },
          },
        },
      },
      output: { type: "object", additionalProperties: true },
    },
  },
  events: {},
} as const;
