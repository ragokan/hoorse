// The `work.search` and `work.resolve` methods of the composer's `#` shortcut, typed by ./search-shared.ts.
import { answer, input } from "../runtime/rpc";
import {
  HASH_SEARCH,
  type WorkResolveRequest,
  type WorkResolveResponse,
  type WorkSearchRequest,
  type WorkSearchResponse,
} from "./search-shared";
import { workPolicyErrors } from "./rpc";

const text = { type: "string", minLength: 1 } as const;

export const workSearchMethods = {
  "work.search": {
    // One of the two: the session's folder is read, or the absolute `folder` on the host. The search refuses neither.
    input: input<WorkSearchRequest>({
      type: "object",
      additionalProperties: false,
      required: ["query"],
      properties: { sessionID: text, folder: text, query: { type: "string", maxLength: 100 } },
    }),
    output: answer<WorkSearchResponse>(),
    errors: workPolicyErrors,
  },
  "work.resolve": {
    input: input<WorkResolveRequest>({
      type: "object",
      additionalProperties: false,
      required: ["sessionID", "numbers"],
      properties: {
        sessionID: text,
        numbers: {
          type: "array",
          maxItems: HASH_SEARCH.maxNumbers,
          items: { type: "integer", minimum: 1 },
        },
      },
    }),
    output: answer<WorkResolveResponse>(),
    errors: workPolicyErrors,
  },
} as const;
