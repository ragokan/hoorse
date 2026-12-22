import { awaitLocationPlugins, type ActivationOptions } from "./activation";
import { ownServiceMonitor, type RequestMonitor } from "./own-service-health";
import { ClientError, OpenCode, type JsonValue, type OpenCodeClient } from "@opencode/client";
import { ArkErrors } from "arktype/runtime";
import {
  NativeErrorBody,
  NativeErrorData,
  NativeEventEnvelope,
  ServerInfo,
  ServiceRegistration,
} from "#aot/src/runtime/runtime.schema.js";
import { unsetEnvironment } from "./environment";
import { readBoundedBytes, readBoundedJson } from "../shared/http";
import { isRecord } from "../shared/record";
import { sseReader } from "./sse";
import { registrationFile } from "./registration-file";

export interface NativeEvent {
  [key: string]: unknown;
  type: string;
  data: Record<string, unknown>;
}

export interface OwnServiceClient {
  server: Pick<OpenCodeClient["server"], "info">;
  project: Pick<OpenCodeClient["project"], "list" | "update">;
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
    inbox: Pick<OpenCodeClient["session"]["inbox"], "list" | "cancel">;
    form: Pick<OpenCodeClient["session"]["form"], "list" | "get" | "reply">;
  };
  config: Pick<OpenCodeClient["config"], "get">;
  agent: Pick<OpenCodeClient["agent"], "get">;
  credential: Pick<OpenCodeClient["credential"], "list" | "remove">;
  debug: { location: Pick<OpenCodeClient["debug"]["location"], "list"> };
  form: Pick<OpenCodeClient["form"], "list">;
  permission: Pick<OpenCodeClient["permission"], "list"> & {
    request: Pick<OpenCodeClient["permission"]["request"], "list">;
  };
  model: Pick<OpenCodeClient["model"], "list">;
  provider: Pick<OpenCodeClient["provider"], "list">;
  experimental: {
    job: Pick<OpenCodeClient["experimental"]["job"], "list" | "cancel">;
    automation: Pick<
      OpenCodeClient["experimental"]["automation"],
      "create" | "list" | "get" | "delete"
    >;
    mcp: Pick<OpenCodeClient["experimental"]["mcp"], "connect">;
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
    ): Promise<{ output?: unknown }>;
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

/** Per-request transport rules travel in one internal header: the SDK passes a signal and headers. */
const POLICY = "x-own-service-policy";
interface Policy {
  /** Reject a reply, error bodies included, larger than this. */
  maxResponseBytes?: number;
  /** The statuses a route may answer with a native error; any other is an unusable answer. */
  errorStatuses?: readonly number[];
}

function withPolicy(
  options: { headers?: HeadersInit; signal?: AbortSignal } | undefined,
  rules: Policy,
) {
  const headers = new Headers(options?.headers);
  headers.set(POLICY, JSON.stringify(rules));
  return { ...options, headers };
}

/** The statuses the native `rpc.call` route declares. */
const RPC_ERRORS = [400, 401, 404, 500];

async function decode(result: Response, maxResponseBytes?: number): Promise<unknown> {
  const contentType = result.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (contentType !== "application/json" && !contentType?.includes("+json")) {
    await result.body?.cancel().catch(() => undefined);
    throw new NativeTransportError("Invalid native API content type");
  }
  try {
    return maxResponseBytes === undefined
      ? await result.json()
      : await readBoundedJson(
          result,
          maxResponseBytes,
          () => new NativeResponseTooLargeError(maxResponseBytes),
        );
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
    body = await decode(result, maxResponseBytes);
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

/**
 * One native request under the plugin's transport rules: an answered one, or a classified error.
 * The SDK sends its requests through this, and so does the event stream.
 */
function transport(monitor?: RequestMonitor) {
  return async function send(input: URL, init: RequestInit): Promise<Response> {
    const headers = new Headers(init.headers);
    const { maxResponseBytes, errorStatuses }: Policy = JSON.parse(headers.get(POLICY) ?? "{}");
    headers.delete(POLICY);
    let result: Response;
    const finish = monitor?.started();
    try {
      // OpenCode closes a connection 5 seconds (plus a 1 second buffer) after its last response,
      // and Bun keeps it pooled longer. Bun sends the next request again on a new connection when
      // a pooled one closes first, but only a GET or HEAD (github.com/oven-sh/bun/issues/45138): a
      // POST written as that close lands fails with ECONNRESET. Every other method opens its own
      // connection, as Hoorse's daemon does.
      const method = (init.method ?? "GET").toUpperCase();
      result = await fetch(input, {
        ...init,
        headers,
        redirect: "error",
        ...(method === "GET" || method === "HEAD" ? {} : { keepalive: false }),
      });
    } catch (cause) {
      finish?.(false);
      init.signal?.throwIfAborted();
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
    if (!result.ok) return rejectResponse(result, errorStatuses !== undefined, maxResponseBytes);
    if (maxResponseBytes === undefined || !result.body) return result;
    const bytes = await readBoundedBytes(
      result,
      maxResponseBytes,
      () => new NativeResponseTooLargeError(maxResponseBytes),
    );
    return new Response(bytes.toString("utf8"), result);
  };
}

/** What the transport itself threw: the SDK wraps whatever its fetch throws, and this unwraps it. */
const thrown = new WeakSet<object>();

/** The SDK reports its own failures as `ClientError`; callers handle the plugin's transport errors. */
function native(error: unknown, signal?: AbortSignal): unknown {
  signal?.throwIfAborted();
  if (!(error instanceof ClientError)) return error;
  if (typeof error.cause === "object" && error.cause !== null && thrown.has(error.cause))
    return error.cause;
  // An unusable answer or a connection that broke mid-body: a mutation may have been admitted.
  return new NativeTransportError(`Invalid native API response (${error.message})`, {
    cause: error.cause ?? error,
  });
}

/** The client with every call reporting its failures through `native`. */
function guarded<Client extends object>(client: Client): Client;
function guarded(client: object): object {
  const copy: Record<string, unknown> = {};
  const members: [string, unknown][] = Object.entries(client);
  for (const [key, value] of members) {
    if (typeof value === "function")
      // `rpc` is a function that also carries `call`.
      copy[key] = Object.assign(async (...args: unknown[]) => {
        try {
          return await value(...args);
        } catch (error) {
          const options = args.at(-1);
          throw native(
            error,
            isRecord(options) && options.signal instanceof AbortSignal ? options.signal : undefined,
          );
        }
      }, guarded(value));
    else copy[key] = isRecord(value) ? guarded(value) : value;
  }
  return copy;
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
  const send = transport(info.monitor);
  const sdk = guarded(
    OpenCode.make({
      baseUrl: base.href,
      headers,
      fetch: Object.assign(
        (input: string | URL | Request, init?: RequestInit) =>
          send(new URL(input instanceof Request ? input.url : input), init ?? {}).catch(
            (error: unknown) => {
              if (typeof error === "object" && error !== null) thrown.add(error);
              throw error;
            },
          ),
        { preconnect: globalThis.fetch.preconnect },
      ),
    }),
  );
  return {
    ...sdk,
    session: {
      ...sdk.session,
      message: {
        ...sdk.session.message,
        async list(input, { maxResponseBytes, ...options } = {}) {
          if (
            maxResponseBytes !== undefined &&
            (!Number.isSafeInteger(maxResponseBytes) || maxResponseBytes <= 0)
          )
            throw new RangeError("Invalid native API response budget");
          return sdk.message.list(input, withPolicy(options, { maxResponseBytes }));
        },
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
        return sdk.rpc.call(
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the wire is JSON.stringify: callers hand over typed payloads whose optional fields it drops, which JsonValue cannot type
          { rpcID, method, input: input as JsonValue, location },
          withPolicy({ signal: options?.signal ?? signal }, { errorStatuses: RPC_ERRORS }),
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
          const url = new URL("api/event", base);
          for (const type of options.types ?? []) url.searchParams.append("types", type);
          const result = await readEvent(
            send(url, { headers, signal: controller.signal }),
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
