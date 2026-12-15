import "@hoorse/protocol/arktype.config";
import { type } from "arktype";
import { DaemonPermissionSchema } from "./daemon-permissions.js";

/**
 * How an app names itself in hello, for a host's Devices page. Every field is optional and loose:
 * a hello that fails validation closes the socket, so a platform an older daemon doesn't know must
 * not be an enum here. The app clamps the strings below these bounds.
 */
export const HelloClientInfoSchema = type({
  "name?": "string <= 256",
  "platform?": "string <= 64",
  "osVersion?": "string <= 128",
});
export type HelloClientInfo = typeof HelloClientInfoSchema.infer;

/**
 * How the client's socket reaches the daemon. `tunnel` is an encrypted route arriving from
 * loopback, as through cloudflared; plain loopback is `local`. An older app
 * rejects a list holding a value it doesn't know, so add a reader before a new value.
 */
export const ConnectedClientRouteSchema = type(
  "'local' | 'lan' | 'tailscale' | 'tunnel' | 'other'",
);
export type ConnectedClientRoute = typeof ConnectedClientRouteSchema.infer;

/**
 * One admitted client connection, as the client describes itself: the daemon strips hidden
 * characters but cannot check the description. It carries no credential, client id or address.
 */
export const ConnectedClientSchema = type({
  /** The daemon's opaque id for the connection; it grants nothing. */
  id: "string",
  /** The connection the subscribing socket belongs to. */
  current: "boolean",
  name: "string | null",
  platform: "string | null",
  osVersion: "string | null",
  clientType: "'mobile' | 'browser' | 'cli' | 'mcp'",
  appVersion: "string | null",
  route: ConnectedClientRouteSchema,
  encrypted: "boolean",
  permissions: DaemonPermissionSchema.array(),
  /** Epoch milliseconds of the connection's first hello. */
  connectedAt: "number",
  /** Open sockets; 0 while the daemon holds the connection for its client to come back. */
  sockets: "number.integer >= 0 & number.safe",
});
export type ConnectedClient = typeof ConnectedClientSchema.infer;

/** The most entries a list carries; the daemon keeps the caller and live clients first. */
export const MAX_CONNECTED_CLIENTS = 1024;
const ConnectedClientListSchema = ConnectedClientSchema.array().atMostLength(MAX_CONNECTED_CLIENTS);

export const ConnectedClientsInboundSchemas = [
  type({ type: "'daemon.clients.subscribe.request'", requestId: "string" }),
] as const;
export const ConnectedClientsOutboundSchemas = [
  type({
    type: "'daemon.clients.subscribe.response'",
    payload: {
      requestId: "string",
      subscriptionId: "string",
      clients: ConnectedClientListSchema,
    },
  }),
  type({
    type: "'daemon.clients.changed'",
    payload: { subscriptionId: "string", clients: ConnectedClientListSchema },
  }),
] as const;
