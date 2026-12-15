import { homedir } from "node:os";
import path from "node:path";
import { isEnoent } from "cc-proxy/control";
import type { ParseError } from "jsonc-parser";
import { parse } from "./jsonc";
import { ConfigDocument } from "#aot/src/config/config.schema.js";
import { ConfigError } from "./values";

export function globalConfigPath() {
  return path.join(
    process.env.XDG_CONFIG_HOME ?? path.join(homedir(), ".config"),
    "opencode/opencode.jsonc",
  );
}
export function parseConfig(text: string): Record<string, unknown> {
  if (!text.trim()) return {};
  const errors: ParseError[] = [];
  const value: unknown = parse(text, errors, { allowTrailingComma: true });
  if (errors.length || !ConfigDocument.allows(value)) throw new ConfigError("parse_error");
  return value as Record<string, unknown>;
}
export async function readGlobal() {
  const file = globalConfigPath();
  try {
    const bytes = await Bun.file(file).bytes();
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    return {
      path: file,
      text,
      revision: new Bun.CryptoHasher("sha256").update(bytes).digest("hex"),
      value: parseConfig(text),
    };
  } catch (error) {
    if (isEnoent(error)) return { path: file, text: "", revision: "", value: {} };
    if (error instanceof TypeError) throw new ConfigError("parse_error");
    throw error;
  }
}
