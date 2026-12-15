import type { OpenCodeCallResponse } from "@hoorse/protocol/opencode";
import { MAX_OPENCODE_RESPONSE_BYTES } from "@hoorse/protocol/opencode/tool-attachment";
import { readBoundedBytes } from "opencode-improved/bounded-response";
import { OpenCodeFault } from "./connection.js";

// Larger files and media are read in Range pages.

const PUBLIC_HEADERS = [
  "content-type",
  "content-length",
  "content-range",
  "accept-ranges",
  "etag",
  "last-modified",
  "cache-control",
  "content-disposition",
];
export async function nativeResponse(
  response: Response,
  bytes: boolean,
  noteBytes?: (size: number) => void,
): Promise<Pick<OpenCodeCallResponse["payload"], "status" | "headers" | "body">> {
  const headers: Record<string, string> = {};
  for (const name of PUBLIC_HEADERS) {
    const value = response.headers.get(name);
    if (value !== null) headers[name] = value;
  }
  if (response.body === null) {
    noteBytes?.(0);
    return { status: response.status, headers, body: { encoding: "empty" } };
  }
  const data = await boundedBytes(response);
  noteBytes?.(data.length);
  if (data.length === 0) return { status: response.status, headers, body: { encoding: "empty" } };
  const json = response.headers.get("content-type")?.includes("application/json") ?? false;
  if (json && (!bytes || !response.ok))
    return {
      status: response.status,
      headers,
      body: { encoding: "json", data: JSON.parse(data.toString("utf8")) as unknown },
    };
  return {
    status: response.status,
    headers,
    body: { encoding: "base64", data: data.toString("base64") },
  };
}

function boundedBytes(response: Response): Promise<Buffer> {
  const limit = MAX_OPENCODE_RESPONSE_BYTES;
  return readBoundedBytes(
    response,
    limit,
    () =>
      new OpenCodeFault(
        "too_large",
        `Native response exceeds ${limit / 1024 / 1024} MiB; request a page or byte range`,
      ),
  );
}
