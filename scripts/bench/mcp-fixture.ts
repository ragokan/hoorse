// Minimal stdio MCP server for scripts/bench/aot.ts: answers initialize and tools/call echo
// with its pid, so the benchmark can tell a fresh server from a restarted one.
import { createInterface } from "node:readline";

interface FixtureMessage {
  id?: unknown;
  method?: unknown;
  params?: { protocolVersion?: unknown; name?: unknown };
}

function send(message: unknown) {
  process.stdout.write(JSON.stringify(message) + "\n");
}

createInterface({ input: process.stdin }).on("line", (line) => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return;
  }
  if (typeof parsed !== "object" || parsed === null) return;
  const message = parsed as FixtureMessage;
  if (message.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        protocolVersion: message.params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: "bench-fixture", version: "1" },
      },
    });
  } else if (message.method === "tools/call") {
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: { content: [{ type: "text", text: String(process.pid) }] },
    });
  }
});
