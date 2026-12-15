import { join } from "node:path";
import { parseArgs } from "node:util";
import { TESTED_OPENCODE_VERSION } from "opencode-improved/opencode-version";
import {
  exportTestOpenCode,
  installTestOpenCode as installBinary,
  latestOpenCodeVersion,
  type OpenCodeInstallOptions,
} from "opencode-improved/test-utils/opencode-binary";
import { cacheRoot } from "../scripts/cache-root";

export { exportTestOpenCode, latestOpenCodeVersion };
export {
  OpenCodeInstallError,
  testOpenCodeVersion,
} from "opencode-improved/test-utils/opencode-binary";

export function installTestOpenCode(options: OpenCodeInstallOptions = {}) {
  return installBinary({
    ...options,
    cacheRoot:
      options.cacheRoot ?? process.env.HOORSE_TEST_OPENCODE_CACHE ?? join(cacheRoot(), "opencode"),
  });
}

// Usage: bun test-utils/opencode-binary.ts [<version>] [--env-file <file>]
//        bun test-utils/opencode-binary.ts --latest-version
if (import.meta.main) {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: { "env-file": { type: "string" }, "latest-version": { type: "boolean" } },
  });
  if (values["latest-version"]) {
    process.stdout.write(`${await latestOpenCodeVersion()}\n`);
  } else {
    const installed = await installTestOpenCode({
      version: positionals[0] ?? TESTED_OPENCODE_VERSION,
    });
    if (values["env-file"]) await exportTestOpenCode(installed, values["env-file"]);
    process.stdout.write(`${installed.binary}\n`);
  }
}
