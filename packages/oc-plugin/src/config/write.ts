import type { Plugin } from "@opencode/plugin";
import { ArkErrors } from "arktype/runtime";
import { WriteRequest } from "#aot/src/config/config.schema.js";
import { realpath, stat } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";
import { locked } from "../runtime/locks";
import { writeFileAtomic } from "cc-proxy/control";
import { isRecord } from "../shared/record";
import { ConfigError, globalConfigPath, readGlobal } from "./file";
import { displayNames, mcpServers } from "./read";
import { applyEdits, modify } from "./jsonc";

/** Writes through a symlinked config, keeping its mode, unless the file changed since the read. */
async function writeGlobalAtomically(
  file: string,
  text: string,
  expectedRevision: string,
  signal?: AbortSignal,
) {
  const target = await realpath(file);
  await writeFileAtomic(target, text, {
    mode: (await stat(target)).mode & 0o7777,
    exactMode: true,
    beforeRename: async () => {
      if ((await readGlobal()).revision !== expectedRevision)
        throw new ConfigError("stale_revision");
      signal?.throwIfAborted();
    },
  });
}

/** Whether the file declares this server itself, as an object. */
function declares(config: Record<string, unknown>, name: string) {
  let value: unknown = config;
  for (const key of ["mcp", "servers", name])
    value = isRecord(value) && Object.hasOwn(value, key) ? value[key] : undefined;
  return isRecord(value);
}

/** Waits for OpenCode to load the edit, so the client's next read shows it. */
async function loaded(
  ctx: Plugin.Context,
  file: string,
  name: string,
  disabled: boolean | undefined,
  signal?: AbortSignal,
) {
  const deadline = Date.now() + 1500;
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    const entry = (await mcpServers(ctx.location.directory, signal)).get(name);
    // A removed server may live on in another document; the global one no longer declares it.
    const current = entry?.source === file ? entry.server.disabled === true : undefined;
    if (current === disabled) return;
    await setTimeout(50, undefined, { signal });
  }
}

export async function writeSettings(
  ctx: Plugin.Context,
  input: unknown,
  changed: () => Promise<void>,
  signal?: AbortSignal,
) {
  const request = WriteRequest(input);
  if (request instanceof ArkErrors) throw new ConfigError("invalid_edit");
  const { edit, expectedRevision } = request;
  const entry = ["mcp", "servers", edit.name];
  return locked(`config/${globalConfigPath()}`, async () => {
    signal?.throwIfAborted();
    const current = await readGlobal();
    if (current.revision !== expectedRevision) throw new ConfigError("stale_revision");
    const names = edit.op === "mcp.remove" ? await displayNames(ctx, current.path) : undefined;
    let text = current.text;
    if (declares(current.value, edit.name))
      text = applyEdits(
        text,
        edit.op === "mcp.set"
          ? modify(text, [...entry, "disabled"], edit.disabled, {})
          : modify(text, entry, undefined, {}),
      );
    else if (edit.op === "mcp.set") throw new ConfigError("invalid_edit");
    let wrote = false;
    try {
      if (text !== current.text) {
        await writeGlobalAtomically(current.path, text, current.revision, signal);
        wrote = true;
      }
      if (names && Object.hasOwn(names.stored.labels, edit.name)) {
        const labels = { ...names.stored.labels };
        delete labels[edit.name];
        await ctx.storage.set(names.key, { ...names.stored, labels });
      }
    } catch (error) {
      if (wrote) throw new ConfigError("config_update_incomplete");
      throw error;
    } finally {
      if (wrote) await changed();
    }
    await loaded(
      ctx,
      current.path,
      edit.name,
      edit.op === "mcp.set" ? edit.disabled : undefined,
      signal,
    );
    return {};
  });
}
