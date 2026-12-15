import { BETA_DAEMON_PORT, DEFAULT_DAEMON_PORT } from "@hoorse/protocol/daemon-endpoints";

/**
 * Production and dev daemon defaults, current and planned, and the installed OpenCode service's.
 * A test daemon on one of these ports would collide with the developer's real daemon or be
 * mistaken for it.
 */
const PROTECTED_PORTS = new Set([
  6767,
  6768,
  6868,
  6869,
  DEFAULT_DAEMON_PORT,
  BETA_DAEMON_PORT,
  49374,
]);
const PROTECTED_PORTS_TEXT = (() => {
  const ports = [...PROTECTED_PORTS];
  return `${ports.slice(0, -1).join(", ")} and ${ports.at(-1)}`;
})();

/** Throws when a test would bind or connect to a production or dev daemon port. */
export function assertSafeDaemonPort(port: number): void {
  if (PROTECTED_PORTS.has(port)) {
    throw new Error(
      `Refusing to use port ${port} in a test: ${PROTECTED_PORTS_TEXT} belong to the production and dev daemons and the installed OpenCode service. Use getAvailablePort() from test-utils/ports.ts.`,
    );
  }
}

/** Applies the port guard to a HOORSE_LISTEN override, when present. */
export function assertSafeListenEnv(env: NodeJS.ProcessEnv | undefined): void {
  const match = /:(\d+)$/.exec(env?.HOORSE_LISTEN ?? "");
  if (match) assertSafeDaemonPort(Number(match[1]));
}

/**
 * Reserve and release an ephemeral TCP port, returning the port number.
 * Tests can use this to reduce port collision flakiness when spawning daemons.
 * Never returns a protected port.
 */
export async function getAvailablePort(): Promise<number> {
  const server = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const { port } = server;
  server.stop(true);
  return PROTECTED_PORTS.has(port) ? getAvailablePort() : port;
}
