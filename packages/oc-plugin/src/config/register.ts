import type { Plugin, Rpc } from "@opencode/plugin";
import type { RpcHandlers, RpcRegistration } from "@opencode/plugin/promise/rpc";
import { ConfigError } from "./file";
import { readSettings } from "./read";
import { writeSettings } from "./write";

const errors = {
  "config.policy": {
    type: "object",
    additionalProperties: false,
    required: ["code"],
    properties: {
      code: {
        enum: [
          "stale_revision",
          "config_update_incomplete",
          "invalid_edit",
          "parse_error",
          "write_failed",
        ],
      },
    },
  },
} as const;
export function createConfigRpc(ctx: Plugin.Context) {
  let registration: RpcRegistration<Rpc.PortableDefinition>;
  const events = {
    "config.changed": { schema: { type: "object", additionalProperties: false } },
  } as const;
  const methods = {
    "config.write": {
      input: {},
      output: { type: "object", additionalProperties: false },
      errors,
    },
    "config.read": {
      input: {
        type: "object",
        properties: { directory: { type: "string" } },
        additionalProperties: false,
      },
      output: {
        type: "object",
        required: ["revision", "mcp"],
        additionalProperties: false,
        properties: { revision: { type: "string" }, mcp: { type: "object" } },
      },
      errors,
    },
  } as const;
  const handlers: RpcHandlers<{ id: "opencode-improved"; methods: typeof methods; events: {} }> = {
    async "config.write"(input, context) {
      try {
        return await writeSettings(
          ctx,
          input,
          () => registration.events.emit("config.changed", {}),
          context.signal,
        );
      } catch (error) {
        if (error instanceof ConfigError)
          return context.error("config.policy", error.message, { code: error.code });
        if (
          error instanceof Error &&
          "code" in error &&
          typeof error.code === "string" &&
          ["EACCES", "EPERM", "EROFS", "ENOSPC"].includes(error.code)
        )
          return context.error(
            "config.policy",
            "The config file could not be written. Check its permissions and free space.",
            { code: "write_failed" },
          );
        throw error;
      }
    },
    async "config.read"(input, context) {
      try {
        return await readSettings(ctx, input);
      } catch (error) {
        if (error instanceof ConfigError)
          return context.error("config.policy", error.message, { code: error.code });
        throw error;
      }
    },
  };
  return {
    methods,
    handlers,
    events,
    onRegistered(value: RpcRegistration<Rpc.PortableDefinition>) {
      registration = value;
    },
  };
}
