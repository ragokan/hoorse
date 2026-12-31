import "@hoorse/protocol/arktype.config";
import { type } from "arktype";
import { Service, type Endpoint } from "@opencode/client/service";

const RegistrationUrl = type("string.trim")
  .to("string.url")
  .pipe((url) => url.replace(/[\t\n\r]/g, ""));

// The endpoint fields of OpenCode's shared-service registration (`$XDG_STATE_HOME/opencode/
// service.json`), as the bridge's `serviceFile` and the test fixtures read it.
export const Registration = type({
  id: "string > 0",
  pid: "number.integer & number.safe & number > 0",
  version: "string > 0",
  url: RegistrationUrl,
  password: "string > 0",
});
export type Registration = typeof Registration.infer;

const Info = type({ pid: "number.integer & number.safe & number > 0", version: "string" });

export class IdentityError extends Error {
  constructor() {
    super("OpenCode record does not match its authenticated process");
  }
}

export class ProbeError extends Error {
  constructor(public readonly status: number) {
    super(`OpenCode readiness probe returned HTTP ${status}`);
  }
}

export function headers(endpoint: { password: string } | Endpoint): Headers {
  if (!("password" in endpoint)) return new Headers(Service.headers(endpoint));
  return new Headers({
    Authorization: `Basic ${Buffer.from(`opencode:${endpoint.password}`).toString("base64")}`,
  });
}

export async function discover(file: string): Promise<Registration> {
  const registration = Registration.assert(JSON.parse(await Bun.file(file).text()));
  // The probe carries the password: a registration whose process is gone names whatever listens there now.
  process.kill(registration.pid, 0);
  const response = await fetch(new URL("/api/info", registration.url), {
    headers: headers(registration),
    signal: AbortSignal.timeout(2000),
  });
  if (!response.ok) throw new ProbeError(response.status);
  const info = Info.assert(await response.json());
  const current = Registration.assert(JSON.parse(await Bun.file(file).text()));
  const identityMatches = info.pid === registration.pid && info.version === registration.version;
  const recordMatches =
    current.id === registration.id &&
    current.pid === registration.pid &&
    current.version === registration.version &&
    current.url === registration.url &&
    current.password === registration.password;
  if (!identityMatches || !recordMatches) throw new IdentityError();
  return registration;
}
