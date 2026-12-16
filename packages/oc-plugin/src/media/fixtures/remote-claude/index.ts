import { Plugin } from "@opencode/plugin";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setup } from "../../../index";
import { stopRelay } from "../../../accounts/claude/relay";

/**
 * opencode-improved on a remote pool client: its cc-proxy root, inside the test home, names the
 * test's pool host (`poolUrl`) and the Claude binary to run (`claudePath`).
 */
export default Plugin.define({
  id: "opencode-improved",
  async setup(ctx) {
    const root = join(process.env.OPENCODE_TEST_HOME!, ".cc-proxy");
    mkdirSync(join(root, "secrets"), { recursive: true, mode: 0o700 });
    writeFileSync(
      join(root, "config.json"),
      JSON.stringify({
        // cc-proxy refuses the default port and Anthropic upstream under an isolated test home.
        port: 0,
        upstream: ctx.options.poolUrl,
        remotePool: { url: ctx.options.poolUrl },
        claudePath: ctx.options.claudePath,
      }),
    );
    writeFileSync(join(root, "secrets/pool-key"), "fixture-pool-key", { mode: 0o600 });
    return setup(
      { ...ctx, options: { ...ctx.options, ccProxyRoot: root } },
      {
        rpc: [
          {
            methods: { "fixture.relay.stop": { input: {}, output: {} } },
            handlers: {
              async "fixture.relay.stop"() {
                await stopRelay();
                return {};
              },
            },
          },
        ],
      },
    );
  },
});
