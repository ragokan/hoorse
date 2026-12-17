import { awaitLocationPlugins, type ActivationOptions } from "./activation";
import { ownServiceMonitor, type RequestMonitor } from "./own-service-health";
import type { OpenCodeClient } from "@opencode/client";
import { ArkErrors } from "arktype/runtime";
import {
  NativeErrorBody,
  NativeErrorData,
  NativeEventEnvelope,
  ServerInfo,
  ServiceRegistration,
} from "#aot/src/runtime/runtime.schema.js";
import { unsetEnvironment } from "./environment";
import { readBoundedJson } from "../shared/http";
import { isRecord as object } from "../shared/record";
import { sseReader } from "./sse";
import { registrationFile } from "./registration-file";

interface NativeRequest {
  query?: Record<string, unknown>;
  body?: unknown;
  signal?: AbortSignal;
  maxResponseBytes?: number;
}

export interface NativeEvent {
  [key: string]: unknown;
  type: string;
  data: Record<string, unknown>;
}

export interface OwnServiceClient {
  request<T>(method: string, path: string, options?: NativeRequest): Promise<T>;
  server: Pick<OpenCodeClient["server"], "info">;
  project: Pick<OpenCodeClient["project"], "list">;
  worktree: Pick<OpenCodeClient["worktree"], "list">;
  session: Pick<
    OpenCodeClient["session"],
    | "get"
    | "update"
    | "list"
    | "active"
    | "context"
    | "prompt"
    | "synthetic"
    | "interrupt"
    | "switchAgent"
    | "switchModel"
  > & {
    message: Pick<OpenCodeClient["session"]["message"], "get"> & {
      list(
        input: Parameters<OpenCodeClient["message"]["list"]>[0],
        options?: Parameters<OpenCodeClient["message"]["list"]>[1] & { maxResponseBytes?: number },
      ): ReturnType<OpenCodeClient["message"]["list"]>;
    };
    inbox: Pick<OpenCodeClient["session"]["inbox"], "list">;
    form: Pick<OpenCodeClient["session"]["form"], "list" | "get" | "reply">;
  };
  config: Pick<OpenCodeClient["config"], "get">;
  agent: Pick<OpenCodeClient["agent"], "get">;
  credential: Pick<OpenCodeClient["credential"], "list" | "remove">;
  permission: Pick<OpenCodeClient["permission"], "list">;
  model: Pick<OpenCodeClient["model"], "list">;
  provider: Pick<OpenCodeClient["provider"], "list">;
  experimental: {
    job: Pick<OpenCodeClient["experimental"]["job"], "list">;
    automation: Pick<
      OpenCodeClient["experimental"]["automation"],
      "create" | "list" | "get" | "delete"
    >;
    session: Pick<OpenCodeClient["experimental"]["session"], "wait">;
  };
  location: {
    /** Resolves once the Location's plugin inventory lists this plugin (see activation.ts). */
    ready(input: { directory: string; signal?: AbortSignal }): Promise<void>;
  };
  rpc: {
    call(
      input: {
        rpcID: string;
        method: string;
        input: unknown;
        location?: { directory: string };
        signal?: AbortSignal;
      },
      options?: { signal?: AbortSignal },
    ): Promise<{ output: unknown }>;
  };
  event: {
    subscribe(options: {
      types?: readonly string[];
      signal?: AbortSignal;
    }): AsyncIterable<NativeEvent>;
  };
}

export class OwnServiceError extends Error {
  constructor(readonly code: "service_unavailable" | "service_owner_mismatch") {
    super(code);
  }
}

/** The service may have admitted a mutation even when its response could not be read. */
export class NativeTransportError extends Error {}

export class NativeConnectionError extends NativeTransportError {}

/**
 * The server answered 404 with no typed native error: the route itself does not exist. A typed
 * error (`SessionNotFoundError`, ...) is an answer from a route that does, and never this.
 */
export class NativeNotFoundError extends NativeTransportError {}

class NativeResponseTooLargeError extends NativeTransportError {
  constructor(limit: number) {
    super(`Native API response exceeds ${limit} bytes`);
  }
}

async function readEvent<T>(
  pending: Promise<T>,
  controller: AbortController,
  reader?: ReadableStreamDefaultReader<Uint8Array>,
) {
  // Bound opening the stream too. Native then sends comment heartbeats every 15 seconds.
  const idle = setTimeout(() => {
    controller.abort(new NativeConnectionError("Native event stream idle timeout"));
    void reader?.cancel().catch(() => undefined);
  }, 45_000);
  try {
    const result = await pending;
    controller.signal.throwIfAborted();
    return result;
  } finally {
    clearTimeout(idle);
  }
}

/** The native SDK's own bound on one event. */
const MAX_EVENT_CHARS = 16 * 1024 * 1024;

const sharedKey = Symbol.for("opencode-improved.own-service.v1");
interface Endpoint {
  url: string;
  password?: string;
}
type Discovery = { endpoint: Endpoint } | { error: OwnServiceError["code"] };
interface Shared {
  registration?: string;
  ready?: Promise<Discovery>;
  // Set once the password variables are scrubbed; every Location and reload evaluates this module.
  scrubbed?: true;
}
const globals = globalThis as typeof globalThis & { [sharedKey]?: Shared };
const shared = (globals[sharedKey] ??= {});
// Reloaded plugin modules share authenticated discovery, but use their current executable code.
let current: { endpoint: Endpoint; client: OwnServiceClient } | undefined;

const passwordNames = ["OPENCODE_PASSWORD", "OPENCODE_SERVER_PASSWORD"] as const;

// OpenCode reads its password once, before it loads any plugin, and a plain `serve` leaves it in
// the environment. Tools, terminals, MCP children and nested opencode processes copy the
// environment when they start, which is after a Location imports its plugins, so removing it here
// keeps them from inheriting the credential. The shared service (`serve --service`) reads its
// password from its own settings instead, and the plugin finds that server through its registration.
if (!shared.scrubbed) {
  unsetEnvironment(passwordNames);
  shared.scrubbed = true;
}

function serviceUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      ["http:", "https:"].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.pathname === "/"
    );
  } catch {
    return false;
  }
}

/** Authenticate the process behind an endpoint: only this process's own server is ever accepted. */
function probe(endpoint: Endpoint): Promise<Discovery> {
  return makeClient(endpoint)
    .server.info({ signal: AbortSignal.timeout(5_000) })
    .then(
      (server): Discovery => {
        if (!ServerInfo.allows(server)) return { error: "service_unavailable" };
        return server.pid === process.pid ? { endpoint } : { error: "service_owner_mismatch" };
      },
      (): Discovery => ({ error: "service_unavailable" }),
    );
}

/** OpenCode's shared registration, which names this process only when it is the registered service. */
async function registrationDiscovery(): Promise<Discovery> {
  const file = registrationFile();
  let registration: string;
  let info: { url: string; pid: number; password?: string };
  try {
    registration = await Bun.file(file).text();
    const value = ServiceRegistration(JSON.parse(registration));
    if (value instanceof ArkErrors) throw new Error("Invalid service registration");
    info = { url: value.url, pid: value.pid, password: value.password };
    if (!serviceUrl(info.url)) throw new Error("Invalid service URL");
  } catch {
    return { error: "service_unavailable" };
  }
  if (info.pid !== process.pid) return { error: "service_owner_mismatch" };
  if (shared.registration !== registration || !shared.ready) {
    shared.registration = registration;
    const ready = probe({ url: info.url, password: info.password });
    shared.ready = ready;
    void ready.then((result) => {
      if ("error" in result && shared.ready === ready) shared.ready = undefined;
      return result;
    });
  }
  return shared.ready;
}

/** Discover and authenticate this process; never launch, replace or stop a service. */
export async function ownService(): Promise<OwnServiceClient> {
  const found = await registrationDiscovery();
  if ("error" in found) throw new OwnServiceError(found.error);
  if (current?.endpoint !== found.endpoint) {
    const endpoint = found.endpoint;
    // The probe has no monitor of its own, so a stalled probe cannot schedule another.
    const unmonitored = makeClient(endpoint);
    current = {
      endpoint,
      client: makeClient({
        ...endpoint,
        monitor: ownServiceMonitor((signal) => unmonitored.server.info({ signal })),
      }),
    };
  }
  return current.client;
}

function query(params: URLSearchParams, key: string, value: unknown): void {
  if (value === undefined) return;
  if (Array.isArray(value)) {
    for (const item of value) query(params, key, item);
  } else if (object(value)) {
    for (const [name, item] of Object.entries(value)) query(params, `${key}[${name}]`, item);
  } else params.append(key, String(value));
}

export function makeClient(info: {
  url: string;
  password?: string;
  // Tests shorten or clock the wait for a cold Location's plugins before an RPC.
  activation?: ActivationOptions;
  // Own-service requests report requests left unanswered; see own-service-health.ts.
  monitor?: RequestMonitor;
}): OwnServiceClient {
  const base = new URL(info.url.endsWith("/") ? info.url : `${info.url}/`);
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (info.password !== undefined)
    headers.authorization = `Basic ${Buffer.from(`opencode:${info.password}`).toString("base64")}`;
  async function decode<T>(result: Response, maxResponseBytes?: number): Promise<T> {
    const contentType = result.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
    if (contentType !== "application/json" && !contentType?.includes("+json")) {
      await result.body?.cancel().catch(() => undefined);
      throw new NativeTransportError("Invalid native API content type");
    }
    try {
      return maxResponseBytes === undefined
        ? await result.json()
        : ((await readBoundedJson(
            result,
            maxResponseBytes,
            () => new NativeResponseTooLargeError(maxResponseBytes),
          )) as T);
    } catch (cause) {
      if (cause instanceof NativeResponseTooLargeError) throw cause;
      throw new NativeTransportError("Invalid native API response", { cause });
    }
  }
  async function rejectResponse(
    result: Response,
    declared: boolean,
    maxResponseBytes?: number,
  ): Promise<never> {
    const absent = result.status === 404;
    let body: unknown;
    try {
      body = await decode<unknown>(result, maxResponseBytes);
    } catch (error) {
      // An unknown route answers 404 with an empty body, which is not JSON.
      if (absent && error instanceof NativeTransportError)
        throw new NativeNotFoundError("Native API route not found", { cause: error });
      throw error;
    }
    const message = `Native API request failed (${result.status})`;
    const fields = NativeErrorBody.allows(body) ? body : undefined;
    // A handler defect is not a declared refusal: a mutation may already have committed.
    if (result.status === 500 && fields?._tag === "UnknownError")
      throw new NativeTransportError(message);
    if (!declared && typeof fields?._tag !== "string")
      throw absent ? new NativeNotFoundError(message) : new NativeTransportError(message);
    const detail =
      fields?.message ?? (NativeErrorData.allows(fields?.data) ? fields.data.message : undefined);
    const error = Object.assign(
      new Error(typeof detail === "string" ? detail : message),
      fields ?? {},
    );
    if (typeof fields?._tag === "string") error.name = fields._tag;
    throw error;
  }
  async function response(
    method: string,
    path: string,
    options: NativeRequest = {},
    errorStatuses?: readonly number[],
  ) {
    const url = new URL(path.slice(1), base);
    if (!path.startsWith("/api/") || url.origin !== base.origin)
      throw new Error("Own-service requests require a native API path");
    for (const [key, value] of Object.entries(options.query ?? {}))
      query(url.searchParams, key, value);
    let result: Response;
    const finish = info.monitor?.started();
    try {
      // OpenCode closes a connection 5 seconds (plus a 1 second buffer) after its last response,
      // and Bun keeps it pooled longer. Bun sends the next request again on a new connection when
      // a pooled one closes first, but only a GET or HEAD (github.com/oven-sh/bun/issues/45138): a
      // POST written as that close lands fails with ECONNRESET. Every other method opens its own
      // connection, as Hoorse's daemon does.
      const upper = method.toUpperCase();
      result = await fetch(url, {
        method,
        headers,
        redirect: "error",
        signal: options.signal,
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
        ...(upper === "GET" || upper === "HEAD" ? {} : { keepalive: false }),
      });
    } catch (cause) {
      finish?.(false);
      options.signal?.throwIfAborted();
      throw new NativeConnectionError("Native API transport failed", { cause });
    }
    finish?.(true);
    if (
      errorStatuses !== undefined &&
      result.status !== 200 &&
      !errorStatuses.includes(result.status)
    ) {
      await result.body?.cancel().catch(() => undefined);
      throw new NativeTransportError(`Unexpected native API status (${result.status})`);
    }
    if (!result.ok)
      return rejectResponse(result, errorStatuses !== undefined, options.maxResponseBytes);
    return result;
  }
  async function request<T>(
    method: string,
    path: string,
    options?: NativeRequest,
    errorStatuses?: readonly number[],
  ): Promise<T> {
    if (
      options?.maxResponseBytes !== undefined &&
      (!Number.isSafeInteger(options.maxResponseBytes) || options.maxResponseBytes <= 0)
    )
      throw new RangeError("Invalid native API response budget");
    try {
      const result = await response(method, path, options, errorStatuses);
      if (result.status === 204) return undefined as T;
      return await decode<T>(result, options?.maxResponseBytes);
    } catch (error) {
      options?.signal?.throwIfAborted();
      throw error;
    }
  }
  async function data<T>(method: string, path: string, options?: NativeRequest): Promise<T> {
    return (await request<{ data: T }>(method, path, options)).data;
  }
  const sessionPath = (id: string) => `/api/session/${encodeURIComponent(id)}`;
  const automationPath = "/api/experimental/automation";
  const automationRow = (id: string) => `${automationPath}/${encodeURIComponent(id)}`;
  return {
    request,
    server: { info: (options) => request("GET", "/api/info", options) },
    project: {
      list: (input, options) => request("GET", "/api/project", { ...options, query: input }),
    },
    // A bare array on the wire, as the SDK types it: unlike the session routes it has no `data` wrapper.
    worktree: {
      list: (input, options) => request("GET", "/api/worktree", { ...options, query: input }),
    },
    session: {
      list: (input, options) => request("GET", "/api/session", { ...options, query: input }),
      active: (options) => data("GET", "/api/session/active", options),
      get: ({ sessionID }, options) => data("GET", sessionPath(sessionID), options),
      update: ({ sessionID, ...body }, options) =>
        request("PATCH", sessionPath(sessionID), { ...options, body }),
      context: ({ sessionID }, options) =>
        data("GET", `${sessionPath(sessionID)}/context`, options),
      prompt: ({ sessionID, ...body }, options) =>
        data("POST", `${sessionPath(sessionID)}/prompt`, { ...options, body }),
      synthetic: ({ sessionID, ...body }, options) =>
        data("POST", `${sessionPath(sessionID)}/synthetic`, { ...options, body }),
      interrupt: ({ sessionID, resume }, options) =>
        request("POST", `${sessionPath(sessionID)}/interrupt`, { ...options, query: { resume } }),
      switchAgent: ({ sessionID, agent }, options) =>
        request("POST", `${sessionPath(sessionID)}/agent`, { ...options, body: { agent } }),
      switchModel: ({ sessionID, model }, options) =>
        request("POST", `${sessionPath(sessionID)}/model`, { ...options, body: { model } }),
      message: {
        get: ({ sessionID, messageID }, options) =>
          data(
            "GET",
            `${sessionPath(sessionID)}/message/${encodeURIComponent(messageID)}`,
            options,
          ),
        list: ({ sessionID, ...filter }, options) =>
          request("GET", `${sessionPath(sessionID)}/message`, { ...options, query: filter }),
      },
      inbox: {
        list: ({ sessionID }, options) => data("GET", `${sessionPath(sessionID)}/inbox`, options),
      },
      form: {
        list: ({ sessionID }, options) => data("GET", `${sessionPath(sessionID)}/form`, options),
        get: ({ sessionID, formID }, options) =>
          data("GET", `${sessionPath(sessionID)}/form/${encodeURIComponent(formID)}`, options),
        reply: ({ sessionID, formID, answer }, options) =>
          request("POST", `${sessionPath(sessionID)}/form/${encodeURIComponent(formID)}/reply`, {
            ...options,
            body: { answer },
          }),
      },
    },
    config: {
      get: (input, options) => request("GET", "/api/config", { ...options, query: input }),
    },
    agent: {
      get: ({ agentID, location }, options) =>
        request("GET", `/api/agent/${encodeURIComponent(agentID)}`, {
          ...options,
          query: { location },
        }),
    },
    credential: {
      list: (options) => data("GET", "/api/credential", options),
      remove: ({ credentialID }, options) =>
        request("DELETE", `/api/credential/${encodeURIComponent(credentialID)}`, options),
    },
    permission: {
      list: ({ sessionID }, options) =>
        data("GET", `${sessionPath(sessionID)}/permission`, options),
    },
    model: {
      list: (input, options) => request("GET", "/api/model", { ...options, query: input }),
    },
    provider: {
      list: (input, options) => request("GET", "/api/provider", { ...options, query: input }),
    },
    experimental: {
      job: {
        list: (input, options) =>
          data("GET", "/api/experimental/job", { ...options, query: input }),
      },
      automation: {
        create: (body, options) => data("POST", automationPath, { ...options, body }),
        list: (input, options) => data("GET", automationPath, { ...options, query: input }),
        get: ({ automationID }, options) => data("GET", automationRow(automationID), options),
        delete: ({ automationID }, options) =>
          request("DELETE", automationRow(automationID), options),
      },
      session: {
        wait: ({ sessionID }, options) =>
          request(
            "POST",
            `/api/experimental/session/${encodeURIComponent(sessionID)}/wait`,
            options,
          ),
      },
    },
    location: {
      ready: ({ directory, signal }) =>
        awaitLocationPlugins({ ...info.activation, base, headers, directory, signal }),
    },
    rpc: {
      async call({ rpcID, method, input, location, signal }, options) {
        // Ensure this plugin is loaded at the destination before sending the RPC.
        await awaitLocationPlugins({
          ...info.activation,
          base,
          headers,
          directory: location?.directory,
          pluginID: rpcID,
          signal: options?.signal ?? signal,
        });
        return request(
          "POST",
          `/api/rpc/${encodeURIComponent(rpcID)}/${encodeURIComponent(method)}`,
          {
            body: { input },
            query: { location },
            signal: options?.signal ?? signal,
          },
          [400, 401, 404, 500],
        );
      },
    },
    event: {
      async *subscribe(options) {
        const controller = new AbortController();
        const abort = () => controller.abort(options.signal?.reason);
        if (options.signal?.aborted) abort();
        options.signal?.addEventListener("abort", abort, { once: true });
        let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
        try {
          const result = await readEvent(
            response("GET", "/api/event", {
              query: { types: options.types },
              signal: controller.signal,
            }),
            controller,
          );
          if (!result.body) throw new Error("Own-service event stream has no body");
          reader = result.body.getReader();
          // An event that cannot fit ends the stream as a transport failure.
          const frames = sseReader(
            MAX_EVENT_CHARS,
            () => new NativeTransportError("Native event exceeds the 16 MiB SDK limit"),
          );
          while (true) {
            const next = await readEvent(reader.read(), controller, reader).catch(
              (cause: unknown) => {
                options.signal?.throwIfAborted();
                throw new NativeConnectionError("Native event transport failed", { cause });
              },
            );
            if (next.done) break;
            for (const text of frames.push(next.value)) {
              if (!text) continue;
              const event: unknown = JSON.parse(text);
              if (!NativeEventEnvelope.allows(event)) throw new Error("Invalid native event");
              yield { ...event, type: event.type, data: event.data };
            }
          }
        } finally {
          options.signal?.removeEventListener("abort", abort);
          controller.abort();
          await reader?.cancel().catch(() => undefined);
          reader?.releaseLock();
        }
      },
    },
  };
}
