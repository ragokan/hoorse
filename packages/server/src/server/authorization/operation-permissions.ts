import type {
  DaemonPermission,
  SessionInboundMessage,
  SessionOutboundMessage,
} from "@hoorse/protocol/messages";
export type PermissionRequirement = DaemonPermission | readonly DaemonPermission[] | null;
const INBOUND_PERMISSION = {
  "daemon.clients.subscribe.request": "daemon.read",
  // The bridge checks native route/RPC permissions, including AND requirements.
  "opencode.call.request": null,
  "opencode.call.cancel.request": null,
  "opencode.events.subscribe.request": null,
  restart_server_request: "daemon.manage",
  "subscription.release.request": null,
  "daemon.get_status.request": "daemon.read",
  "machine.snapshot.request": "daemon.read",
  "machine.icon.request": "daemon.read",
  "machine.list.request": "daemon.read",
  "machine.remote.snapshot.request": "daemon.read",
  "usage.opendesign.get.request": "daemon.read",
  "azure.costs.get.request": "daemon.read",
  "daemon.config.reload.request": "daemon.manage",
  "daemon.logs.list.request": "daemon.read",
  "daemon.logs.delete.request": "daemon.manage",
  "daemon.logs.clear.request": "daemon.manage",
  get_daemon_config_request: "daemon.read",
  directory_suggestions_request: "files.read",
  file_explorer_request: "files.read",
  "fs.file.subscribe.request": "files.read",
  "fs.entry.create.request": "files.write",
  file_download_token_request: "files.read",
  "file.upload.request": "files.write",
  client_heartbeat: "session.read",
  ping: "daemon.read",
  register_push_token: "session.read",
  "push.unregister.request": "session.read",
} satisfies Record<SessionInboundMessage["type"], PermissionRequirement>;
const OUTBOUND_PERMISSION = {
  "daemon.clients.subscribe.response": "daemon.read",
  "daemon.clients.changed": "daemon.read",
  "notifications.completion": "session.read",
  // Native replies and filtered events carry the requesting socket's delivery proof.
  "opencode.call.response": null,
  "opencode.call.cancel.response": null,
  "opencode.events.subscribe.response": null,
  "opencode.event": null,
  "opencode.events.gap": null,
  "subscription.release.response": null,
  status: "daemon.read",
  pong: "daemon.read",
  "push.unregister.response": "session.read",
  rpc_error: null,
  "daemon.get_status.response": "daemon.read",
  "machine.snapshot.response": "daemon.read",
  "machine.icon.response": "daemon.read",
  "machine.list.response": "daemon.read",
  "machine.remote.snapshot.response": "daemon.read",
  "usage.opendesign.get.response": "daemon.read",
  "azure.costs.get.response": "daemon.read",
  "daemon.config.reload.response": "daemon.manage",
  "daemon.logs.list.response": "daemon.read",
  "daemon.logs.delete.response": "daemon.manage",
  "daemon.logs.clear.response": "daemon.manage",
  get_daemon_config_response: "daemon.read",
  directory_suggestions_response: "files.read",
  file_explorer_response: "files.read",
  "fs.file.subscribe.response": "files.read",
  "fs.entry.create.response": "files.write",
  "fs.file.update": "files.read",
  file_download_token_response: "files.read",
  "file.upload.response": "files.write",
} satisfies Record<SessionOutboundMessage["type"], PermissionRequirement>;

export function requiredPermissionForInbound(
  operation: SessionInboundMessage["type"],
): PermissionRequirement {
  return INBOUND_PERMISSION[operation];
}
export function requiredPermissionForOutbound(
  message: SessionOutboundMessage,
): PermissionRequirement {
  return OUTBOUND_PERMISSION[message.type];
}
