import { buildDaemonWebSocketUrl, normalizeHostPort } from "./daemon-endpoints.js";

/** Where a client dials a daemon's own listen address: a WebSocket URL, and the socket path for a socket. */
export interface HostTarget {
  url: string;
  socketPath?: string;
}

/**
 * A daemon's published listen address: `host:port`, a port, `unix://` or a socket path. Errors
 * never echo the input.
 */
export function parseHostTarget(input: string): HostTarget {
  try {
    return parse(input.trim());
  } catch {
    throw Object.assign(new Error("Invalid host connection. Use host:port or unix://."), {
      code: "invalid_connection",
    });
  }
}
function parse(input: string): HostTarget {
  if (!input) throw new Error("empty");
  if (input.startsWith("unix://") || input.startsWith("/") || input.startsWith("~")) {
    const socketPath = input.replace(/^unix:\/\//, "");
    if (!socketPath || socketPath === "~") throw new Error("empty socket");
    return { socketPath, url: `ws+unix://${socketPath}:/ws` };
  }
  const endpoint = validatedEndpoint(/^\d+$/.test(input) ? `127.0.0.1:${input}` : input);
  return { url: buildDaemonWebSocketUrl(endpoint, { useTls: false }) };
}

/** A bare endpoint has exactly one authority. */
function validatedEndpoint(input: string): string {
  if (!/^(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]*|\[[0-9a-fA-F:.]+\]):[0-9]{1,5}$/.test(input))
    throw new Error("Invalid endpoint");
  // URL parsing validates IPv6 literals and rejects invalid authority/port encodings.
  const url = new URL(`http://${input}`);
  if (!url.hostname) throw new Error("Missing endpoint host");
  return normalizeHostPort(input);
}
