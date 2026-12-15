// The device RPCs (PLAN §14.2) over the app's plugin RPC tunnel, as the other Trustme stores call theirs: the result is under
// `payload`, or is the payload itself.
import type { OpenCodeApi } from "../../core";
import type { DevicePairing, TrustmeDevice } from "./types";

function unwrap(value: unknown): unknown {
  return value && typeof value === "object" && !Array.isArray(value) && "payload" in value ? (value as { payload: unknown }).payload : value;
}

async function call(api: OpenCodeApi, method: string, input: unknown, signal?: AbortSignal): Promise<unknown> {
  return unwrap(await api.rpc<unknown>(method, input, undefined, signal));
}

export function parseDevice(value: unknown): TrustmeDevice | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (typeof row.id !== "string" || !row.id || typeof row.name !== "string" || typeof row.platform !== "string") return null;
  if (typeof row.createdAt !== "number") return null;
  return {
    id: row.id,
    name: row.name,
    platform: row.platform,
    createdAt: row.createdAt,
    ...(typeof row.lastSeenAt === "number" ? { lastSeenAt: row.lastSeenAt } : {}),
    current: row.current === true,
  };
}

export async function listDevices(api: OpenCodeApi, signal?: AbortSignal): Promise<TrustmeDevice[]> {
  const reply = await call(api, "trustme.devices.list", {}, signal);
  const rows = reply && typeof reply === "object" ? Reflect.get(reply, "devices") : undefined;
  if (!Array.isArray(rows)) throw new Error("Trustme returned an unexpected device list.");
  return rows.flatMap((row) => parseDevice(row) ?? []);
}

export async function pairDevice(api: OpenCodeApi): Promise<DevicePairing> {
  const reply = await call(api, "trustme.devices.pair", {});
  const code = reply && typeof reply === "object" ? Reflect.get(reply, "code") : undefined;
  const expiresAt = reply && typeof reply === "object" ? Reflect.get(reply, "expiresAt") : undefined;
  if (typeof code !== "string" || !code || typeof expiresAt !== "number") throw new Error("Trustme returned an unexpected code.");
  return { code, expiresAt };
}

export async function revokeDevice(api: OpenCodeApi, id: string): Promise<void> {
  const reply = await call(api, "trustme.devices.revoke", { id });
  if (!reply || typeof reply !== "object" || Reflect.get(reply, "ok") !== true) throw new Error("Trustme could not remove that device.");
}
