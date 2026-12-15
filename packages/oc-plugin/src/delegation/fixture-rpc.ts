import { json, object } from "./values.js";
import type { Fixture } from "./fixture-service.js";
import type { callTool } from "./fixture-tools.js";

export async function callRPC(service: Fixture, method: string, input: unknown) {
  return (
    await service.client.rpc.call({
      rpcID: "opencode-improved",
      method,
      input: json(input),
      location: { directory: service.directory },
    })
  ).output;
}

export { object as record };

export function toolValue(state: Awaited<ReturnType<typeof callTool>>) {
  if (state.status !== "completed" || state.content[0]?.type !== "text")
    throw new Error("Tool did not return a completed JSON result");
  return object(JSON.parse(state.content[0].text));
}
