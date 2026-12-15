import { type } from "arktype";
import { WSOutboundMessageSchema, type WSOutboundMessage } from "../messages.js";

export type WSOutboundValidation =
  | { success: true; data: WSOutboundMessage }
  | { success: false; error: type.errors };

// The precompiled union checks `type`, then the session message's own `type`, and calls one function
// for that message (docs/protocol-validation.md#runtime-path). The result is new wherever the input
// had undeclared keys or a default applied; anything unchanged is shared with the input.
export function validateWSOutboundMessage(input: unknown): WSOutboundValidation {
  const data = WSOutboundMessageSchema(input);
  return data instanceof type.errors ? { success: false, error: data } : { success: true, data };
}
