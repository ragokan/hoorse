import "@hoorse/protocol/arktype.config";
import { stat } from "node:fs/promises";
import { type, TraversalError } from "arktype";
import type { OpenCodeErrorCode } from "@hoorse/protocol/opencode";
import {
  compareOpenCodeVersion,
  TESTED_OPENCODE_VERSION,
  type OpenCodeVersionComparison,
} from "@hoorse/protocol/opencode-version";
import {
  discover,
  headers as serviceHeaders,
  IdentityError,
  ProbeError,
  type Registration,
} from "../opencode-service/discovery.js";
import type { NativeServiceEndpoint } from "../opencode-service/external.js";
import { errorCode } from "../utils/errno.js";

/** What the app shows when OpenCode cannot be reached; it names no URL or native error. */
export const OPENCODE_UNAVAILABLE = "OpenCode is unavailable";

/**
 * Why OpenCode was unavailable, as fixed categories. The underlying error can name the service URL,
 * so it is dropped and only this is kept, as the fault's non-enumerable `cause`: it never reaches
 * the wire or a log line. Tests read it through `OpenCodeBridgeOptions.onFault`.
 */
export interface OpenCodeFaultCause {
  stage: "discovery" | "version" | "call";
  kind:
    | "refused"
    | "reset"
    | "timeout"
    | "aborted"
    | "http"
    | "parse"
    | "identity"
    | "registration"
    | "other";
}
const REGISTRATION_ERRORS = new Set(["ENOENT", "ENOTDIR", "EISDIR", "EACCES", "EPERM", "ESRCH"]);
export function faultCause(stage: OpenCodeFaultCause["stage"], error: unknown): OpenCodeFaultCause {
  const code = errorCode(error);
  const name = error instanceof Error || error instanceof DOMException ? error.name : undefined;
  let kind: OpenCodeFaultCause["kind"] = "other";
  if (error instanceof ProbeError) kind = "http";
  else if (error instanceof IdentityError) kind = "identity";
  else if (code === "ECONNREFUSED") kind = "refused";
  else if (code === "ECONNRESET" || code === "EPIPE") kind = "reset";
  else if (name === "TimeoutError") kind = "timeout";
  else if (name === "AbortError") kind = "aborted";
  else if (error instanceof SyntaxError || error instanceof TraversalError) kind = "parse";
  else if (typeof code === "string" && REGISTRATION_ERRORS.has(code)) kind = "registration";
  return { stage, kind };
}

export class OpenCodeFault extends Error {
  declare readonly cause?: OpenCodeFaultCause;
  constructor(
    public readonly code: OpenCodeErrorCode,
    message: string,
    options?: { cause?: OpenCodeFaultCause },
  ) {
    super(message, options);
    this.name = "OpenCodeFault";
  }
}
export type OpenCodeEndpoint = Pick<Registration, "url" | "password"> | NativeServiceEndpoint;
// The daemon logger: warnings and errors become problem-log entries.
export interface OpenCodeLogger {
  info(fields: Record<string, unknown>, message: string): void;
  debug(fields: Record<string, unknown>, message: string): void;
  warn(fields: Record<string, unknown>, message: string): void;
  error(fields: Record<string, unknown>, message: string): void;
}
export interface OpenCodeConnectionOptions {
  // A fixed endpoint: external mode's configured service, or a test's.
  endpoint?: OpenCodeEndpoint;
  // Observation-only native discovery, resolved on each new connection/request.
  endpointProvider?: () => Promise<OpenCodeEndpoint>;
  // Passive, non-secret metadata for a sustained outage; never used to authorize a connection.
  unavailableContext?: () => Promise<Record<string, unknown>>;
  // Managed discovery record; also protects the private native path when a provider owns discovery.
  serviceFile?: string;
  logger?: OpenCodeLogger;
}
interface Proof {
  endpoint: OpenCodeEndpoint;
  // `registrationStamp` of the file it was read from.
  registration: string | undefined;
}
interface Instance {
  pid: number;
  version: string;
}

const Info = type({ pid: "number.integer & number.safe", version: "string" });
// Instances already reported to the problem log, newest last.
const MAX_REPORTED = 64;

function olderMessage(version: string): string {
  return `OpenCode ${version} is older than the tested ${TESTED_OPENCODE_VERSION}. Update OpenCode to make changes.`;
}
function newerMessage(version: string): string {
  return `OpenCode ${version} is newer than the tested ${TESTED_OPENCODE_VERSION}.`;
}
// An unrecognized version can't be trusted with changes.
function compare(version: string): OpenCodeVersionComparison {
  try {
    return compareOpenCodeVersion(version);
  } catch {
    return "older";
  }
}

function checkedEndpoint(endpoint: OpenCodeEndpoint): OpenCodeEndpoint {
  const url = URL.parse(endpoint.url);
  const http = url?.protocol === "http:" || url?.protocol === "https:";
  if (!url || !http || url.username || url.password || url.search || url.pathname !== "/")
    throw new OpenCodeFault("opencode_unavailable", "OpenCode service URL is invalid");
  return { ...endpoint, url: url.origin };
}

/** Changes whenever the registration is written; a missing file is the proof's to report. */
async function registrationStamp(file: string | undefined): Promise<string | undefined> {
  if (file === undefined) return undefined;
  try {
    const { ino, mtimeMs } = await stat(file);
    return `${ino}:${mtimeMs}`;
  } catch {
    return undefined;
  }
}
function isRunning(endpoint: OpenCodeEndpoint): boolean {
  if (!("instance" in endpoint)) return true;
  try {
    process.kill(endpoint.instance.pid, 0);
    return true;
  } catch {
    return false;
  }
}

export class OpenCodeConnection {
  readonly serviceFile: string | undefined;
  readonly logger: OpenCodeLogger | undefined;
  // The registration proven since the last `forget`; `fetch` sends the password to no other.
  private proven: Proof | undefined;
  // The proof running right now; callers that arrive meanwhile share it.
  private proving: Promise<Proof> | undefined;
  // How often `forget` ran: a proof that started before the last one is not used.
  private forgets = 0;
  // A fixed endpoint's instance, read from `/api/info` once per URL.
  private info: { url: string; value: Promise<Instance> } | undefined;
  private readonly reported = new Set<string>();
  constructor(private readonly options: OpenCodeConnectionOptions) {
    this.logger = options.logger;
    this.serviceFile = options.serviceFile;
  }
  async unavailableContext(): Promise<Record<string, unknown>> {
    return (
      this.options.unavailableContext?.().catch(() => ({ reason: "diagnosis_unavailable" })) ?? {}
    );
  }
  /**
   * The service's endpoint. A registration is proven with file reads and an authenticated request, so
   * one proof serves every call while the registered process runs and its file stays as it was, until
   * `forget`. A proof that `forget` overtook may describe the service that just went away, so its
   * callers wait for the next one, whether it succeeded or failed.
   */
  async endpoint(): Promise<OpenCodeEndpoint> {
    if (this.options.endpoint) return checkedEndpoint(this.options.endpoint);
    for (;;) {
      const standing = this.proven && (await this.standing());
      if (standing) return standing;
      const proving = (this.proving ??= this.prove());
      const { forgets } = this;
      try {
        const proof = await proving;
        if (this.forgets !== forgets) continue;
        this.proven = proof;
        return proof.endpoint;
      } catch (error) {
        if (this.forgets !== forgets) continue;
        if (error instanceof OpenCodeFault) throw error;
        throw new OpenCodeFault(
          "opencode_unavailable",
          error instanceof Error && error.name === "TimeoutError"
            ? "OpenCode took too long to respond. Try again."
            : OPENCODE_UNAVAILABLE,
          { cause: faultCause("discovery", error) },
        );
      } finally {
        if (this.proving === proving) this.proving = undefined;
      }
    }
  }
  // The proven endpoint, while its process runs and its registration was not written since. Whatever
  // listens at a dead process's address must not get the password.
  private async standing(): Promise<OpenCodeEndpoint | undefined> {
    while (this.proven) {
      const { proven } = this;
      const registration = await registrationStamp(this.serviceFile);
      if (this.proven !== proven) continue;
      if (registration === proven.registration && isRunning(proven.endpoint))
        return proven.endpoint;
      this.forget();
    }
    return undefined;
  }
  private async prove(): Promise<Proof> {
    // Read first: a file written while the proof runs is proven again.
    const registration = this.serviceFile && (await registrationStamp(this.serviceFile));
    return { endpoint: await this.discovered(), registration };
  }
  // Managed records use discovery.ts; native external endpoints use the SDK's passive discovery.
  private async discovered(): Promise<OpenCodeEndpoint> {
    if (this.options.endpointProvider)
      return checkedEndpoint(await this.options.endpointProvider());
    if (this.serviceFile === undefined)
      throw new OpenCodeFault("opencode_unavailable", "OpenCode service is not configured");
    const { url, password, pid, version } = await discover(this.serviceFile);
    return checkedEndpoint({ url, password, instance: { pid, version } });
  }
  /**
   * Proves again an endpoint its caller took before the last `forget`. A service that now has another
   * address or password is not the one the caller prepared its request for, so the call is refused.
   */
  private async requireProven(endpoint: OpenCodeEndpoint): Promise<void> {
    if (this.options.endpoint || endpoint === (await this.standing())) return;
    const current = await this.endpoint();
    if (
      current.url !== endpoint.url ||
      serviceHeaders(current).get("authorization") !== serviceHeaders(endpoint).get("authorization")
    )
      throw new OpenCodeFault("opencode_unavailable", OPENCODE_UNAVAILABLE, {
        cause: { stage: "discovery", kind: "registration" },
      });
  }
  // Every caller passes the signal that bounds its request: Bun's idle timer is off below.
  async fetch(
    endpoint: OpenCodeEndpoint,
    target: string,
    init: RequestInit & { signal: AbortSignal },
  ) {
    await this.requireProven(endpoint);
    const headers = new Headers(init.headers);
    serviceHeaders(endpoint).forEach((value, name) => headers.set(name, value));
    // Bun asks for gzip by default, and OpenCode then compresses every reply only for this process to
    // unpack it: most of what a history page costs OpenCode.
    headers.set("accept-encoding", "identity");
    // Errors are rethrown by callers without their message: it may name the URL.
    let response: Response;
    try {
      // Bun drops a connection idle for 5 minutes, and a long plugin RPC (sessions.archive, up
      // to 10) stays quiet that long. OpenCode's own client turns the idle timer off too; every
      // caller passes an AbortSignal, which is the deadline.
      // OpenCode closes a connection 60 s after its last response (6 s before 2.6.4), and Bun keeps it
      // pooled longer.
      // Bun resends a GET whose pooled connection closes before any response byte, but no other
      // method (github.com/oven-sh/bun/issues/45138): a POST written as that close lands fails
      // with ECONNRESET. Every other method opens its own connection.
      const method = (init.method ?? "GET").toUpperCase();
      response = await fetch(new URL(target, endpoint.url), {
        ...init,
        headers,
        redirect: "error",
        timeout: false,
        ...(method === "GET" || method === "HEAD" ? {} : { keepalive: false }),
      });
    } catch (error) {
      this.requestFailed(init.signal);
      throw error;
    }
    if (response.status === 401) this.forget();
    return response;
  }
  // A newer service works with a warning; an older or unrecognized one keeps reads and events
  // but refuses mutations. Each instance is reported to the problem log once.
  async requireTestedVersion(endpoint: OpenCodeEndpoint) {
    let instance: Instance;
    try {
      instance = await this.instance(endpoint);
    } catch (error) {
      throw new OpenCodeFault("opencode_unavailable", OPENCODE_UNAVAILABLE, {
        cause: faultCause("version", error),
      });
    }
    const comparison = compare(instance.version);
    this.report(endpoint, instance, comparison);
    if (comparison === "older")
      throw new OpenCodeFault("version_mismatch", olderMessage(instance.version));
  }
  // The event stream checks each instance it connects to, before anyone tries a change.
  async observeVersion(endpoint: OpenCodeEndpoint) {
    // A probe: a version mismatch is reported by this.report before this throws, and an unreachable service fails the request that follows.
    await this.requireTestedVersion(endpoint).catch(() => {});
  }
  /** A failed request can mean the service is gone; one its own caller cancelled says nothing about it. */
  requestFailed(signal: AbortSignal | undefined) {
    if (signal?.aborted && signal.reason?.name !== "TimeoutError") return;
    this.forget();
  }
  /** The service may be gone or replaced: the next request proves the registration before it is sent. */
  forget() {
    this.forgets++;
    this.proven = undefined;
    this.proving = undefined;
    this.info = undefined;
  }

  private async instance(endpoint: OpenCodeEndpoint): Promise<Instance> {
    if ("instance" in endpoint) return endpoint.instance;
    let cached = this.info;
    if (cached?.url !== endpoint.url) {
      const value = this.fetch(endpoint, "/api/info", { signal: AbortSignal.timeout(10_000) })
        .then((response) => response.json())
        .then((info: unknown) => Info.assert(info));
      cached = { url: endpoint.url, value };
      this.info = cached;
      value.catch(() => {
        if (this.info?.value === value) this.info = undefined;
      });
    }
    return await cached.value;
  }

  private report(endpoint: OpenCodeEndpoint, instance: Instance, comparison: string) {
    if (comparison === "equal" || !this.logger) return;
    const key = `${endpoint.url}|${instance.pid}|${instance.version}`;
    if (this.reported.has(key)) return;
    this.reported.add(key);
    if (this.reported.size > MAX_REPORTED)
      this.reported.delete(this.reported.values().next().value!);
    const fields = {
      code: `opencode.version.${comparison}`,
      version: instance.version,
      tested: TESTED_OPENCODE_VERSION,
    };
    if (comparison === "older") this.logger.error(fields, olderMessage(instance.version));
    else this.logger.warn(fields, newerMessage(instance.version));
  }
}
