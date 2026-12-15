// The one ArkType configuration for every Hoorse program (docs/protocol-validation.md#configuration).
// Plain JavaScript, so Bun, Metro, Vite, tsc and Bun.build all load this same file through the
// `@hoorse/protocol/arktype.config` export. Every module that creates a Type imports it first, and
// every ark.json names it as `precompile.config`, so precompiled and dynamic Types agree.
import { configure } from "arktype/config";

configure({
  // zod's z.object() removed undeclared keys. Wire and storage compatibility depend on it.
  onUndeclaredKey: "delete",
  // zod's .optional() accepted undefined, and its .default() replaced undefined.
  exactOptionalPropertyTypes: false,
});
