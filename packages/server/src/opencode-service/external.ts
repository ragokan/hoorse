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

async function discover(file: string, budgetMs: number) {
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
    const timedOut = !endpoint && now - attempt >= PROOF_WINDOW_MS - 100;
    if (!timedOut || now - started > budgetMs - PROOF_WINDOW_MS)
      return { endpoint, version, timedOut };
  }
}

function requireLoopback(registered: string) {
  const url = new URL(registered);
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
}

/**
 * The service a registration file names, proven by the SDK's authenticated health probe. By default
 * the daemon follows whatever OpenCode registered and waits one probe window. `native`, external
 * mode's password source, takes only a private registration on loopback and gives a stalled server
 * the whole budget.
 */
export async function registeredEndpoint(
  file: string,
  native = false,
): Promise<NativeServiceEndpoint> {
  const read = () => (native ? privateRegistration(file) : Bun.file(file).text());
  const before = await read();
  const registration = Registration.assert(JSON.parse(before));
  if (native) requireLoopback(registration.url);
  // The probe carries the password: a registration whose process is gone names whatever listens there now.
  process.kill(registration.pid, 0);
  const budget = native ? PROOF_BUDGET_MS : PROOF_WINDOW_MS;
  const { endpoint, version, timedOut } = await discover(file, budget);
  // The app says OpenCode took too long, not that it is gone.
  if (timedOut && !native)
    throw new DOMException("OpenCode did not answer in time", "TimeoutError");
  if (!endpoint?.auth || !version) throw new Error("Native OpenCode registration is unavailable");
  // The SDK reads the file itself. Do not pair metadata with a changed registration.
  if (
    (await read()) !== before ||
    endpoint.url !== registration.url ||
    endpoint.auth.password !== registration.password
  )
    throw new Error("Native OpenCode registration changed during discovery");
  return { ...endpoint, instance: { pid: registration.pid, version } };
}
