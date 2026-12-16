import { expect, test } from "bun:test";
import { improvedPlugin, requests } from "../../test-utils/fixtures";
import { startOpenCode } from "../../test-utils/opencode";

/** azure-usage-proxy's `/stats.json`, one host and database, with a cost per window. */
function startProxy(costs: Record<string, number>) {
  const windows: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname !== "/stats.json") return new Response("not found", { status: 404 });
      const window = url.searchParams.get("window") ?? "";
      windows.push(window);
      return Response.json({
        host: "devbox",
        db_path: "/data/usage-devbox.db",
        window,
        totals: { requests: 3, errors: 0, cost_usd: costs[window] ?? 0 },
      });
    },
  });
  return { origin: `http://127.0.0.1:${server.port}`, windows, stop: () => server.stop(true) };
}

const provider = (baseURL: string) => ({
  package: "@opencode/ai/providers/openai-compatible",
  settings: { baseURL, apiKey: "usage-sidebar-no-credential" },
  models: { model: {} },
});

test("usage.sidebar.get reads the Azure proxy behind the azure providers and leaves out sources this host lacks", async () => {
  const proxy = startProxy({ "24h": 0.1400975, "7d": 133.803546258 });
  // Two Azure providers on one proxy (its resource paths), and one that is not Azure.
  const service = await startOpenCode({
    plugins: [improvedPlugin],
    config: {
      providers: {
        azure: provider(`${proxy.origin}/example-eastus`),
        "azure-mai": provider(`${proxy.origin}/mai/example-eastus`),
        other: provider("http://127.0.0.1:9/v1"),
      },
    },
  });
  try {
    const api = requests(service);
    const read = () => api.rpc(service.directory, "usage.sidebar.get", {});
    // No cc-proxy and no OpenDesign config in the test home: Azure alone.
    expect(await read()).toEqual({
      sources: [
        {
          id: "azure",
          label: "Azure",
          unit: "usd",
          windows: [
            { label: "1d", value: 0.1400975 },
            { label: "7d", value: 133.803546258 },
          ],
        },
      ],
    });
    // One origin, so one request per window, and the next read is served from the cache.
    expect(proxy.windows.toSorted()).toEqual(["24h", "7d"]);
    await read();
    expect(proxy.windows).toHaveLength(2);
  } finally {
    await service.stop();
    await proxy.stop();
  }
}, 60_000);
