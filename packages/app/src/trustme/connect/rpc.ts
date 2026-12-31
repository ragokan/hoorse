// The device calls: this person's devices, and removing one.
import { isRecord } from "@hoorse/protocol/guards";
import type { DeviceView } from "@hoorse/protocol/trustme/views";
import type { OpenCodeApi } from "../../core";
import { rowsOf, trustmeRpc } from "../rpc";

export function parseDevice(row: unknown): DeviceView | undefined {
  if (!isRecord(row) || typeof row.id !== "string" || !row.id || typeof row.name !== "string" || typeof row.platform !== "string") return undefined;
  if (typeof row.createdAt !== "number") return undefined;
  return {
    id: row.id,
    name: row.name,
    platform: row.platform,
    createdAt: row.createdAt,
    ...(typeof row.lastSeenAt === "number" ? { lastSeenAt: row.lastSeenAt } : {}),
    current: row.current === true,
  };
}

export async function listDevices(api: OpenCodeApi, signal?: AbortSignal): Promise<DeviceView[]> {
  return rowsOf(await trustmeRpc(api, "trustme.devices.list", {}, signal), "devices", parseDevice);
}

export async function revokeDevice(api: OpenCodeApi, id: string): Promise<void> {
  const { ok } = await trustmeRpc(api, "trustme.devices.revoke", { id });
  if (ok !== true) throw new Error("Trustme could not remove that device.");
}
