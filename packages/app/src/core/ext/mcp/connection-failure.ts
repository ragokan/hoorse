import type { McpServer } from "@opencode/client";

export interface NotRunning {
  /** `host:port` the definition points at. */
  endpoint: string;
  /** The native error, unchanged. */
  detail: string;
}

// Native status carries only the flattened error text. Bun's fetch reports a refused connection
// as `ECONNREFUSED: Unable to connect. ...`; wrapped forms keep that text. Match the transport's
// own wording, not the bare code: a running server can relay its upstream's `ECONNREFUSED` in a
// JSON-RPC error, and the bare "Unable to connect" hint is not specific to a refusal.
const REFUSED = /\bECONNREFUSED: Unable to connect\b/;
// A server that answered with an HTTP error is running, whatever its upstream reported.
const HTTP_ANSWER = /\bHTTP \d{3}\b/;

/**
 * A remote server whose endpoint refused the connection: nothing listens at its port. A local
 * command, a missing URL, and every other failure stay with the native error.
 */
export function notRunning(
  connection: McpServer["status"] | undefined,
  definition: Record<string, unknown>,
): NotRunning | undefined {
  if (connection?.status !== "failed") return undefined;
  const detail = connection.error;
  if (!REFUSED.test(detail) || HTTP_ANSWER.test(detail)) return undefined;
  const endpoint = remoteEndpoint(definition);
  return endpoint ? { endpoint, detail } : undefined;
}

/** Native status is shared by Settings, New session and the session composer. */
export function connectionStatus({
  enabled,
  connection,
  definition = {},
}: {
  enabled: boolean;
  connection: McpServer["status"] | null | undefined;
  definition?: Record<string, unknown>;
}): { label: string; detail?: string; endpoint?: string } {
  if (!enabled) return { label: "Disabled" };
  const stopped = notRunning(connection ?? undefined, definition);
  if (stopped) return { label: "Not running", ...stopped };
  switch (connection?.status) {
    case "connected":
      return { label: "Connected" };
    case "pending":
      return { label: "Connecting…" };
    case "failed":
      return {
        label: connection.error.startsWith("MCP server session expired: ") ? "Expired" : "Failed",
        detail: connection.error,
      };
    case "needs_auth":
      return { label: "Sign-in required", detail: connection.error };
    case "disabled":
      return { label: "Disabled" };
    default:
      return { label: "Connection unavailable" };
  }
}

function remoteEndpoint(definition: Record<string, unknown>): string | undefined {
  if (definition.type !== "remote" || typeof definition.url !== "string") return undefined;
  try {
    const url = new URL(definition.url);
    return `${url.hostname}:${url.port || (url.protocol === "https:" ? "443" : "80")}`;
  } catch {
    return undefined;
  }
}
