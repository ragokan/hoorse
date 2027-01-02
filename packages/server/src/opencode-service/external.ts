import "@hoorse/protocol/arktype.config";
import { homedir } from "node:os";
import { Service, type Endpoint } from "@opencode/client/service";
import { registrationFile } from "hoorse-oc-plugin/registration-file";
import { Registration } from "./discovery.js";

export interface ExternalService {
  url?: string;
  password?: string;
  passwordSource?: "native";
}

export interface NativeServiceEndpoint extends Endpoint {
  instance: Pick<Registration, "pid" | "version">;
}

export function nativeRegistrationFile(environment: NodeJS.ProcessEnv): string {
  if (environment.NODE_ENV === "test" && !environment.XDG_STATE_HOME)
    throw new Error("Tests must supply the native state root");
  // OpenCode 2.4.3 treats an empty XDG_STATE_HOME as unset and registers under ~/.local/state.
  return registrationFile(environment, environment.HOME ?? homedir());
}

export async function privateRegistration(file: string) {
  const metadata = await Bun.file(file).stat();
  if (!metadata.isFile() || metadata.mode & 0o077)
    throw new Error("Native OpenCode registration must be private");
  if (process.getuid && metadata.uid !== process.getuid())
    throw new Error("Native OpenCode registration belongs to another user");
  return Bun.file(file).text();
}

// The SDK's health proof gives `/api/info` a fixed 2 s (`Service.discover` takes no timing option)
// and answers undefined for a timeout and a refusal alike. A native server blocked for longer, as
// on a host running CI, then read as "unavailable" to calls that were fine to wait: on 11-12 at
// 19:51 calls already in flight waited 5 s and succeeded while new ones failed at exactly 2 s. A
// refusal answers at once, so only an attempt that ran its whole window is repeated, within the
// budget; a server that stays silent still fails, after the budget instead of after one window.
const PROOF_WINDOW_MS = 2_000;
const PROOF_BUDGET_MS = 8_000;

async function discoverNative(file: string): Promise<{
  endpoint: Awaited<ReturnType<typeof Service.discover>>;
  version: string | undefined;
}> {
  const started = performance.now();
  for (;;) {
    const attempt = performance.now();
    let version: string | undefined;
    const endpoint = await Service.discover({
      file,
      // Discovery proves health/protocol; Hoorse still permits reads from older runtimes.
      version(value) {
        version = value;
        return true;
      },
    });
    const now = performance.now();
    const timedOut = now - attempt >= PROOF_WINDOW_MS - 100;
    if (endpoint || !timedOut || now - started > PROOF_BUDGET_MS - PROOF_WINDOW_MS)
      return { endpoint, version };
  }
}

async function nativeEndpoint(environment: NodeJS.ProcessEnv): Promise<NativeServiceEndpoint> {
  const file = nativeRegistrationFile(environment);
  const before = await privateRegistration(file);
  const registration = Registration.assert(JSON.parse(before));
  const url = new URL(registration.url);
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (
    !loopback ||
    url.protocol !== "http:" ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new Error("Native OpenCode registration must name a loopback HTTP endpoint");
  // The probe carries the password: a registration whose process is gone names whatever listens there now.
  process.kill(registration.pid, 0);
  const { endpoint, version } = await discoverNative(file);
  if (!endpoint || !endpoint.auth || !version)
    throw new Error("Native OpenCode registration is unavailable");
  // The SDK reopens the trusted native path. Do not pair metadata with a changed registration.
  if (
    (await privateRegistration(file)) !== before ||
    endpoint.url !== registration.url ||
    endpoint.auth.password !== registration.password
  )
    throw new Error("Native OpenCode registration changed during discovery");
  return { ...endpoint, instance: { pid: registration.pid, version } };
}

export async function externalEndpoint(service: ExternalService, environment: NodeJS.ProcessEnv) {
  if (service.passwordSource === "native") {
    if (service.password !== undefined)
      throw new Error("Native credentials cannot be mixed with an inline password");
    return nativeEndpoint(environment);
  }
  if (!service.url) throw new Error("External OpenCode URL is not configured");
  if (!service.password) throw new Error("External OpenCode credentials are not configured");
  return { url: service.url, password: service.password };
}
