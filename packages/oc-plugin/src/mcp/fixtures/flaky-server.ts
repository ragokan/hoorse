// A stdio MCP server whose `crash` tool exits the way `cua-driver mcp` does when its daemon goes away.
import { createInterface } from "node:readline";

function send(message: unknown) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}
createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  const reply = (result: unknown) => send({ jsonrpc: "2.0", id: message.id, result });
  if (message.method === "initialize")
    reply({
      protocolVersion: message.params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: "flaky-fixture", version: "1" },
    });
  if (message.method === "tools/list")
    reply({
      tools: ["echo", "crash"].map((name) => ({
        name,
        description: name,
        inputSchema: { type: "object", properties: {} },
      })),
    });
  if (message.method !== "tools/call") return;
  if (message.params.name === "echo")
    reply({ content: [{ type: "text", text: String(process.pid) }] });
  if (message.params.name === "crash") {
    process.stderr.write(
      "cua-driver-rs: daemon control session closed; reconnect the MCP client\n",
    );
    process.exit(1);
  }
});
