import type { Plugin } from "@opencode/plugin";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createCleanup } from "../../runtime/cleanup";
import { scopedPromise } from "../../runtime/promise";
import { reportProblem } from "../../runtime/problems";
import { marker } from "./marker";
import { eventsGraceMs, sessionGenerations, subscribeSwitches, userTurn } from "./events";
import { publishProxyPath } from "./wrapper";
import { connectClaudeWhenReady, verifyClaudeCatalog } from "./catalog";
import { registerClaudeAutoResume } from "./auto-resume";
import { registerClaudeAuthFeedback } from "./auth-feedback";
import { activeProxyRoot, activeProxyUrl } from "./lifecycle";
import { followRemotePlacement, remotePoolOf } from "./remote";
import { ensureRelay } from "./relay";
import { assertIsolatedRoot } from "cc-proxy/control";
import { DEFAULT_PORT, readConfigFile } from "cc-proxy/control";

function launcherEnvironment(path: string, helper: string, root?: string) {
  return {
    OPENCODE_IMPROVED_CC_PROXY_PATH: path,
    ...(root === undefined ? {} : { OPENCODE_IMPROVED_CC_PROXY_ROOT: root }),
    CLAUDE_CONFIG_DIR: helper,
    CLAUDE_SECURESTORAGE_CONFIG_DIR: helper,
  };
}

interface Launcher {
  env: ReturnType<typeof launcherEnvironment>;
  generations: ReturnType<typeof sessionGenerations>;
  subscribers: number;
  contexts: Map<symbol, Plugin.Context>;
  events?: ReturnType<typeof subscribeSwitches>;
  /** Stops following a remote pool host's placement; set only while a remote client is loaded. */
  remoteFollow?: () => void;
}
const key = Symbol.for("opencode-improved.cc-proxy.v2");
const globals = globalThis as typeof globalThis & { [key]?: Map<string, Launcher> };
const launchers = (globals[key] ??= new Map());

export async function setupClaude(ctx: Plugin.Context) {
  const path = typeof ctx.options.ccProxyPath === "string" ? ctx.options.ccProxyPath : "cc-proxy";
  const activated = ctx.options.ccProxyRoot !== undefined || activeProxyRoot() !== undefined;
  const root =
    activeProxyRoot() ??
    resolve(
      typeof ctx.options.ccProxyRoot === "string"
        ? ctx.options.ccProxyRoot
        : join(homedir(), ".cc-proxy"),
    );
  assertIsolatedRoot(root);
  const helper = resolve(
    typeof ctx.options.ccProxyHelperHome === "string"
      ? ctx.options.ccProxyHelperHome
      : join(root, "helper"),
  );
  let url =
    typeof ctx.options.ccProxyUrl === "string" ? ctx.options.ccProxyUrl : await activeProxyUrl();
  if (!url) {
    let port = DEFAULT_PORT;
    try {
      port = readConfigFile(join(root, "config.json")).port;
    } catch {
      reportProblem({
        code: "cc-proxy.events_config",
        message: "cc-proxy event stream config could not be read; set ccProxyUrl explicitly",
      });
    }
    url = `http://127.0.0.1:${port}`;
  }
  const id = JSON.stringify(activated ? [path, helper, url, root] : [path, helper, url]);
  const launcher = launchers.get(id) ?? {
    env: launcherEnvironment(path, helper, activated ? root : undefined),
    generations: sessionGenerations(),
    subscribers: 0,
    contexts: new Map<symbol, Plugin.Context>(),
  };
  launcher.env = launcherEnvironment(path, helper, activated ? root : undefined);
  const lease = Symbol();
  launcher.contexts.set(lease, ctx);
  launchers.set(id, launcher);
  // A remote pool host gets Claude's requests through this process's relay, which keeps the
  // images each one uploads within the budget.
  const remote = remotePoolOf(root);
  const relay = remote && ensureRelay(remote.url);
  Object.assign(process.env, launcher.env, {
    OPENCODE_CLAUDE_PATH: publishProxyPath(path, activated ? root : undefined, relay),
  });
  // A remote pool host has no owner, so there is no event stream to follow. Its generations are
  // marked connected anyway: with no stream by design, "disconnected" would bump the routing
  // marker on every user turn and respawn Claude each time. The pool host's placement poll stands
  // in for the stream — a placement change queues one handoff at the next user turn, exactly like
  // a reconnect, without disturbing a turn already running.
  if (launcher.subscribers++ === 0) {
    if (remote) {
      launcher.generations.invalidate(true);
      launcher.remoteFollow = followRemotePlacement(root, remote, () =>
        launcher.generations.invalidate(true),
      );
    } else
      launcher.events = subscribeSwitches({
        url,
        tokenPath: join(root, "secrets/api-token"),
        event: launcher.generations.event,
        changed: launcher.generations.invalidate,
        context: () => [...launcher.contexts.values()].at(-1),
        graceMs: eventsGraceMs(ctx.options),
      });
  }
  let released = false;
  // Owns the catalog check: closing aborts its signal and joins it before the lease is released.
  const owner = createCleanup();
  async function close() {
    if (released) return;
    released = true;
    try {
      await owner.close();
    } finally {
      launcher.contexts.delete(lease);
      if (--launcher.subscribers === 0) {
        const events = launcher.events;
        launcher.events = undefined;
        const remoteFollow = launcher.remoteFollow;
        launcher.remoteFollow = undefined;
        remoteFollow?.();
        await events?.close();
      }
    }
    // Keep the wrapper for native probes between folder activations, as OpenCode retains its env.
  }
  try {
    await registerClaudeAutoResume(ctx);
    await registerClaudeAuthFeedback(ctx);
    for (const kind of ["context", "compaction", "generate", "title"] as const) {
      await ctx.session.hook(
        kind,
        async (event) => {
          const session = await ctx.session.get({ sessionID: event.sessionID });
          // Context also runs between tool steps. Prompt admission alone includes mid-loop steering.
          const turn =
            kind === "context"
              ? userTurn(await ctx.session.context({ sessionID: event.sessionID }))
              : undefined;
          const routing = marker({
            sessionID: event.sessionID,
            parentID: session.parentID,
            forkOf: session.fork?.sessionID,
            utility: kind === "title",
            generation: launcher.generations.get(event.sessionID, turn),
          });
          if (kind === "title")
            event.system = event.system.length
              ? event.system.map((part) => ({ ...part, text: part.text + routing }))
              : [{ type: "text", text: routing }];
          else {
            const instructions = event.options.claudeCodeInstructions;
            event.options.claudeCodeInstructions =
              (typeof instructions === "string" ? instructions : "") + routing;
          }
        },
        { providerID: "claude-agent" },
      );
    }
    owner.fork(
      scopedPromise(async (signal) => {
        try {
          await connectClaudeWhenReady(ctx, signal);
        } catch {
          if (!signal.aborted)
            reportProblem({
              code: "cc-proxy.connection",
              message: "Claude connection could not be initialized through cc-proxy",
            });
          return;
        }
        if (!signal.aborted) await verifyClaudeCatalog(ctx, signal);
      }),
    );
    return close;
  } catch (error) {
    await close();
    throw error;
  }
}
