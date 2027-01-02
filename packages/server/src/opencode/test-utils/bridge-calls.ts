import { expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OpenCodeNativeEvent, OpenCodeOutbound } from "@hoorse/protocol/opencode";
import type { OpenCodeBridge, OpenCodePermission } from "../index.js";

/** The permissions of a daemon's owner: every bridge e2e call but the permission checks uses them. */
export const OWNER: readonly OpenCodePermission[] = [
  "daemon.read",
  "daemon.manage",
  "session.read",
  "session.write",
  "session.manage",
  "files.read",
  "files.write",
  "automation.manage",
];

/** The JSON body of a bridge call that succeeded. */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- each call site names the wire shape its route answers with; T is that declaration, not an inference
export function json<T>(response: Awaited<ReturnType<OpenCodeBridge["call"]>>): T {
  expect(response.payload.error).toBeNull();
  if (response.payload.body.encoding !== "json") throw new Error("Expected a JSON body");
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the body is the JSON this test's own daemon just sent; the caller's declared shape is what the test asserts
  return response.payload.body.data as T;
}

// Cold native routes can answer before local plugin setup; the bridge must wait first.
export async function slowActivation(setup: string) {
  const plugin = await mkdtemp(join(tmpdir(), "hoorse-slow-plugin-"));
  await Bun.write(join(plugin, "server.mjs"), `export default { id: "slow", setup: ${setup} };\n`);
  return {
    href: Bun.pathToFileURL(plugin).href,
    [Symbol.asyncDispose]: () => rm(plugin, { recursive: true }),
  };
}

/** The native events among a subscription's messages. */
export function eventsOf(messages: OpenCodeOutbound[]): OpenCodeNativeEvent[] {
  return messages.flatMap((message) =>
    message.type === "opencode.event" ? message.payload.events : [],
  );
}
