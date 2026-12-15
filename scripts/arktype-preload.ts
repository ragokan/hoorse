// Precompiles ArkType definitions as Bun loads them (docs/protocol-validation.md#precompiling), for
// `bun test`, the dev daemon and the CLI run from source. bunfig.toml files list it, and the
// daemon's source-mode launches pass it as --preload (packages/server/src/server/runtime.ts). Each
// package's ark.json names the shared config module.
import { existsSync } from "node:fs";
import { dirname, join, sep } from "node:path";

// A compiled Bun executable reads the bunfig.toml of the directory it starts in, so OpenCode,
// cc-proxy or Hoorse's own binary started in packages/server or packages/cli loads this file. It
// runs code built ahead of time and can't resolve @ark/aot, so the preload leaves it alone.
const compiled = Bun.main.startsWith("/$bunfs/");

const checkout = join(import.meta.dir, "..");

// A process given it both ways registers the plugin once.
const registered = Symbol.for("hoorse.arktype-precompile");
const state = globalThis as { [registered]?: true };
if (!compiled && !state[registered]) {
  state[registered] = true;
  const { precompile } = await import("@ark/aot/bun");
  Bun.plugin(withinCheckout(precompile({ cwd: settingsDirectory() })));
}

/**
 * Where the plugin reads ark.json: the nearest one from the working directory up to the checkout,
 * or the checkout's own when Bun starts elsewhere, like a test's temporary directory. Without one,
 * @ark/aot refuses the protocol's `configure()` call, which finds no config module.
 */
function settingsDirectory(): string {
  let directory = process.cwd();
  while (directory.startsWith(checkout + sep) && !existsSync(join(directory, "ark.json")))
    directory = dirname(directory);
  return directory === checkout || directory.startsWith(checkout + sep) ? directory : checkout;
}

/**
 * Only this checkout's TypeScript defines Types, and protocol's arktype.config.js is the one
 * JavaScript module that imports ArkType, so the plugin loads nothing else. A Bun runtime plugin
 * can't hand a module back as CommonJS: a CommonJS `.js` or `.cjs` file, like a test's fixture
 * written outside the checkout, would load empty.
 */
function withinCheckout(plugin: Bun.BunPlugin): Bun.BunPlugin {
  const root = checkout.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const scope = `(?=^${root}/(?:.*\\.(?:tsx?|mts)|packages/protocol/arktype\\.config\\.js)$)`;
  return {
    ...plugin,
    setup: (build) =>
      plugin.setup(
        new Proxy(build, {
          get(target, key) {
            if (key === "onLoad") {
              return (options: { filter: RegExp; namespace?: string }, load: Bun.OnLoadCallback) =>
                target.onLoad(
                  { ...options, filter: new RegExp(scope + options.filter.source) },
                  load,
                );
            }
            const value: unknown = Reflect.get(target, key);
            return typeof value === "function" ? value.bind(target) : value;
          },
        }),
      ),
  };
}
