import type { Plugin } from "@opencode/plugin";
import { ArkErrors } from "arktype/runtime";
import { ReadRequest, StoredPresentation } from "#aot/src/config/config.schema.js";
import { ownService } from "../runtime/own-service";
import { ConfigError, readGlobal } from "./file";

/** The MCP servers the folder's config documents declare; a later document replaces an entry. */
export async function mcpServers(directory: string, signal?: AbortSignal) {
  const client = await ownService();
  const entries = await client.config.get({ location: { directory } }, { signal });
  return new Map(
    entries.flatMap((entry) =>
      entry.type === "document"
        ? Object.entries(entry.info.mcp?.servers ?? {}).map(
            ([name, server]) => [name, { server, source: entry.path }] as const,
          )
        : [],
    ),
  );
}

/** The display names saved for one config file's servers, and where they are kept. */
export async function displayNames(ctx: Plugin.Context, file: string) {
  const key = `config.mcp.names/${encodeURIComponent(file)}`;
  const value = await ctx.storage.get(key);
  const stored = StoredPresentation(value ?? { labels: {} });
  if (stored instanceof ArkErrors) throw new Error("Saved MCP display names are invalid.");
  return { key, stored };
}

function safeUrl(value: string) {
  try {
    const url = new URL(value);
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return "";
  }
}

export async function readSettings(ctx: Plugin.Context, input: unknown) {
  const request = ReadRequest(input);
  if (request instanceof ArkErrors) throw new ConfigError("invalid_edit");
  const global = await readGlobal();
  const { labels } = (await displayNames(ctx, global.path)).stored;
  const servers = await mcpServers(request.directory ?? ctx.location.directory);
  const mcp = [...servers].map(([name, { server, source }]) => {
    const editable = source === global.path;
    const disabled = server.disabled === true;
    const value =
      server.type === "remote"
        ? { type: server.type, url: safeUrl(server.url), disabled }
        : { type: server.type, command: server.command, disabled };
    return [
      name,
      {
        editable,
        ...(editable && Object.hasOwn(labels, name) ? { displayName: labels[name] } : {}),
        value,
      },
    ] as const;
  });
  return { revision: global.revision, mcp: Object.fromEntries(mcp) };
}
