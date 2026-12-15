// A stdio MCP server for the supervisor tests. `crash` exits the way `cua-driver mcp` does when its
// daemon goes away, `hang` never answers, and while MCP_FIXTURE_REFUSE names an existing file the
// server exits as it starts.
import { appendFileSync, existsSync } from "node:fs";
import { createInterface } from "node:readline";

const log = process.env.MCP_FIXTURE_LOG;
function note(event: Record<string, unknown>) {
  if (log) appendFileSync(log, `${JSON.stringify({ pid: process.pid, ...event })}\n`);
}
function gone(): never {
  process.stderr.write("cua-driver-rs: daemon control session closed; reconnect the MCP client\n");
  process.exit(1);
}
const refuse = process.env.MCP_FIXTURE_REFUSE;
if (refuse && existsSync(refuse)) {
  note({ event: "refuse" });
  gone();
}
note({ event: "start" });
function send(message: unknown) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}
createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  note({ event: "receive", method: message.method, id: message.id ?? null });
  if (message.method === "initialize")
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        protocolVersion: message.params.protocolVersion,
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: "flaky-fixture", version: "1" },
      },
    });
  if (message.method !== "tools/call") return;
  const name = message.params.name;
  if (name === "echo")
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: { content: [{ type: "text", text: String(process.pid) }] },
    });
  if (name === "crash") gone();
});
