import packageJson from "../../package.json" with { type: "json" };

declare const HOORSE_VERSION: string;

/** A compiled binary carries its release version; a run from source reads this package's. */
export function resolveDaemonVersion(): string {
  return typeof HOORSE_VERSION !== "undefined" ? HOORSE_VERSION : packageJson.version;
}
