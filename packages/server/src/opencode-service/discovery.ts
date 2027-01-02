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

export function headers(endpoint: { password: string } | Endpoint): Headers {
  if (!("password" in endpoint)) return new Headers(Service.headers(endpoint));
  return new Headers({
    Authorization: `Basic ${Buffer.from(`opencode:${endpoint.password}`).toString("base64")}`,
  });
}
