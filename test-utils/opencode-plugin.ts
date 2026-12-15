import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

// Playwright loads this helper as CommonJS; Bun loads it as ESM.
const override = process.env.HOORSE_TEST_PLUGIN_ROOT;
export const OPENCODE_IMPROVED_ROOT = override
  ? resolve(override)
  : dirname(createRequire(resolve("package.json")).resolve("opencode-improved/package.json"));
