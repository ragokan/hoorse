// A daemon extension: what a build that serves several people (Trustme, docs/trustme.md) adds to the daemon. Hoorse's
// own daemon installs none, so every hook below stays unused and the daemon behaves as before.
import type { Logger } from "./logger.js";
import type { OpenCodeBridge } from "../opencode/index.js";
import type { OpenCodeScope } from "../opencode/scope.js";

export interface DaemonExtensionContext {
  hoorseHome: string;
  serverId: string;
  daemonVersion: string;
  /** The encrypted route's public key, as the pairing payload carries it; null when encrypted routes are off. */
  e2eePublicKey: string | null;
  bridge: Pick<OpenCodeBridge, "forward" | "publish" | "observeEvents">;
  logger: Logger;
  /** Closes every connection a principal holds (a signed-out device). */
  disconnect(principalId: string): void;
}

export interface DaemonExtension {
  /** Runs once the daemon has its identity and OpenCode bridge, before it accepts a connection. */
  start?(context: DaemonExtensionContext): Promise<void> | void;
  stop?(): Promise<void> | void;
  /**
   * Answers an HTTP request before the daemon's own routes, an encrypted hostname's refusal included; undefined leaves
   * it to them. Never sees WebSocket upgrades.
   */
  http?(
    request: Request,
    encryptedHost: boolean,
    /** The socket's remote address (a tunnel's own connector for its hostname). */
    peer: string | undefined,
  ): Promise<Response | undefined>;
  /** More paths that open the encrypted route, as `/ws/e2ee` does, on every hostname. */
  e2eePaths?: readonly string[];
  /**
   * Who a WebSocket upgrade comes from: a principal the daemon admits without its password, `extensionOnly` to admit
   * the hello by `admitPassword` alone (never the daemon's password), a response refusing the upgrade, or undefined
   * for the daemon's own admission (`admitPassword`, then the password or local credential as `owner`).
   */
  identify?(
    request: Request,
    encryptedHost: boolean,
  ): Promise<{ principalId: string } | { extensionOnly: true } | Response | undefined>;
  /** The principal a hello's password names by the extension's own credentials, or undefined; checked first. */
  admitPassword?(password: string): { principalId: string } | undefined;
  /** What a principal sees through the OpenCode tunnel; undefined sees everything, as Hoorse's owner does. */
  openCodeScope?(principalId: string): OpenCodeScope | undefined;
  /**
   * Who may hear about a session (completion, question, permission): a test over principals, read before each notification. A
   * failure skips this attempt; the notification is retried.
   */
  pushAudience?(sessionID: string): Promise<(principalId: string) => boolean>;
}

let installed: DaemonExtension | undefined;

/** Installs the process's extension; its entry calls this before it starts the daemon process. */
export function installDaemonExtension(extension: DaemonExtension): void {
  if (installed) throw new Error("A daemon extension is already installed");
  installed = extension;
}

export function installedDaemonExtension(): DaemonExtension | undefined {
  return installed;
}
