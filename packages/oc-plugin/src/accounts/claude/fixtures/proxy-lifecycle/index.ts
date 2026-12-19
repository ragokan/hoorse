import { Plugin } from "@opencode/plugin";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startApp } from "cc-proxy";
import { setup } from "../../../../index";
import { activeProxyPool, startProxyLifecycle } from "../../lifecycle";
import { shutdownPluginService } from "../../../../runtime/service";
import { isRecord } from "../../../../shared/record";

const key = Symbol.for("opencode-improved.test.proxy-lifecycle");
const globals = globalThis as typeof globalThis & {
  [key]?: {
    starts: number;
    locations: number;
    overridePresentAtImport: boolean;
    port?: number;
  };
};
const state = (globals[key] ??= {
  starts: 0,
  locations: 0,
  overridePresentAtImport: process.env.OPENCODE_IMPROVED_CC_PROXY_OWNER !== undefined,
});

export default Plugin.define({
  id: "opencode-improved",
  async setup(ctx) {
    const root = join(process.env.OPENCODE_TEST_HOME!, ".cc-proxy");
    mkdirSync(root, { recursive: true });
    const file = join(root, "config.json");
    if (!existsSync(file))
      writeFileSync(
        file,
        JSON.stringify({
          port: 0,
          upstream: "http://127.0.0.1:12345",
        }),
      );
    const options = { ...ctx.options, ccProxyRoot: root };
    await startProxyLifecycle(options, {
      async start(input) {
        const app = await startApp(input);
        state.starts++;
        state.port = app.port;
        return app;
      },
    });
    const cleanup = await setup(
      {
        ...ctx,
        options,
      },
      {
        delegation: { tools: [], wrap: (tool) => tool },
        rpc: [
          {
            methods: {
              "fixture.proxy.state": { input: {}, output: {} },
              "fixture.proxy.shutdown": { input: {}, output: {} },
              "fixture.proxy.emit": { input: {}, output: {} },
            },
            handlers: {
              "fixture.proxy.state": async () => ({ ...state, pid: process.pid }),
              // The pool's own bus, as a real quota or account change would use it.
              async "fixture.proxy.emit"(input) {
                const pool = activeProxyPool();
                const events = pool && "d" in pool && isRecord(pool.d) ? pool.d.events : undefined;
                if (!isRecord(events) || typeof events.emit !== "function")
                  throw new Error("Expected an active pool event bus");
                events.emit(input);
                return {};
              },
              async "fixture.proxy.shutdown"() {
                await shutdownPluginService();
                return { ...state, late: await startProxyLifecycle(options) };
              },
            },
          },
        ],
      },
    );
    return async () => {
      state.locations++;
      await cleanup();
    };
  },
});
