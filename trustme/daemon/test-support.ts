// What the daemon's tests share: an Access team that signs assertions, the extension started over a stub bridge, and an
// RPC as a person's connection makes it.
import { join } from "node:path";
import type {
  DaemonExtension,
  DaemonExtensionContext,
} from "../../packages/server/src/server/extension";
import { createLogger } from "../../packages/server/src/server/logger";
import { AccessCerts } from "./access";

type Bridge = DaemonExtensionContext["bridge"];
type Scope = NonNullable<ReturnType<NonNullable<DaemonExtension["openCodeScope"]>>>;

/** A team's signing key: the certs that verify with it, `sign` for any claims and `signIn` for a member's email. */
export async function accessSigner(options: { now?: () => number; onFetch?: () => void } = {}) {
  const keys = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const jwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
  const certs = new AccessCerts(
    (team) => `https://${team}/certs`,
    Object.assign(
      async () => {
        options.onFetch?.();
        return Response.json({ keys: [{ ...jwk, kid: "k1" }] });
      },
      { preconnect: () => {} },
    ),
    options.now,
  );
  const sign = async (claims: Record<string, unknown>, kid = "k1") => {
    const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const head = `${part({ alg: "RS256", kid })}.${part(claims)}`;
    const signature = await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      keys.privateKey,
      new TextEncoder().encode(head),
    );
    return `${head}.${Buffer.from(signature).toString("base64url")}`;
  };
  const signIn = (team: string, aud: string) => (email: string) => {
    const now = Math.floor(Date.now() / 1000);
    const claims = { iss: `https://${team}`, aud: [aud], exp: now + 3600, nbf: now - 60, email };
    return sign(claims);
  };
  return { certs, sign, signIn };
}

/** An OpenCode answer with a status and, for a 200, a JSON body. */
export function openCodeResponse(data?: unknown) {
  return {
    type: "opencode.call.response" as const,
    payload: {
      requestId: "",
      status: data === undefined ? 404 : 200,
      headers: {},
      body:
        data === undefined ? { encoding: "empty" as const } : { encoding: "json" as const, data },
      error: null,
    },
  };
}

/** Starts the extension as the daemon does, over an OpenCode that answers 404 unless `bridge` says otherwise. */
export async function startExtension(
  extension: DaemonExtension,
  root: string,
  {
    disconnect = () => {},
    ...bridge
  }: Partial<Bridge> & Partial<Pick<DaemonExtensionContext, "disconnect">> = {},
) {
  await extension.start!({
    hoorseHome: join(root, "daemon"),
    serverId: "srv",
    daemonVersion: "0.0.0",
    e2eePublicKey: null,
    bridge: {
      forward: async () => openCodeResponse(),
      publish() {},
      observeEvents: () => () => undefined,
      ...bridge,
    },
    logger: createLogger({ level: "silent" }),
    disconnect,
  });
}

/** One RPC on a connection's scope, as the daemon returns it. */
export const rpc = (scope: Scope, method: string, input: unknown = {}) =>
  scope.answer!({
    type: "opencode.call.request",
    requestId: "r",
    method: "POST",
    path: `/api/rpc/opencode-improved/${method}`,
    body: { input },
  });

/** An RPC by principal, on a new connection each time, with the reply as it arrives over the wire. */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- the caller names what its method answers
export function rpcOf<Output = unknown>(extension: DaemonExtension) {
  return async (principal: string, method: string, input: unknown = {}) => {
    const reply: { status: number; body: { output?: Output; error?: string } } = JSON.parse(
      JSON.stringify(await rpc(extension.openCodeScope!(principal)!, method, input)),
    );
    return reply;
  };
}
