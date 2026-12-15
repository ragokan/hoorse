import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const log = process.env.MCP_FIXTURE_LOG;
if (log) appendFileSync(log, `${JSON.stringify({ pid: process.pid, directory: process.cwd() })}\n`);
const lines = createInterface({ input: process.stdin });
const events = process.env.MCP_FIXTURE_EVENTS === "1";
function send(message: unknown) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}
lines.on("line", (line) => {
  const request = JSON.parse(line);
  if (request.id === undefined) return;
  let result: unknown = {};
  const modern = process.env.MCP_FIXTURE_PROTOCOL === "2026-07-28";
  if (request.method === "server/discover" && modern)
    result = {
      supportedVersions: ["2026-07-28"],
      capabilities: {
        tools: {},
        ...(events ? { extensions: { "io.modelcontextprotocol/events": {} } } : {}),
      },
      ttlMs: 0,
      cacheScope: "private",
    };
  if (request.method === "initialize")
    result = {
      protocolVersion: process.env.MCP_FIXTURE_PROTOCOL ?? "2024-11-05",
      capabilities: {
        tools: {},
        ...(events ? { extensions: { "io.modelcontextprotocol/events": {} } } : {}),
      },
      serverInfo: { name: "catalog-fixture", version: "1" },
    };
  if (request.method === "tools/list")
    result = {
      ...(modern ? { resultType: "complete", ttlMs: 0, cacheScope: "private" } : {}),
      tools: [
        {
          name: "echo",
          description: "Echo fixture input",
          inputSchema: {
            type: "object",
            properties: { text: { type: "string" } },
            required: ["text"],
          },
        },
      ],
    };
  if (request.method === "tools/call")
    result = {
      ...(modern ? { resultType: "complete" } : {}),
      content: [{ type: "text", text: request.params.arguments.text }],
    };
  if (events && request.method === "events/list")
    result = {
      ...(modern ? { resultType: "complete", ttlMs: 0, cacheScope: "private" } : {}),
      events: [
        {
          name: "job.finished",
          description: "Fixture finished",
          delivery: ["push"],
          inputSchema: { type: "object" },
          payloadSchema: { type: "object", properties: { finished: { type: "boolean" } } },
        },
      ],
    };
  if (events && request.method === "events/stream") {
    const meta = { "io.modelcontextprotocol/subscriptionId": request.id };
    send({
      jsonrpc: "2.0",
      method: "notifications/events/active",
      params: { cursor: null, heartbeatMs: 30_000, _meta: meta },
    });
    send({
      jsonrpc: "2.0",
      method: "notifications/events/event",
      params: {
        eventId: "fixture-event",
        name: "job.finished",
        timestamp: "2026-11-14T00:00:00Z",
        data: { finished: true },
        cursor: "fixture-cursor",
        _meta: meta,
      },
    });
    return;
  }
  send({ jsonrpc: "2.0", id: request.id, result });
});
