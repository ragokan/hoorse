// One call for every `trustme.*` method, over the app's plugin RPC tunnel. The daemon puts the result under `payload`.
import { isRecord } from "@hoorse/protocol/guards";
import type { OpenCodeApi } from "../core";

/** The result's fields; empty when the daemon answered with something else, which the reader then refuses. */
export async function trustmeRpc(api: OpenCodeApi, method: string, input: unknown, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const reply = await api.rpc<unknown>(method, input, undefined, signal);
  const result = isRecord(reply) && "payload" in reply ? reply.payload : reply;
  return isRecord(result) ? result : {};
}

/** The rows under `key`, each as `parse` reads it; a malformed row is left out. */
export function rowsOf<Row>(result: Record<string, unknown>, key: string, parse: (row: unknown) => Row | undefined): Row[] {
  const rows = result[key];
  if (!Array.isArray(rows)) throw new Error("The Trustme daemon returned an unexpected list.");
  return rows.flatMap((row) => parse(row) ?? []);
}
