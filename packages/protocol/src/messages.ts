import "@hoorse/protocol/arktype.config";
import {
  MachineSnapshotRequest,
  MachineSnapshotResponse,
  MachineIconRequest,
  MachineIconResponse,
  MachineListRequest,
  MachineListResponse,
  MachineRemoteSnapshotRequest,
  MachineRemoteSnapshotResponse,
} from "./machine.js";
import { OpenDesignUsageRequest, OpenDesignUsageResponse } from "./opendesign.js";
import { GitInboundSchemas, GitOutboundSchemas } from "./git.js";
import { ProblemEntrySchema } from "./problem-log.js";
import { OpenCodeInboundSchemas, OpenCodeOutboundSchemas } from "./opencode/index.js";

import { type } from "arktype";
import { codePointLength } from "./arktype.js";
import { DaemonPermissionSchema } from "./daemon-permissions.js";
import {
  ConnectedClientsInboundSchemas,
  ConnectedClientsOutboundSchemas,
  HelloClientInfoSchema,
} from "./connected-clients.js";

export {
  DAEMON_PERMISSIONS,
  DaemonPermissionSchema,
  OWNER_PERMISSIONS,
  type DaemonPermission,
} from "./daemon-permissions.js";

export const MutableDaemonConfigSchema = type({
  "hostnames?": "true | string[]",
  "cors?": { allowedOrigins: "string[]" },
});

export type MutableDaemonConfig = typeof MutableDaemonConfigSchema.infer;

export const UploadedFileAttachmentSchema = type({
  type: "'uploaded_file'",
  id: "string",
  fileName: "string",
  mimeType: "string",
  size: "number.integer >= 0 & number.safe",
  path: "string",
});

export const DaemonGetStatusRequestSchema = type({
  type: "'daemon.get_status.request'",
  requestId: "string",
});

export const DaemonConfigReloadRequestSchema = type({
  type: "'daemon.config.reload.request'",
  requestId: "string",
});

export const ProblemLogTargetSchema = type.or(
  { kind: "'daemon'" },
  // Older apps kept client logs on the daemon. Accepted so their deletes answer; it names
  // nothing any more.
  { kind: "'client'", clientId: "string" },
);

export const DaemonLogsListRequestSchema = type({
  type: "'daemon.logs.list.request'",
  requestId: "string",
});

export const DaemonLogsDeleteRequestSchema = type({
  type: "'daemon.logs.delete.request'",
  requestId: "string",
  log: ProblemLogTargetSchema,
  ids: "string[]",
});

export const DaemonLogsClearRequestSchema = type({
  type: "'daemon.logs.clear.request'",
  requestId: "string",
  "log?": ProblemLogTargetSchema,
});

export const GetDaemonConfigRequestMessageSchema = type({
  type: "'get_daemon_config_request'",
  requestId: "string",
});

export const DirectorySuggestionsRequestSchema = type({
  type: "'directory_suggestions_request'",
  query: "string",
  "cwd?": "string",
  "includeFiles?": "boolean",
  "includeDirectories?": "boolean",
  "matchMode?": "'fuzzy' | 'suffix'",
  "limit?": "1 <= number.integer <= 100",
  requestId: "string",
});

const FileExplorerEntrySchema = type({
  name: "string",
  path: "string",
  kind: "'file' | 'directory'",
  size: "number",
  modifiedAt: "string",
});

const FileExplorerFileSchema = type({
  path: "string",
  kind: "'text' | 'image' | 'binary'",
  encoding: "'utf-8' | 'base64' | 'none'",
  "content?": "string",
  "mimeType?": "string",
  size: "number",
  modifiedAt: "string",
  "revision?": "string",
});

const FileExplorerDirectorySchema = type({
  path: "string",
  entries: FileExplorerEntrySchema.array(),
});

export const FileExplorerRequestSchema = type({
  type: "'file_explorer_request'",
  cwd: "string",
  "path?": "string",
  mode: "'list' | 'file'",
  requestId: "string",
  "acceptBinary?": "boolean",
  "maxBytes?": "number.integer > 0 & number.safe",
});

export const FileVersionSchema = type.or(
  {
    status: "'ready'",
    cwd: "string",
    path: "string",
    size: "number.integer >= 0 & number.safe",
    modifiedAt: "string",
    "revision?": "string",
    // Classified from the extension and the first bytes, so a client can choose how to open the
    // file before reading it.
    kind: "'text' | 'image' | 'binary'",
    mimeType: "string",
  },
  {
    status: "'missing'",
    cwd: "string",
    path: "string",
  },
  {
    status: "'error'",
    cwd: "string",
    path: "string",
    error: "string",
  },
);

export const FileSubscribeRequestSchema = type({
  type: "'fs.file.subscribe.request'",
  cwd: "string",
  path: "string",
  "subscriptionId?": "string",
  requestId: "string",
});

export const FileEntryCreateRequestSchema = type({
  type: "'fs.entry.create.request'",
  cwd: "string",
  parentPath: "string",
  name: "string",
  kind: "'file' | 'directory'",
  requestId: "string",
});

export const FileEntryDeleteRequestSchema = type({
  type: "'fs.entry.delete.request'",
  cwd: "string",
  path: "string",
  requestId: "string",
});

export const FileDownloadTokenRequestSchema = type({
  type: "'file_download_token_request'",
  cwd: "string",
  path: "string",
  requestId: "string",
});

export const FileUploadRequestSchema = type({
  type: "'file.upload.request'",
  fileName: "string > 0",
  mimeType: "string > 0",
  size: "number.integer >= 0 & number.safe",
  modifiedAt: "string",
  requestId: "string",
});

export const ClientHeartbeatMessageSchema = type({
  type: "'client_heartbeat'",
  deviceType: "'web' | 'mobile'",
  "focusedSessionID?": "string",
  lastActivityAt: "string",
  appVisible: "boolean",
  "completionNotifications?": "boolean",
  "appVisibilityChangedAt?": "string",
  // The Board's alerts on this device (Sources › This device); old daemons drop the key.
  "boardNotifications?": "boolean",
});

// Additive, unsolicited daemon-owned completion delivery; old peers never request it.
export const CompletionNotificationMessageSchema = type({
  type: "'notifications.completion'",
  payload: {
    turnId: "1 <= string <= 512",
    notification: {
      title: "string <= 2048",
      body: "string <= 2048",
      data: {
        serverId: "1 <= string <= 256",
        sessionID: "1 <= string <= 256",
      },
    },
  },
});
export type CompletionNotificationMessage = typeof CompletionNotificationMessageSchema.infer;

// Additive, unsolicited daemon-owned Board alert (checks failing, changes or a review requested); old peers never
// request it. `board` is the item's canonical ref, which the app opens on the Board.
export const BoardNotificationMessageSchema = type({
  type: "'notifications.board'",
  payload: {
    id: "1 <= string <= 512",
    notification: {
      title: "string <= 2048",
      body: "string <= 2048",
      data: {
        serverId: "1 <= string <= 256",
        board: "1 <= string <= 300",
      },
    },
  },
});
export type BoardNotificationMessage = typeof BoardNotificationMessageSchema.infer;

export const PingMessageSchema = type({
  type: "'ping'",
  requestId: "string",
  "clientSentAt?": "number.integer & number.safe",
});

export const RegisterPushTokenMessageSchema = type({
  type: "'register_push_token'",
  token: "string",
  // Push this token the Board's alerts; old daemons drop the key.
  "boardAlerts?": "boolean",
});

export const PushUnregisterRequestSchema = type({
  type: "'push.unregister.request'",
  token: "string",
  requestId: "string",
});

export const PushUnregisterResponseSchema = type({
  type: "'push.unregister.response'",
  payload: {
    requestId: "string",
  },
});

export const SubscriptionReleaseRequestSchema = type({
  type: "'subscription.release.request'",
  requestId: "string",
  subscriptionId: "string",
});

export const SubscriptionReleaseResponseSchema = type({
  type: "'subscription.release.response'",
  payload: { requestId: "string", subscriptionId: "string" },
});

export const RestartServerRequestMessageSchema = type({
  type: "'restart_server_request'",
  "reason?": "string",
  requestId: "string",
});
export const SessionInboundMessageSchema = type.or(
  ...ConnectedClientsInboundSchemas,
  ...OpenCodeInboundSchemas,
  RestartServerRequestMessageSchema,
  SubscriptionReleaseRequestSchema,
  DaemonGetStatusRequestSchema,
  MachineSnapshotRequest,
  MachineIconRequest,
  MachineListRequest,
  MachineRemoteSnapshotRequest,
  OpenDesignUsageRequest,
  ...GitInboundSchemas,
  DaemonConfigReloadRequestSchema,
  DaemonLogsListRequestSchema,
  DaemonLogsDeleteRequestSchema,
  DaemonLogsClearRequestSchema,
  GetDaemonConfigRequestMessageSchema,

  DirectorySuggestionsRequestSchema,
  FileExplorerRequestSchema,
  FileSubscribeRequestSchema,
  FileEntryCreateRequestSchema,
  FileEntryDeleteRequestSchema,
  FileDownloadTokenRequestSchema,
  FileUploadRequestSchema,
  ClientHeartbeatMessageSchema,
  PingMessageSchema,
  RegisterPushTokenMessageSchema,
  PushUnregisterRequestSchema,
);

export type SessionInboundMessage = typeof SessionInboundMessageSchema.infer;

// The trimmed text, or null for anything else: a hostname or version an older daemon sent as
// another type, blank or not at all.
const ServerInfoTextSchema = type("unknown").pipe((value): string | null => {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
});

// Keeps undeclared fields, as zod's passthrough did. An index signature beside a key's morph can't
// be precompiled, so the output type adds it.
export const ServerInfoStatusPayloadSchema = type({
  "+": "ignore",
  status: "'server_info'",
  serverId: type("string.trim").to("string > 0"),
  "hostname?": ServerInfoTextSchema,
  "version?": ServerInfoTextSchema,
  permissions: DaemonPermissionSchema.array(),
  /** The daemon's X25519 key for encrypted routes, as unpadded base64url. */
  "e2eePublicKey?": "string",
  /** Files' Delete moves entries to the Trash instead of deleting them permanently. */
  "deleteMovesToTrash?": "boolean",
}).pipe(
  (
    payload,
  ): typeof payload & {
    [key: string]: unknown;
    hostname: string | null;
    version: string | null;
  } => ({
    ...payload,
    hostname: payload.hostname ?? null,
    version: payload.version ?? null,
  }),
);

export const StatusMessageSchema = type({
  type: "'status'",
  // Allow additional fields
  payload: { "[string]": "unknown", status: "string" },
});

export const PongMessageSchema = type({
  type: "'pong'",
  payload: {
    requestId: "string",
    "clientSentAt?": "number.integer & number.safe",
    serverReceivedAt: "number.integer & number.safe",
    serverSentAt: "number.integer & number.safe",
  },
});

export const RpcErrorMessageSchema = type({
  type: "'rpc_error'",
  payload: {
    requestId: "string",
    "requestType?": "string",
    error: "string",
    "code?": "string",
  },
});

export const RestartRequestedStatusPayloadSchema = type({
  status: "'restart_requested'",
  clientId: "string",
  "reason?": "string",
  requestId: "string",
});

export type KnownStatusPayload = typeof RestartRequestedStatusPayloadSchema.infer;

export const GetDaemonConfigResponseMessageSchema = type({
  type: "'get_daemon_config_response'",
  payload: {
    "[string]": "unknown",
    requestId: "string",
    config: MutableDaemonConfigSchema,
  },
});

export const DaemonGetStatusResponseSchema = type({
  type: "'daemon.get_status.response'",
  payload: {
    "[string]": "unknown",
    requestId: "string",
    serverId: "string",
    "version?": "string | null",
    pid: "number",
    nodePath: "string",
    "startedAt?": "string | null",
    listen: "string | null",
    // Whether a client must send the daemon password. A daemon without one listens beyond
    // loopback only when config.json sets daemon.allowNetworkWithoutPassword.
    "passwordRequired?": "boolean",
    // Where the daemon accepts direct connections now. `kind` is loopback, lan, tailscale or
    // other (container bridges, other VPNs, public addresses); `interface` is null for a
    // configured host the machine doesn't list. Empty for a unix socket.
    "addresses?": [
      {
        address: "string",
        port: "number",
        kind: "string",
        interface: "string | null",
      },
      "[]",
    ],
  },
});

export const ProblemLogViewSchema = type({
  entries: ProblemEntrySchema.array(),
  /** Occurrences of new problems turned away because the log was full, since the last clear. */
  refused: "number.integer & number.safe",
  bytes: "number.integer & number.safe",
  maxBytes: "number.integer & number.safe",
});

export const DaemonLogsListResponseSchema = type({
  type: "'daemon.logs.list.response'",
  payload: {
    requestId: "string",
    daemon: ProblemLogViewSchema,
    /** Sent as `[]` today; stop sending it a release after every client reads it as optional. */
    "clients?": "unknown[]",
  },
});

export const DaemonLogsDeleteResponseSchema = type({
  type: "'daemon.logs.delete.response'",
  payload: {
    requestId: "string",
    deleted: "string[]",
  },
});

export const DaemonLogsClearResponseSchema = type({
  type: "'daemon.logs.clear.response'",
  payload: {
    requestId: "string",
  },
});

export const DaemonConfigReloadResponseSchema = type({
  type: "'daemon.config.reload.response'",
  payload: {
    "[string]": "unknown",
    requestId: "string",
    appliedPaths: "string[]",
    restartRequiredPaths: "string[]",
    overrideControlledPaths: "string[]",
  },
});

const DirectorySuggestionEntrySchema = type({
  path: "string",
  kind: "'file' | 'directory'",
});

export const DirectorySuggestionsResponseSchema = type({
  type: "'directory_suggestions_response'",
  payload: {
    directories: "string[]",
    entries: DirectorySuggestionEntrySchema.array().default(() => []),
    error: "string | null",
    requestId: "string",
  },
});

export const FileExplorerResponseSchema = type({
  type: "'file_explorer_response'",
  payload: {
    cwd: "string",
    path: "string",
    mode: "'list' | 'file'",
    directory: FileExplorerDirectorySchema.or("null"),
    file: FileExplorerFileSchema.or("null"),
    error: "string | null",
    "errorCode?": "string",
    requestId: "string",
  },
});

export const FileSubscribeResponseSchema = type({
  type: "'fs.file.subscribe.response'",
  payload: {
    subscriptionId: "string",
    initial: FileVersionSchema,
    requestId: "string",
  },
});

export const FileEntryCreateResponseSchema = type({
  type: "'fs.entry.create.response'",
  payload: {
    cwd: "string",
    parentPath: "string",
    path: "string | null",
    success: "boolean",
    error: "string | null",
    requestId: "string",
  },
});

export const FileEntryDeleteResponseSchema = type({
  type: "'fs.entry.delete.response'",
  payload: {
    cwd: "string",
    path: "string",
    success: "boolean",
    error: "string | null",
    requestId: "string",
  },
});

export const FileUpdateSchema = type({
  type: "'fs.file.update'",
  payload: {
    subscriptionId: "string",
    version: FileVersionSchema,
  },
});

export const FileDownloadTokenResponseSchema = type({
  type: "'file_download_token_response'",
  payload: {
    cwd: "string",
    path: "string",
    token: "string | null",
    fileName: "string | null",
    mimeType: "string | null",
    size: "number | null",
    error: "string | null",
    requestId: "string",
  },
});

export const FileUploadResponseSchema = type({
  type: "'file.upload.response'",
  payload: {
    requestId: "string",
    file: UploadedFileAttachmentSchema.or("null"),
    error: "string | null",
  },
});

export const SessionOutboundMessageSchema = type.or(
  ...ConnectedClientsOutboundSchemas,
  CompletionNotificationMessageSchema,
  BoardNotificationMessageSchema,
  ...OpenCodeOutboundSchemas,
  SubscriptionReleaseResponseSchema,
  StatusMessageSchema,
  PongMessageSchema,
  PushUnregisterResponseSchema,
  RpcErrorMessageSchema,
  DaemonGetStatusResponseSchema,
  MachineSnapshotResponse,
  MachineIconResponse,
  MachineListResponse,
  MachineRemoteSnapshotResponse,
  OpenDesignUsageResponse,
  ...GitOutboundSchemas,
  DaemonConfigReloadResponseSchema,
  DaemonLogsListResponseSchema,
  DaemonLogsDeleteResponseSchema,
  DaemonLogsClearResponseSchema,
  GetDaemonConfigResponseMessageSchema,

  DirectorySuggestionsResponseSchema,
  FileExplorerResponseSchema,
  FileSubscribeResponseSchema,
  FileEntryCreateResponseSchema,
  FileEntryDeleteResponseSchema,
  FileUpdateSchema,
  FileDownloadTokenResponseSchema,
  FileUploadResponseSchema,
);

export type SessionOutboundMessage = typeof SessionOutboundMessageSchema.infer;

export type ServerInfoStatusPayload = typeof ServerInfoStatusPayloadSchema.infer;

export const WSPingMessageSchema = type({
  type: "'ping'",
});

export const WSPongMessageSchema = type({
  type: "'pong'",
});

// zod's limit counted code points; a person types the password.
const HelloPasswordSchema = type("string").narrow(
  (password, ctx) => codePointLength(password) <= 4096 || ctx.mustBe("at most 4096 characters"),
);

export const WSHelloMessageSchema = type({
  type: "'hello'",
  "sessionPermissions?": DaemonPermissionSchema.array().atMostLength(64),
  clientId: "1 <= string <= 1024",
  clientType: "'mobile' | 'browser' | 'cli' | 'mcp'",
  protocolVersion: "number.integer & number.safe",
  "auth?": type.or(
    { kind: "'password'", password: HelloPasswordSchema },
    { kind: "'localCredential'", token: "string <= 1024" },
  ),
  "appVersion?": "string <= 256",
  /** The app's name for this device on the host's Devices page. Older daemons drop it. */
  "clientInfo?": HelloClientInfoSchema,
  /** A one-off connection that checks an address and closes. Devices leaves it out. */
  "check?": "boolean",
  /**
   * Text frame encodings this client reads (`binary-frames/compressed-text.ts`). Free strings, so a
   * later encoding never rejects the hello; older daemons drop the field and send plain text.
   */
  "compression?": type("string <= 64").array().atMostLength(8),
});

export const WSSessionInboundSchema = type({
  type: "'session'",
  message: SessionInboundMessageSchema,
});

export const WSSessionOutboundSchema = type({
  type: "'session'",
  message: SessionOutboundMessageSchema,
});

export const WSHelloRejectedMessageSchema = type({
  type: "'hello.rejected'",
  reason: "'password_required' | 'incorrect_password' | 'incompatible_protocol'",
  accepts: "'password'[]",
});

export const WSInboundMessageSchema = type.or(
  WSPingMessageSchema,
  WSHelloMessageSchema,
  WSSessionInboundSchema,
);

export const WSOutboundMessageSchema = type.or(
  WSPongMessageSchema,
  WSSessionOutboundSchema,
  WSHelloRejectedMessageSchema,
);

// Every session message's tag, for code that dispatches or authorizes by tag: a validator has no
// branches to read. Each record fails to compile when a message is added or removed without it.
const SESSION_INBOUND_TAGS = {
  client_heartbeat: true,
  "daemon.clients.subscribe.request": true,
  "daemon.config.reload.request": true,
  "daemon.get_status.request": true,
  "daemon.logs.clear.request": true,
  "daemon.logs.delete.request": true,
  "daemon.logs.list.request": true,
  directory_suggestions_request: true,
  "file.upload.request": true,
  file_download_token_request: true,
  file_explorer_request: true,
  "fs.entry.create.request": true,
  "fs.entry.delete.request": true,
  "fs.file.subscribe.request": true,
  get_daemon_config_request: true,
  "machine.icon.request": true,
  "machine.list.request": true,
  "machine.remote.snapshot.request": true,
  "git.repos.request": true,
  "git.status.request": true,
  "git.diff.request": true,
  "git.branches.request": true,
  "git.commits.request": true,
  "git.commitDiff.request": true,
  "git.stage.request": true,
  "git.unstage.request": true,
  "git.discard.request": true,
  "git.commit.request": true,
  "git.branch.checkout.request": true,
  "git.stash.request": true,
  "git.sync.request": true,
  "machine.snapshot.request": true,
  "usage.opendesign.get.request": true,
  "opencode.call.cancel.request": true,
  "opencode.call.request": true,
  "opencode.events.subscribe.request": true,
  ping: true,
  "push.unregister.request": true,
  register_push_token: true,
  restart_server_request: true,
  "subscription.release.request": true,
} satisfies Record<SessionInboundMessage["type"], true>;
export const SESSION_INBOUND_MESSAGE_TYPES = Object.keys(
  SESSION_INBOUND_TAGS,
) as SessionInboundMessage["type"][];

const SESSION_OUTBOUND_TAGS = {
  "daemon.clients.changed": true,
  "daemon.clients.subscribe.response": true,
  "daemon.config.reload.response": true,
  "daemon.get_status.response": true,
  "daemon.logs.clear.response": true,
  "daemon.logs.delete.response": true,
  "daemon.logs.list.response": true,
  directory_suggestions_response: true,
  "file.upload.response": true,
  file_download_token_response: true,
  file_explorer_response: true,
  "fs.entry.create.response": true,
  "fs.entry.delete.response": true,
  "fs.file.subscribe.response": true,
  "fs.file.update": true,
  get_daemon_config_response: true,
  "machine.icon.response": true,
  "machine.list.response": true,
  "machine.remote.snapshot.response": true,
  "git.repos.response": true,
  "git.status.response": true,
  "git.diff.response": true,
  "git.branches.response": true,
  "git.commits.response": true,
  "git.commitDiff.response": true,
  "git.stage.response": true,
  "git.unstage.response": true,
  "git.discard.response": true,
  "git.commit.response": true,
  "git.branch.checkout.response": true,
  "git.stash.response": true,
  "git.sync.response": true,
  "machine.snapshot.response": true,
  "usage.opendesign.get.response": true,
  "notifications.completion": true,
  "notifications.board": true,
  "opencode.call.cancel.response": true,
  "opencode.call.response": true,
  "opencode.event": true,
  "opencode.events.gap": true,
  "opencode.events.subscribe.response": true,
  pong: true,
  "push.unregister.response": true,
  rpc_error: true,
  status: true,
  "subscription.release.response": true,
} satisfies Record<SessionOutboundMessage["type"], true>;
export const SESSION_OUTBOUND_MESSAGE_TYPES = Object.keys(
  SESSION_OUTBOUND_TAGS,
) as SessionOutboundMessage["type"][];

export type WSInboundMessage = typeof WSInboundMessageSchema.infer;

export type WSOutboundMessage = typeof WSOutboundMessageSchema.infer;

export type WSHelloMessage = typeof WSHelloMessageSchema.infer;

export function wrapSessionMessage(sessionMsg: SessionOutboundMessage): WSOutboundMessage {
  return {
    type: "session",
    message: sessionMsg,
  };
}

export function parseServerInfoStatusPayload(payload: unknown): ServerInfoStatusPayload | null {
  const parsed = ServerInfoStatusPayloadSchema(payload);
  return parsed instanceof type.errors ? null : parsed;
}

export type DaemonGetStatusResponse = typeof DaemonGetStatusResponseSchema.infer;

export type DaemonConfigReloadResponse = typeof DaemonConfigReloadResponseSchema.infer;

export type ProblemLogTarget = typeof ProblemLogTargetSchema.infer;

export type ProblemLogView = typeof ProblemLogViewSchema.infer;

export type DaemonLogsListResponse = typeof DaemonLogsListResponseSchema.infer;

export type DirectorySuggestionsRequest = typeof DirectorySuggestionsRequestSchema.infer;

export type DirectorySuggestionsResponse = typeof DirectorySuggestionsResponseSchema.infer;

export type FileExplorerRequest = typeof FileExplorerRequestSchema.infer;

export type FileExplorerResponse = typeof FileExplorerResponseSchema.infer;

export type FileVersion = typeof FileVersionSchema.infer;

export type FileSubscribeRequest = typeof FileSubscribeRequestSchema.infer;

export type FileEntryCreateRequest = typeof FileEntryCreateRequestSchema.infer;

export type FileEntryDeleteRequest = typeof FileEntryDeleteRequestSchema.infer;

export type FileDownloadTokenRequest = typeof FileDownloadTokenRequestSchema.infer;

export type FileDownloadTokenResponse = typeof FileDownloadTokenResponseSchema.infer;

export type FileUploadRequest = typeof FileUploadRequestSchema.infer;

export type FileUploadResponse = typeof FileUploadResponseSchema.infer;
