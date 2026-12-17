import { expect } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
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
export function json<T>(response: Awaited<ReturnType<OpenCodeBridge["call"]>>): T {
  expect(response.payload.error).toBeNull();
  if (response.payload.body.encoding !== "json") throw new Error("Expected a JSON body");
  return response.payload.body.data as T;
}

// Cold native routes can answer before local plugin setup; the bridge must wait first.
export async function slowActivation(setup: string) {
  const plugin = await mkdtemp(join(tmpdir(), "hoorse-slow-plugin-"));
  await writeFile(join(plugin, "server.mjs"), `export default { id: "slow", setup: ${setup} };\n`);
  return { href: pathToFileURL(plugin).href, remove: () => rm(plugin, { recursive: true }) };
}

/** The native events among a subscription's messages. */
export function eventsOf(messages: OpenCodeOutbound[]): OpenCodeNativeEvent[] {
  return messages.flatMap((message) =>
    message.type === "opencode.event" ? message.payload.events : [],
  );
}
