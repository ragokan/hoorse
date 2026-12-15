import { createRequire } from "node:module";

/** Bun's JS environment and native PTY environment are separate inheritance surfaces. */
export function unsetEnvironment(names: readonly string[]): void {
  for (const name of names) delete process.env[name];
  if (process.versions.bun === undefined) return;
  try {
    const { dlopen, ptr } = createRequire(import.meta.url)("bun:ffi") as typeof import("bun:ffi");
    const { symbols } = dlopen("libSystem.B.dylib", {
      unsetenv: { args: ["ptr"], returns: "i32" },
    });
    for (const name of names) {
      const key = Buffer.from(`${name}\0`);
      symbols.unsetenv(ptr(key));
      void key.byteLength; // Keep the buffer alive through the native call.
    }
  } catch {
    // Without libc access, JS-side removal still protects tools and MCP children.
  }
}
