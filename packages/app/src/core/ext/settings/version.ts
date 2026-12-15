import { parseOpenCodeVersion, TESTED_OPENCODE_VERSION, type OpenCodeVersionComparison } from "@hoorse/protocol/opencode-version";
import { compareSemver } from "../../model/host-availability";
import type { ReadState } from "../resource";

export interface OpenCodeVersion {
  version: string;
  comparison: OpenCodeVersionComparison;
}

export function openCodeVersion(version: string): OpenCodeVersion {
  try {
    // The plugin's comparator uses Bun.semver; QuickJS uses the app's semver comparator.
    const order = compareSemver(parseOpenCodeVersion(version), TESTED_OPENCODE_VERSION) ?? -1;
    return { version, comparison: order < 0 ? "older" : order > 0 ? "newer" : "equal" };
  } catch {
    return { version, comparison: "older" };
  }
}

export function serviceVersionMessage({ version, comparison }: OpenCodeVersion): string | null {
  if (comparison === "older")
    return `OpenCode ${version} is older than the tested ${TESTED_OPENCODE_VERSION}. Update OpenCode to make changes.`;
  if (comparison === "newer") return `OpenCode ${version} is newer than the tested ${TESTED_OPENCODE_VERSION}.`;
  return null;
}

export function settingsWritesAllowed(service: ReadState<OpenCodeVersion | null>, mismatch: string | null) {
  const info = service.phase === "ready" ? service.data : null;
  return {
    allowed: !mismatch && info !== null && info.comparison !== "older",
    banner: mismatch ?? (info?.comparison === "older" ? serviceVersionMessage(info) : null),
  };
}
