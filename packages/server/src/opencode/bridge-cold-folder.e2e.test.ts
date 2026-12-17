import { OC_PLUGIN_ROOT } from "../../../../test-utils/opencode-plugin";
import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { OpenCodeCallRequest } from "@hoorse/protocol/opencode";
import { OpenCodeBridge } from "./index.js";
import { isolatedOpenCode } from "./test-utils/isolated.js";
import { OWNER, json, slowActivation } from "./test-utils/bridge-calls.js";

// Split from bridge.e2e.test.ts: each case starts its own OpenCode, and this one waits out a 5.5 s
// plugin, so it runs beside the rest of that file instead of after it.
const PLUGIN = OC_PLUGIN_ROOT;

test("plugin calls to a cold folder and the cold control folder wait for their plugins", async () => {
  // Hold the local batch beyond a short call deadline.
  const slow = await slowActivation(`() => new Promise((resolve) => setTimeout(resolve, 5_500))`);
  const cold = await isolatedOpenCode({ plugins: [PLUGIN, slow.href] });
  const control = join(cold.root, "data/opencode-improved/control");
  const listed = join(cold.root, "integrations");
  await mkdir(listed);
  const { openCodeRpcMethods } = await import("@hoorse/protocol/opencode-rpc-methods");
  const coldBridge = new OpenCodeBridge({
    serviceFile: cold.serviceFile,
    controlFolder: control,
    rpcMethods: openCodeRpcMethods,
  });
  const send = (request: Omit<OpenCodeCallRequest, "type" | "requestId">) =>
    coldBridge.call(OWNER, { type: "opencode.call.request", requestId: randomUUID(), ...request });
  try {
    const catalog = await send({
      method: "POST",
      path: "/api/rpc/opencode-improved/catalog.agent.list",
      query: { "location[directory]": cold.directory },
      body: { input: {} },
    });
    expect(catalog.payload).toMatchObject({
      status: 200,
      error: null,
      body: { encoding: "json", data: { output: { location: { directory: cold.directory } } } },
    });
    // Host-wide methods run in the control folder, a Location of its own that nothing has used.
    const hidden = await send({
      method: "POST",
      path: "/api/rpc/opencode-improved/projects.hidden.list",
      body: { input: null },
    });
    expect(hidden.payload).toMatchObject({
      status: 200,
      error: null,
      body: { encoding: "json", data: { output: { projectIDs: [], rev: 0 } } },
    });
    const integrations = await send({
      method: "GET",
      path: "/api/integration",
      query: { "location[directory]": listed },
    });
    expect(json<{ data: unknown[] }>(integrations).data.length).toBeGreaterThan(0);
  } finally {
    await coldBridge.close();
    await cold.close();
    await slow.remove();
  }
}, 90_000);
