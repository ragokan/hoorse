import type { SessionInboundMessage, SessionOutboundMessage } from "@hoorse/protocol/messages";
import {
  DAEMON_PERMISSIONS,
  OWNER_PERMISSIONS,
  type DaemonPermission,
} from "@hoorse/protocol/messages";
import {
  type PermissionRequirement,
  requiredPermissionForInbound,
  requiredPermissionForOutbound,
} from "./operation-permissions.js";

export { DAEMON_PERMISSIONS, OWNER_PERMISSIONS, type DaemonPermission };

export class SessionAuthorization {
  private permissions: ReadonlySet<DaemonPermission>;

  constructor(permissions: readonly DaemonPermission[]) {
    this.permissions = new Set(permissions);
  }

  allowsInbound(message: Pick<SessionInboundMessage, "type">): boolean {
    return this.allows(requiredPermissionForInbound(message.type));
  }

  allowsOutbound(message: Pick<SessionOutboundMessage, "type">): boolean {
    return this.allows(requiredPermissionForOutbound(message));
  }

  replacePermissions(permissions: readonly DaemonPermission[]): void {
    this.permissions = new Set(permissions);
  }

  listPermissions(): DaemonPermission[] {
    return [...this.permissions];
  }

  allowsPermission(permission: DaemonPermission): boolean {
    return this.permissions.has(permission);
  }

  private allows(requirement: PermissionRequirement): boolean {
    if (requirement === null) return true;
    if (typeof requirement === "string") return this.permissions.has(requirement);
    return requirement.some((permission) => this.permissions.has(permission));
  }
}
