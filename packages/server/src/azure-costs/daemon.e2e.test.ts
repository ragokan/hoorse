import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isolatedOpenCode } from "../opencode/test-utils/isolated.js";
import { createTestHoorseDaemon } from "../server/test-utils/hoorse-daemon.js";
import { openSessionSocket } from "../server/test-utils/websocket-client.js";

const stats = {
  host: "buildbox",
  db_path: "/x/usage.db",
  window: "24h",
  totals: {
    key: "total",
    requests: 3,
    errors: 0,
    input_tokens: 10,
    cached_input_tokens: 5,
    output_tokens: 2,
    reasoning_tokens: 1,
    image_input_tokens: 0,
    image_output_tokens: 0,
    total_tokens: 12,
    cost_usd: 20.25,
  },
  by_model: [{ key: "gpt-x", requests: 3, errors: 0, cost_usd: 20.25 }],
};

/** A fake usage proxy that records each read and answers the fixture's stats. */
function fakeProxy() {
  const reads: string[] = [];
  const server = Bun.serve({
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      reads.push(request.method + " " + url.pathname + " " + url.searchParams.get("window"));
      if (request.method !== "GET" || url.pathname !== "/stats.json")
        return new Response("nope", { status: 405 });
      return Response.json({ ...stats, window: url.searchParams.get("window") });
    },
  });
  return { origin: server.url.origin, reads, stop: () => server.stop(true) };
}

function model() {
  return { "gpt-x": { limit: { context: 1000, output: 10 } } };
}

function readAtOf(report: { readAt: number } | null) {
  return report?.readAt ?? 0;
}

async function ask(
  daemon: Awaited<ReturnType<typeof createTestHoorseDaemon>>,
  request: { requestId: string; window: "24h" | "7d" | "30d"; refresh: boolean },
) {
  const socket = await openSessionSocket(daemon.port);
  try {
    socket.send({ type: "azure.costs.get.request", ...request });
    return (await socket.reply("azure.costs.get.response", request.requestId, { timeout: 30_000 }))
      .payload.report;
  } finally {
    socket.close();
  }
}

test("azure.costs.get.request answers from the proxy behind every Azure provider's base URL", async () => {
  const proxy = fakeProxy();
  const service = await isolatedOpenCode({
    providers: {
      azure: { settings: { baseURL: proxy.origin + "/example-eastus" }, models: model() },
      "azure-image": {
        settings: { baseURL: proxy.origin + "/example-eastus2" },
        models: model(),
      },
      "azure-mai": {
        settings: { baseURL: proxy.origin + "/mai/example-eastus" },
        models: model(),
      },
      // Not an Azure-family provider: its URL is never read.
      opendesign: { settings: { baseURL: "https://example.invalid/v1" }, models: model() },
    },
  });
  let daemon: Awaited<ReturnType<typeof createTestHoorseDaemon>> | undefined;
  try {
    daemon = await createTestHoorseDaemon({ opencodeBridge: { serviceFile: service.serviceFile } });
    const report = await ask(daemon, { requestId: "a", window: "24h", refresh: false });
    expect(report).toMatchObject({
      window: "24h",
      totals: { cost_usd: 20.25, requests: 3, errors: 0 },
    });
    expect(readAtOf(report)).toBeGreaterThan(0);
    expect(await ask(daemon, { requestId: "b", window: "7d", refresh: true })).toMatchObject({
      window: "7d",
      totals: { cost_usd: 20.25 },
    });
    // Three providers, one origin: one stats read per window.
    expect(proxy.reads).toEqual(["GET /stats.json 24h", "GET /stats.json 7d"]);
  } finally {
    await daemon?.close();
    await service.close();
    proxy.stop();
  }
}, 60_000);

test("a host without an Azure provider answers null, so the app hides the feature", async () => {
  const service = await isolatedOpenCode();
  let daemon: Awaited<ReturnType<typeof createTestHoorseDaemon>> | undefined;
  try {
    daemon = await createTestHoorseDaemon({ opencodeBridge: { serviceFile: service.serviceFile } });
    expect(await ask(daemon, { requestId: "a", window: "24h", refresh: false })).toBeNull();
  } finally {
    await daemon?.close();
    await service.close();
  }
}, 60_000);

test("a stored report survives a daemon restart, and another daemon home reads the proxy for itself", async () => {
  const proxy = fakeProxy();
  const service = await isolatedOpenCode({
    providers: {
      azure: { settings: { baseURL: proxy.origin + "/example-eastus" }, models: model() },
    },
  });
  // Two homes stand for the stable daemon (~/.hoorse) and the beta's (~/.hoorse-beta).
  const stableRoot = await mkdtemp(join(tmpdir(), "azure-costs-stable-"));
  const betaRoot = await mkdtemp(join(tmpdir(), "azure-costs-beta-"));
  const start = (hoorseHomeRoot: string) =>
    createTestHoorseDaemon({
      opencodeBridge: { serviceFile: service.serviceFile },
      hoorseHomeRoot,
      cleanup: false,
    });
  const read = async (daemon: Awaited<ReturnType<typeof start>>, requestId: string) =>
    ask(daemon, { requestId, window: "24h", refresh: false });
  try {
    let stable = await start(stableRoot);
    const first = await read(stable, "a");
    await stable.close();
    expect(proxy.reads).toEqual(["GET /stats.json 24h"]);
    stable = await start(stableRoot);
    expect(await read(stable, "b")).toEqual(first);
    await stable.close();
    expect(proxy.reads).toHaveLength(1);
    const beta = await start(betaRoot);
    await read(beta, "c");
    await beta.close();
    expect(proxy.reads).toHaveLength(2);
    expect(await Bun.file(join(stableRoot, ".hoorse", "usage-cache.sqlite")).exists()).toBe(true);
    expect(await Bun.file(join(betaRoot, ".hoorse", "usage-cache.sqlite")).exists()).toBe(true);
  } finally {
    await service.close();
    proxy.stop();
    await rm(stableRoot, { recursive: true, force: true });
    await rm(betaRoot, { recursive: true, force: true });
  }
}, 90_000);
