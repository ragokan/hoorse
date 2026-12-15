import packageJson from "../package.json" with { type: "json" };

declare const HOORSE_VERSION: string;

export function resolveCliVersion(): string {
  if (typeof HOORSE_VERSION !== "undefined") return HOORSE_VERSION;
  const version = packageJson.version.trim();
  if (version.length > 0) return version;
  throw new Error("Unable to resolve @hoorse/cli version from package.json.");
}
