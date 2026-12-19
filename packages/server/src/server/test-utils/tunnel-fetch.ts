import {
  OpenCodeCallError,
  type OpenCodeCall,
  type OpenCodeCallOptions,
  type OpenCodeCallResult,
} from "@hoorse/client/opencode/tunnel";
import { OPENCODE_CALL_METHODS, OPENCODE_FORWARDED_HEADERS } from "@hoorse/protocol/opencode";

// Statuses whose Response must have a null body.
const NULL_BODY = new Set([204, 205, 304]);

/**
 * A `fetch` for `OpenCode.make({ baseUrl, fetch })` over a tunnel: the URL's path and query become
 * one tunnelled call. Only JSON request bodies and the byte and cache validator headers are
 * carried. A daemon refusal rejects with `OpenCodeCallError`; a native HTTP error resolves.
 */
export function tunnelFetch(tunnel: {
  call(call: OpenCodeCall, options?: OpenCodeCallOptions): Promise<OpenCodeCallResult>;
}): typeof globalThis.fetch {
  // `preconnect` keeps it assignable where `typeof fetch` is Bun's.
  return Object.assign(
    async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
      const request = input instanceof Request ? input : undefined;
      const url = new URL(input instanceof Request ? input.url : input);
      const method = (init.method ?? request?.method ?? "GET").toUpperCase();
      if (!isMethod(method))
        throw new OpenCodeCallError("bad_request", `${method} is not an OpenCode call method`);
      let raw = init.body;
      if (raw === undefined && request?.body) raw = await request.text();
      const body = parseBody(raw);
      const query = queryOf(url.searchParams);
      const headers = forwardedHeaders(new Headers(init.headers ?? request?.headers));
      const result = await tunnel.call(
        {
          method,
          path: url.pathname,
          ...(query ? { query } : {}),
          ...(body === undefined ? {} : { body }),
          ...(headers ? { headers } : {}),
        },
        { signal: init.signal ?? request?.signal ?? undefined },
      );
      return toResponse(result);
    },
    { preconnect: () => {} },
  );
}

function isMethod(method: string): method is OpenCodeCall["method"] {
  return (OPENCODE_CALL_METHODS as readonly string[]).includes(method);
}

function queryOf(params: URLSearchParams): OpenCodeCall["query"] {
  const query: Record<string, string | string[]> = {};
  for (const key of new Set(params.keys())) {
    const values = params.getAll(key);
    query[key] = values.length === 1 ? values[0] : values;
  }
  return Object.keys(query).length > 0 ? query : undefined;
}

function forwardedHeaders(headers: Headers): OpenCodeCall["headers"] {
  const forwarded: NonNullable<OpenCodeCall["headers"]> = {};
  for (const name of OPENCODE_FORWARDED_HEADERS) {
    const value = headers.get(name);
    if (value !== null) forwarded[name] = value;
  }
  return Object.keys(forwarded).length > 0 ? forwarded : undefined;
}

function parseBody(raw: RequestInit["body"]): unknown {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string")
    throw new OpenCodeCallError("bad_request", "Only JSON request bodies are tunnelled");
  if (raw === "") return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new OpenCodeCallError("bad_request", "The request body is not JSON");
  }
}

function toResponse(result: OpenCodeCallResult): Response {
  const headers = new Headers(result.headers);
  // The body is re-encoded here, so the native length no longer applies.
  headers.delete("content-length");
  let body: string | Uint8Array<ArrayBuffer> | null = null;
  if (!NULL_BODY.has(result.status)) {
    if (result.body.encoding === "json") {
      body = JSON.stringify(result.body.data);
      if (!headers.has("content-type")) headers.set("content-type", "application/json");
    } else if (result.body.encoding === "base64")
      body = new Uint8Array(Buffer.from(result.body.data, "base64"));
  }
  return new Response(body, { status: result.status, headers });
}
