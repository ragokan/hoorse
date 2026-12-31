import { mkdtemp, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createLogger, type Logger } from "../logger.js";
import { parseListenString } from "@hoorse/protocol/listen-address";
import { assertSafeDaemonPort } from "../../../../../test-utils/ports";
import {
  createHoorseDaemon,
  type HoorseDaemon,
  type HoorseDaemonConfig,
  type HoorseDaemonDependencies,
} from "../bootstrap.js";

type TestHoorseDaemonOptions = Partial<Omit<HoorseDaemonConfig, "hoorseHome">> &
  HoorseDaemonDependencies & {
    logger?: Logger;
    listenPort?: number;
    hoorseHomeRoot?: string;
    staticDir?: string;
    cleanup?: boolean;
  };
export interface TestHoorseDaemon extends AsyncDisposable {
  config: HoorseDaemonConfig;
  daemon: HoorseDaemon;
  port: number;
  hoorseHome: string;
  staticDir: string;
  close(): Promise<void>;
}
export async function createTestHoorseDaemon(
  options: TestHoorseDaemonOptions = {},
): Promise<TestHoorseDaemon> {
  const root =
    options.hoorseHomeRoot ?? (await mkdtemp(path.join(tmpdir(), "hoorse-daemon-test-")));
  const hoorseHome = path.join(root, ".hoorse");
  const staticDir = options.staticDir ?? path.join(root, "files");
  await mkdir(hoorseHome, { recursive: true });
  await mkdir(staticDir, { recursive: true });
  const {
    logger,
    listenPort,
    autoListen,
    httpIdleTimeoutSeconds,
    problemLog,
    extension,
    opencodeBridge,
    opencodeDiscovery,
    hoorseHomeRoot: _root,
    staticDir: _static,
    cleanup: removeHome,
    fileDelete,
    ...settings
  } = options;
  // No password and no opt-in, as a daemon starts by default: a test that needs another Host or a
  // network listen sets a password or the opt-in itself, so the daemon's refusals stay on here.
  const config: HoorseDaemonConfig = {
    corsAllowedOrigins: [],
    ...settings,
    hoorseHome,
    listen:
      options.listen && (options.listen.includes(":") || options.listen.startsWith("/"))
        ? options.listen
        : `${options.listen ?? "127.0.0.1"}:${listenPort ?? 0}`,
  };
  let daemon: HoorseDaemon | undefined;
  try {
    const target = parseListenString(config.listen);
    if (target.type !== "socket") assertSafeDaemonPort(target.port);
    daemon = await createHoorseDaemon(config, logger ?? createLogger({ level: "silent" }), {
      autoListen,
      httpIdleTimeoutSeconds,
      problemLog,
      extension,
      opencodeBridge,
      fileDelete,
      opencodeDiscovery: opencodeDiscovery ?? {
        environment: {
          NODE_ENV: "test",
          HOME: root,
          PATH: process.env.PATH,
          XDG_CONFIG_HOME: path.join(root, "config"),
          XDG_STATE_HOME: path.join(root, "state"),
          XDG_DATA_HOME: path.join(root, "data"),
          XDG_CACHE_HOME: path.join(root, "cache"),
          OPENCODE_DB: path.join(root, "opencode.db"),
        },
      },
    });
    await daemon.start();
    const bound = daemon.getListenTarget();
    if (bound?.type !== "tcp") throw new Error("Expected an isolated TCP listener");
    const started = daemon;
    const close = async () => {
      try {
        await started.stop();
      } finally {
        if (removeHome ?? true) await rm(root, { recursive: true, force: true });
      }
    };
    return {
      config,
      daemon,
      port: bound.port,
      hoorseHome,
      staticDir,
      close,
      [Symbol.asyncDispose]: close,
    };
  } catch (error) {
    try {
      await daemon?.stop();
    } finally {
      // A root this call made goes with it; a root the caller named keeps its other files.
      await rm(options.hoorseHomeRoot ? hoorseHome : root, { recursive: true, force: true });
    }
    throw error;
  }
}
