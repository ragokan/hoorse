import "@hoorse/protocol/arktype.config";
import { type } from "arktype";

export const DAEMON_PERMISSIONS = [
  "daemon.read",
  "daemon.manage",
  "session.read",
  "session.write",
  "session.manage",
  "files.read",
  "files.write",
  "automation.manage",
] as const;

export const DaemonPermissionSchema = type.enumerated(...DAEMON_PERMISSIONS);

export type DaemonPermission = typeof DaemonPermissionSchema.infer;

/** What owner admission grants: every permission. */
export const OWNER_PERMISSIONS: readonly DaemonPermission[] = [...DAEMON_PERMISSIONS];
