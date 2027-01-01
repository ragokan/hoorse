import type { Plugin } from "@opencode/plugin";
import { setTimeout as delay } from "node:timers/promises";
import { locked } from "../../runtime/locks";
import { takeMissedLaunch } from "./wrapper";

const INTEGRATION_MS = 60_000;

function connect(ctx: Plugin.Context) {
  return ctx.integration.connect.external({
    integrationID: "claude-agent",
    methodID: "claude-login",
  });
}

export async function connectClaudeWhenReady(ctx: Plugin.Context, signal: AbortSignal) {
  if (await ctx.integration.connection.active("claude-agent")) return;
  // Plugin setup runs before OpenCode publishes the complete catalog. Wait outside
  // setup and the connection lock so neither can block the catalog's publication.
  const start = Date.now();
  while (!(await ctx.integration.list()).data.some((item) => item.id === "claude-agent")) {
    const waited = Date.now() - start;
    if (waited >= INTEGRATION_MS) throw new Error("Claude Agent integration did not load");
    // It is there within moments or, on a host without Claude, never: each read costs OpenCode about 1 ms.
    await delay(waited < 5_000 ? 250 : 2_000, undefined, { signal, ref: false });
  }
  await locked("claude:connection", async () => {
    signal.throwIfAborted();
    if (await ctx.integration.connection.active("claude-agent")) return;
    signal.throwIfAborted();
    await connect(ctx);
  });
}

/**
 * OpenCode 2.7.0 probes Claude for its model list at every start: it stamps the binary, and the launcher's path is new
 * in each process. A probe that gave up before a slow setup published ccProxyPath leaves an empty list empty, and no
 * chat can fill it, so this connects once more, which probes again. Never while models are listed: OpenCode hides them
 * from a connection switch until its probe ends, and a turn that starts meanwhile fails as "Model unavailable".
 */
export async function probeAfterMissedLaunch(ctx: Plugin.Context, signal: AbortSignal) {
  if (!takeMissedLaunch()) return;
  const { data } = await ctx.model.list();
  if (data.some((model) => model.providerID === "claude-agent")) return;
  signal.throwIfAborted();
  await connect(ctx);
}
