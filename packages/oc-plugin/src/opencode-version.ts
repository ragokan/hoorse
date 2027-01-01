export const TESTED_OPENCODE_VERSION = "2.7.0";

export type OpenCodeVersionComparison = "older" | "equal" | "newer";

// CLI output includes the name; the server info endpoint returns the version alone. Bun.semver
// rejects a core number of 2^64 or more, so those are capped at 19 digits and read as invalid.
const VERSION =
  /^(?:opencode v)?((0|[1-9]\d{0,18})\.(0|[1-9]\d{0,18})\.(0|[1-9]\d{0,18})(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][\da-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][\da-zA-Z-]*))*))?(?:\+[\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*)?)$/;

export class InvalidOpenCodeVersionError extends Error {
  constructor(public readonly output: string) {
    super(`Invalid OpenCode version: ${JSON.stringify(output)}`);
    this.name = "InvalidOpenCodeVersionError";
  }
}

export function parseOpenCodeVersion(output: string): string {
  const match = VERSION.exec(output.trim());
  if (!match) throw new InvalidOpenCodeVersionError(output);
  return match[1];
}

/** Newer versions warn; older versions are below the supported minimum. Callers own presentation. */
export function compareOpenCodeVersion(version: string): OpenCodeVersionComparison {
  // The tested minimum is a stable release; its prereleases precede it.
  const order = Bun.semver.order(parseOpenCodeVersion(version), TESTED_OPENCODE_VERSION);
  if (order < 0) return "older";
  return order > 0 ? "newer" : "equal";
}

/** False for an older version and for text that is no version. */
export function meetsMinimum(version: string): boolean {
  try {
    return compareOpenCodeVersion(version) !== "older";
  } catch (error) {
    if (error instanceof InvalidOpenCodeVersionError) return false;
    throw error;
  }
}
