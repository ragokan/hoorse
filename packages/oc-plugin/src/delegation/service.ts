import { ownService as discover, OwnServiceError } from "../runtime/own-service.js";
import { Error as ToolError } from "@opencode/plugin/promise/tool";
import {
  compareOpenCodeVersion,
  InvalidOpenCodeVersionError,
  TESTED_OPENCODE_VERSION,
} from "../opencode-version.js";

class DelegationServiceError extends ToolError {
  constructor(
    readonly code: OwnServiceError["code"] | "service_version_unsupported",
    message: string,
  ) {
    super({ message });
  }
}

export async function ownService(signal?: AbortSignal) {
  try {
    const client = await discover();
    const info = await client.server.info({
      signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(5_000)]),
    });
    const refusalMessage = `Delegation service identity does not match or version is below ${TESTED_OPENCODE_VERSION}`;
    if (info?.pid !== process.pid)
      throw new DelegationServiceError("service_owner_mismatch", refusalMessage);
    if (typeof info.version !== "string" || !meetsMinimum(info.version))
      throw new DelegationServiceError("service_version_unsupported", refusalMessage);
    return client;
  } catch (error) {
    if (error instanceof OwnServiceError) {
      signal?.throwIfAborted();
      throw new DelegationServiceError(
        error.code,
        "Delegation needs this process's managed OpenCode service",
      );
    }
    throw error;
  }
}

export function meetsMinimum(version: string) {
  try {
    return compareOpenCodeVersion(version) !== "older";
  } catch (error) {
    if (error instanceof InvalidOpenCodeVersionError) return false;
    throw error;
  }
}
