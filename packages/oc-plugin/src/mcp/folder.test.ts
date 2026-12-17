import { expect, test } from "bun:test";
import { mkdir, readdir } from "node:fs/promises";
import path from "node:path";
import { startOpenCode } from "../delegation-catalog/test-server";

async function waitForUnloads(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader();
  const unloaded = new Set<string>();
  try {
    const decoder = new TextDecoder();
    let pending = "";
    while (unloaded.size < 2) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error("OpenCode event stream ended before both folders unloaded");
      pending += decoder.decode(chunk.value, { stream: true });
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const event = JSON.parse(line.slice(5));
        if (event.type === "location.shutdown") unloaded.add(event.location.directory);
      }
    }
  } catch (error) {
    throw new Error(`Observed unloads: ${JSON.stringify([...unloaded])}`, { cause: error });
  } finally {
    await reader.cancel();
  }
}

test("MCP folder toggles persist through reload without repo writes or leaks", async () => {
  const fixture = path.resolve(import.meta.dir, "fixtures/stdio.ts");
  const server = await startOpenCode({
    config: (root) => ({
      mcp: {
        servers: {
          fixture: {
            type: "local",
            command: [process.execPath, fixture],
            codemode: false,
            environment: { MCP_FIXTURE_LOG: path.join(root, "mcp-starts.jsonl") },
          },
        },
      },
      experimental: { location_idle_timeout: "100 millis" },
    }),
  });
  const other = path.join(server.root, "folder-b");
  await mkdir(other);
  async function status(folder: string) {
    const deadline = Date.now() + 10_000;
    while (true) {
      const catalog = await server.request("/api/mcp", {}, folder);
      const entry = catalog.data.find((item: { name: string }) => item.name === "fixture");
      if (entry && entry.status.status !== "pending") return entry.status.status;
      if (Date.now() > deadline) throw new Error(`MCP readiness: ${JSON.stringify(catalog)}`);
      await Bun.sleep(50);
    }
  }
  async function set(folder: string, enabled: boolean) {
    const policy = await server.request(
      "/api/rpc/opencode-improved/mcp.folder.get",
      { method: "POST", body: '{"input":null}' },
      folder,
    );
    return server.request(
      "/api/rpc/opencode-improved/mcp.folder.set",
      {
        method: "POST",
        body: JSON.stringify({
          input: { server: "fixture", enabled, expectedRevision: policy.output.revision },
        }),
      },
      folder,
    );
  }
  try {
    expect(JSON.stringify(await server.request("/api/config"))).toContain(
      '"location_idle_timeout":"100 millis"',
    );
    expect(await status(server.directory)).toBe("connected");
    expect(await status(other)).toBe("connected");
    const before = await Bun.file(path.join(server.root, "config/opencode/opencode.json")).text();
    await set(server.directory, false);
    expect(await status(server.directory)).toBe("disabled");
    expect(await status(other)).toBe("connected");
    await server.request("/api/location/reload", { method: "POST" });
    expect(await status(server.directory)).toBe("disabled");
    expect(await status(other)).toBe("connected");
    await set(other, false);
    await set(server.directory, true);
    expect(await status(server.directory)).toBe("connected");
    expect(await status(other)).toBe("disabled");
    const starts = await Bun.file(path.join(server.root, "mcp-starts.jsonl")).text();
    await set(server.directory, true);
    await set(server.directory, true);
    expect(await status(server.directory)).toBe("connected");
    expect(await Bun.file(path.join(server.root, "mcp-starts.jsonl")).text()).toBe(starts);
    // OpenCode's idle sweep runs once a minute and takes no setting (location_idle_timeout only says
    // how long a Location may sit idle), so the case unloads both folders itself: evict runs the
    // Location shutdown the sweep would, and the folders load again on their next request.
    const controller = new AbortController();
    const stream = await server.events(controller.signal);
    const timeout = setTimeout(() => controller.abort(), 30_000);
    try {
      const unloads = waitForUnloads(stream);
      for (const folder of [server.directory, other])
        await server.client.debug.location.evict({ location: { directory: folder } });
      await unloads;
    } finally {
      clearTimeout(timeout);
      controller.abort();
    }
    expect(await status(server.directory)).toBe("connected");
    expect(await status(other)).toBe("disabled");
    expect(await readdir(server.directory)).toEqual([]);
    expect(await readdir(other)).toEqual([]);
    expect(await Bun.file(path.join(server.root, "config/opencode/opencode.json")).text()).toBe(
      before,
    );
  } catch (error) {
    throw new Error(await server.diagnostics(), { cause: error });
  } finally {
    await server.stop();
  }
}, 60_000);
