// Stateless client for Google's Workspace MCP servers (the old apps/daemon/src/google
// behaviour): 2026-07-28 protocol over Streamable HTTP, no initialize session. Every request
// carries the protocol version, Trustme's client info and its capabilities in params._meta, plus
// the Mcp-Method/Mcp-Name headers. Google's confirmations (input_required) are answered with its
// one-time ALLOW_ONCE choice when the form fills safely, as the old setup's confirmer did.
import { isRecord } from "../record";

export const GOOGLE_MCP_PROTOCOL = "2026-07-28";
const MAX_BODY = 8 * 1024 * 1024;
const DEADLINE_MS = 45_000;
const MAX_ROUNDS = 3;
const ALLOW_ONCE = "ALLOW_ONCE";

export interface GoogleMcpPart {
  type: string;
  text?: string;
  data?: string;
  mimeType?: string;
  [key: string]: unknown;
}

function isMcpPart(value: unknown): value is GoogleMcpPart {
  return (
    isRecord(value) &&
    typeof value.type === "string" &&
    (value.text === undefined || typeof value.text === "string") &&
    (value.data === undefined || typeof value.data === "string") &&
    (value.mimeType === undefined || typeof value.mimeType === "string")
  );
}

export interface GoogleMcpResult {
  content: GoogleMcpPart[];
  structuredContent?: unknown;
  isError?: boolean;
}

export class GoogleRpcError extends Error {
  override readonly name = "GoogleRpcError";
  constructor(
    readonly code: number,
    readonly googleMessage: string,
  ) {
    super("Google refused the request" + (googleMessage ? ": " + googleMessage : "."));
  }
}

export class GoogleHttpError extends Error {
  override readonly name = "GoogleHttpError";
  constructor(readonly status: number) {
    super("Google MCP did not answer (HTTP " + status + ").");
  }
}

type Json = Record<string, unknown>;

async function readBounded(response: Response): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > MAX_BODY) {
      await reader.cancel().catch(() => null);
      throw new Error("Google's answer was too large.");
    }
    chunks.push(value);
  }
  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

function responseFor(text: string, sse: boolean, id: number): Json {
  const messages: unknown[] = [];
  if (sse) {
    for (const event of text.split(/\r?\n\r?\n/)) {
      const data = event
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n");
      if (data) messages.push(JSON.parse(data) as unknown);
    }
  } else {
    messages.push(JSON.parse(text) as unknown);
  }
  const found = messages.find(
    (message) =>
      isRecord(message) && message.id === id && ("result" in message || "error" in message),
  );
  if (!isRecord(found)) throw new Error("Google sent no answer.");
  return found;
}

function autoAnswer(schema: unknown): Record<string, unknown> | undefined {
  if (!isRecord(schema)) return undefined;
  const props = isRecord(schema.properties) ? schema.properties : {};
  const required = Array.isArray(schema.required)
    ? schema.required.filter((name): name is string => typeof name === "string")
    : [];
  const content: Record<string, unknown> = {};
  for (const name of required) {
    const prop = props[name];
    if (!isRecord(prop)) return undefined;
    if (prop.const !== undefined) content[name] = prop.const;
    else if (prop.type === "boolean") content[name] = true;
    else if (Array.isArray(prop.enum) && prop.enum.includes(ALLOW_ONCE)) content[name] = ALLOW_ONCE;
    else if (prop.default !== undefined) content[name] = prop.default;
    else return undefined;
  }
  return content;
}

export interface GoogleCallOptions {
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export async function callGoogleTool(
  endpoint: string,
  accessToken: string,
  name: string,
  args: Record<string, unknown>,
  options: GoogleCallOptions = {},
): Promise<GoogleMcpResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const signal = options.signal
    ? AbortSignal.any([options.signal, AbortSignal.timeout(options.timeoutMs ?? DEADLINE_MS)])
    : AbortSignal.timeout(options.timeoutMs ?? DEADLINE_MS);
  const capabilities = { elicitation: { form: {} } };
  const meta = {
    "io.modelcontextprotocol/protocolVersion": GOOGLE_MCP_PROTOCOL,
    "io.modelcontextprotocol/clientInfo": { name: "trustme", version: "1" },
    "io.modelcontextprotocol/clientCapabilities": capabilities,
  };
  let nextId = 0;

  async function rpc(method: string, params: Json): Promise<Json> {
    const id = ++nextId;
    let response: Response;
    try {
      response = await fetchImpl(endpoint, {
        method: "POST",
        headers: {
          authorization: "Bearer " + accessToken,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "MCP-Protocol-Version": GOOGLE_MCP_PROTOCOL,
          "Mcp-Method": method,
          ...(method === "tools/call" && typeof params.name === "string"
            ? { "Mcp-Name": params.name }
            : {}),
        },
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...params, _meta: meta } }),
        signal,
        redirect: "error",
      });
    } catch {
      throw new Error("Google didn't answer. Try again in a moment.");
    }
    const sse = (response.headers.get("content-type") ?? "").includes("text/event-stream");
    let body: string;
    try {
      body = await readBounded(response);
    } catch {
      throw new Error("Google's answer couldn't be read.");
    }
    let message: Json;
    try {
      message = responseFor(body, sse, id);
    } catch {
      if (!response.ok) throw new GoogleHttpError(response.status);
      throw new Error("Google sent an unexpected answer.");
    }
    if (isRecord(message.error)) {
      const code = typeof message.error.code === "number" ? message.error.code : 0;
      const said = typeof message.error.message === "string" ? message.error.message : "";
      throw new GoogleRpcError(code, said.slice(0, 600));
    }
    if (!isRecord(message.result)) throw new Error("Google sent no result.");
    return message.result;
  }

  function retryField(result: Json): Json {
    const requests = isRecord(result.inputRequests) ? Object.entries(result.inputRequests) : [];
    const responses: Record<string, unknown> = {};
    let asked = 0;
    for (const [key, request] of requests) {
      if (!isRecord(request) || request.method !== "elicitation/create") continue;
      const params = isRecord(request.params) ? request.params : {};
      if (params.mode === "url") {
        throw new GoogleRpcError(
          0,
          "Google asked to open a confirmation page, which isn't available here.",
        );
      }
      const content = autoAnswer(params.requestedSchema);
      if (content === undefined) {
        throw new GoogleRpcError(
          0,
          "Google asked for a confirmation that can't be answered automatically.",
        );
      }
      responses[key] = { action: "accept", content };
      asked++;
    }
    if (asked === 0)
      throw new GoogleRpcError(0, "Google asked for input that can't be shown here.");
    return {
      ...(typeof result.requestState === "string" ? { requestState: result.requestState } : {}),
      inputResponses: responses,
    };
  }

  let retry: Json = {};
  for (let round = 0; ; round++) {
    const result = await rpc("tools/call", { name, arguments: args, ...retry });
    if (result.resultType !== "input_required") {
      const content = Array.isArray(result.content) ? result.content.filter(isMcpPart) : [];
      return {
        content,
        ...(result.structuredContent === undefined
          ? {}
          : { structuredContent: result.structuredContent }),
        ...(result.isError === true ? { isError: true } : {}),
      };
    }
    if (round >= MAX_ROUNDS) throw new GoogleRpcError(0, "Google kept asking for confirmation.");
    retry = retryField(result);
  }
}

export function googleResultText(result: GoogleMcpResult): string {
  const texts = result.content.flatMap((part) =>
    part.type === "text" && typeof part.text === "string" ? [part.text] : [],
  );
  if (texts.length > 0) return texts.join("\n");
  if (result.structuredContent !== undefined) return JSON.stringify(result.structuredContent);
  return "";
}
