import { Plugin } from "@opencode/plugin";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { activeProxyUrl, startProxyLifecycle } from "../../lifecycle";
import { startApp } from "cc-proxy";
import { recentProblems } from "../../../../runtime/problems";

const overridePresentAtImport = process.env.OPENCODE_IMPROVED_CC_PROXY_OWNER !== undefined;

export default Plugin.define({
  id: "oneshot-proxy",
  async setup(ctx) {
    const home = process.env.OPENCODE_TEST_HOME!;
    const root = join(home, "pool");
    mkdirSync(root, { recursive: true });
    writeFileSync(
      join(root, "config.json"),
      JSON.stringify({
        port: 0,
        upstream: "http://127.0.0.1:12345",
      }),
    );
    let starts = 0;
    let activationWarnings = 0;
    const status = await startProxyLifecycle(
      { ccProxyRoot: root },
      {
        context: ctx,
        warn() {
          activationWarnings++;
        },
        async start(options) {
          starts++;
          return startApp(options);
        },
      },
    );
    writeFileSync(
      join(home, "plugin-loaded.json"),
      JSON.stringify({
        status,
        starts,
        url: await activeProxyUrl(),
        activationWarnings,
        pid: process.pid,
        argv: process.argv,
        bunArgv: Bun.argv,
        execArgv: process.execArgv,
        overridePresentAfter: process.env.OPENCODE_IMPROVED_CC_PROXY_OWNER !== undefined,
        overridePresentAtImport,
        problems: recentProblems(),
      }),
    );
  },
});
