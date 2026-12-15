import { join } from "node:path";

/** oc-plugin's directory, which the fixtures' OpenCode loads as a local plugin. */
export const OC_PLUGIN_ROOT = join(import.meta.dirname, "../packages/oc-plugin");
