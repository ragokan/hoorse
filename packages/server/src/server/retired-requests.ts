import type { SessionOutboundMessage } from "@hoorse/protocol/messages";

const FILE_EDITING_REMOVED = "Files are read-only in this version of Hoorse. Update the app.";

/** Refuses a known request for a removed variant, such as creating a file. */
export function unsupportedRequest(request: {
  type: string;
  requestId: string;
}): SessionOutboundMessage {
  return {
    type: "rpc_error",
    payload: {
      requestId: request.requestId,
      requestType: request.type,
      error: FILE_EDITING_REMOVED,
      code: "unsupported",
    },
  };
}

const OPENCODE_SERVICE_REQUESTS = new Set([
  "opencode.service.get_status.request",
  "opencode.service.prepare_quit.request",
  "opencode.service.cancel_quit.request",
  "opencode.service.quit.request",
  "opencode.service.restart.request",
  "opencode.service.stop.request",
  "opencode.service.start.request",
]);

const SESSION_MARK_REQUESTS = new Set([
  "sessions.done.subscribe.request",
  "sessions.done.mark.request",
  "sessions.pins.subscribe.request",
  "sessions.pins.set.request",
  "sessions.pins.move.request",
]);

const AZURE_COSTS_REQUESTS = new Set(["azure.costs.get.request"]);

export function retiredRequestMessage(type: string): string | undefined {
  if (SESSION_MARK_REQUESTS.has(type))
    return "Session pins and Done now use OpenCode. Update the app.";
  if (AZURE_COSTS_REQUESTS.has(type))
    return "Hoorse no longer reads Azure usage costs. Update the app.";
  return OPENCODE_SERVICE_REQUESTS.has(type)
    ? "Hoorse no longer manages OpenCode. Restart it with opencode service restart."
    : undefined;
}
