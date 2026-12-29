import { createRequire } from "node:module";

function isFfi(value: unknown): value is Pick<typeof import("bun:ffi"), "dlopen" | "ptr"> {
  return (
    typeof value === "object" &&
    value !== null &&
    "dlopen" in value &&
    typeof value.dlopen === "function" &&
    "ptr" in value &&
    typeof value.ptr === "function"
  );
}

/** Bun's JS environment and native PTY environment are separate inheritance surfaces. */
export function unsetEnvironment(names: readonly string[]): void {
  for (const name of names) delete process.env[name];
  if (process.versions.bun === undefined) return;
  try {
    const ffi: unknown = createRequire(import.meta.url)("bun:ffi");
    if (!isFfi(ffi)) return;
    const { dlopen, ptr } = ffi;
    const { symbols } = dlopen(process.platform === "darwin" ? "libSystem.B.dylib" : "libc.so.6", {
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
