import { ClientError, OpenCode, type OpenCodeClient } from "@opencode/client";
import { OPENCODE_CALL_METHODS, type OpenCodeCallRequest } from "@hoorse/protocol/opencode";
import type { OpenCodeConnection, OpenCodeEndpoint } from "./connection.js";
import type { OpenCodeBridge, OpenCodePermission } from "./index.js";

const callMethods: readonly string[] = OPENCODE_CALL_METHODS;

function isCallMethod(method: string): method is OpenCodeCallRequest["method"] {
  return callMethods.includes(method);
}

/** Private native reads still use the authenticated daemon connection. */
export function nativeClient(
  connection: OpenCodeConnection,
  endpoint: OpenCodeEndpoint,
  signal: AbortSignal,
  onStatus?: (status: number) => void,
): OpenCodeClient {
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const target = input instanceof Request ? input.url : String(input);
    const response = await connection.fetch(endpoint, target, { ...init, signal });
    onStatus?.(response.status);
    return response;
  };
  return OpenCode.make({
    baseUrl: endpoint.url,
    fetch: Object.assign(fetch, { preconnect: globalThis.fetch.preconnect }),
  });
}

/** The bridge refused a call, so OpenCode never saw it. `message` keeps the `code: reason` text. */
export class BridgeRefusal extends Error {
  constructor(
    readonly code: string,
    readonly reason: string,
  ) {
    super(`${code}: ${reason}`);
    this.name = "BridgeRefusal";
  }
}

/** The refusal behind an SDK error: the SDK reports a refused fetch as a transport `ClientError`. */
export function bridgeRefusal(error: unknown): BridgeRefusal | undefined {
  return error instanceof ClientError && error.cause instanceof BridgeRefusal
    ? error.cause
    : undefined;
}

/**
 * OpenCode's own typed client for the daemon's reads. Each request goes through the bridge's
 * admitted call, the same path the app's tunnel uses, so policy and deadlines still apply. A bridge
 * refusal rejects the fetch, which the SDK reports as a `ClientError`; a native error answer keeps
 * its status and body, which the SDK throws as the declared error (`isSessionNotFoundError`).
 */
export function bridgeClient(
  bridge: Pick<OpenCodeBridge, "call">,
  permissions: readonly OpenCodePermission[],
  signal?: AbortSignal,
): OpenCodeClient {
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const query: Record<string, string | string[]> = {};
    for (const key of new Set(url.searchParams.keys())) {
      const values = url.searchParams.getAll(key);
      query[key] = values.length === 1 ? values[0] : values;
    }
    const method = init?.method ?? "GET";
    if (!isCallMethod(method)) throw new BridgeRefusal("bad_request", "Invalid OpenCode call");
    const signals = [init?.signal, signal].filter((value) => value instanceof AbortSignal);
    const { payload } = await bridge.call(
      permissions,
      {
        type: "opencode.call.request",
        requestId: crypto.randomUUID(),
        method,
        path: url.pathname,
        ...(Object.keys(query).length ? { query } : {}),
        ...(typeof init?.body === "string" ? { body: JSON.parse(init.body) as unknown } : {}),
      },
      signals.length ? AbortSignal.any(signals) : undefined,
    );
    // Annotated, so ArkType's precompiler can tell no Type is read.
    const failure: { code: string; message: string } | null = payload.error;
    if (failure) throw new BridgeRefusal(failure.code, failure.message);
    const { body } = payload;
    if (body.encoding === "empty") return new Response(null, { status: payload.status });
    return new Response(
      body.encoding === "json" ? JSON.stringify(body.data) : Buffer.from(body.data, "base64"),
      {
        status: payload.status,
        headers: {
          "content-type":
            body.encoding === "json" ? "application/json" : "application/octet-stream",
        },
      },
    );
  };
  return OpenCode.make({
    baseUrl: "http://opencode.invalid",
    fetch: Object.assign(fetch, { preconnect: globalThis.fetch.preconnect }),
  });
}
