import { expect, test } from "bun:test";
import { improvedPlugin, requests } from "../../test-utils/fixtures";
import { startOpenCode } from "../../test-utils/opencode";

/** A server that answers any request and counts them: nothing may call it. */
function startListener() {
  const paths: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      paths.push(new URL(request.url).pathname);
      return new Response("not found", { status: 404 });
    },
  });
  return { origin: `http://127.0.0.1:${server.port}`, paths, stop: () => server.stop(true) };
}

const provider = (baseURL: string) => ({
  package: "@opencode/ai/providers/openai-compatible",
  settings: { baseURL, apiKey: "usage-sidebar-no-credential" },
  models: { model: {} },
});

test("usage.sidebar.get leaves out the sources this host lacks and reads no usage proxy behind a provider's base URL", async () => {
  const listener = startListener();
  // Providers named azure and azure-mai on a local listener: the plugin no longer reads a proxy there.
  const service = await startOpenCode({
    plugins: [improvedPlugin],
    config: {
      providers: {
        azure: provider(`${listener.origin}/example-eastus`),
        "azure-mai": provider(`${listener.origin}/mai/example-eastus`),
      },
    },
  });
  try {
    const api = requests(service);
    // No cc-proxy and no OpenDesign config in the test home: no source at all.
    expect(await api.rpc(service.directory, "usage.sidebar.get", {})).toEqual({ sources: [] });
    expect(listener.paths).not.toContain("/stats.json");
  } finally {
    await service.stop();
    await listener.stop();
  }
}, 60_000);
