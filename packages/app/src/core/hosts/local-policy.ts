// Whether the app has a built-in "local" host: the Mac app of a build that runs a daemon on this machine. A build
// that never does (Trustme's daemon lives on one household host, so its app lists only that host) passes its build object.
export function includeLocalHost(os: string, build: object | null): boolean {
  return os === "macos" && build === null;
}

/** The local daemon module the app starts and shows in Settings, or null in a build that has no local host. */
export function localDaemonFor<T>(os: string, build: object | null, daemon: T | null | undefined): T | null {
  return includeLocalHost(os, build) ? (daemon ?? null) : null;
}
