// What the instance's installed files say, for bootstrap.ts: what a run keeps when it isn't told otherwise, and what it is
// about to change in them, without secrets.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  meetsMinimum,
  parseOpenCodeVersion,
  TESTED_OPENCODE_VERSION,
} from "../../packages/oc-plugin/src/opencode-version";
import { errorMessage, isRecord, readJsonFile } from "./lib";

const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);

/** A launchd plist's values. It reads the XML form only. */
export function parsePlist(source: string): unknown {
  const tokens = [
    ...source
      .replace(/<!--[^]*?-->/g, "")
      .matchAll(
        /<(key|string|integer|real|date|data)>([^<]*)<\/\1>|<(dict|array|string|data|true|false)\s*\/>|<(\/?)(dict|array)>/g,
      ),
  ];
  const plain = (value: string) =>
    value
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&amp;/g, "&");
  const empty: Record<string, unknown> = { dict: {}, array: [], true: true, false: false };
  let at = 0;
  const value = (): unknown => {
    const [, tag, content = "", single, closing, open] = tokens[at++] ?? [];
    if (tag && tag !== "key") return tag === "integer" ? Number(content) : plain(content);
    if (single) return empty[single] ?? "";
    if (closing || !open) throw new Error("not an XML plist");
    const list: unknown[] = [];
    const dict: Record<string, unknown> = {};
    while (tokens[at] && !tokens[at][4])
      if (open === "array") list.push(value());
      else {
        const [, key, name] = tokens[at++];
        if (key !== "key") throw new Error("not an XML plist");
        dict[plain(name)] = value();
      }
    at++;
    return open === "array" ? list : dict;
  };
  return value();
}

export interface Installed {
  opencode?: string;
  claudePath?: string;
  ccProxyPath?: string;
  path?: string;
  poolUrl?: string;
}

/** What a host may have set by hand in the plist that launchd starts and in cc-proxy's config. */
export function readInstalled(plist: string, ccProxyConfig: string): Installed {
  const pool = readJsonFile(ccProxyConfig);
  const poolUrl =
    isRecord(pool) && isRecord(pool.remotePool) ? text(pool.remotePool.url) : undefined;
  const job = existsSync(plist) ? readPlist(plist) : {};
  const command = Array.isArray(job.ProgramArguments) ? job.ProgramArguments : [];
  const env = isRecord(job.EnvironmentVariables) ? job.EnvironmentVariables : {};
  return {
    opencode: text(command[0]),
    claudePath: text(env.OPENCODE_CLAUDE_PATH),
    ccProxyPath: text(env.OPENCODE_IMPROVED_CC_PROXY_PATH),
    path: text(env.PATH),
    poolUrl,
  };
}

function readPlist(file: string): Record<string, unknown> {
  try {
    const parsed = parsePlist(readFileSync(file, "utf8"));
    if (isRecord(parsed)) return parsed;
  } catch {
    // Said below, with the way out.
  }
  throw new Error(
    `can't read ${file}, so what it runs would be lost: plutil -convert xml1 it first`,
  );
}

const SECRET = /pass|secret|token|key|credential|auth/i;

function shown(value: unknown, at: string): string {
  if (value === undefined) return "(not set)";
  if (SECRET.test(at)) return "(not shown)";
  return JSON.stringify(value, (name, inner: unknown) =>
    SECRET.test(name) ? "(not shown)" : inner,
  ).replace(/:\/\/[^/@"\s]*@/g, "://(not shown)@");
}

/** Every value that differs, one line each. */
export function changes(before: unknown, after: unknown, at = ""): string[] {
  if (JSON.stringify(before) === JSON.stringify(after)) return [];
  if (isRecord(before) && isRecord(after))
    return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap((name) =>
      changes(before[name], after[name], at ? `${at}.${name}` : name),
    );
  if (Array.isArray(before) && Array.isArray(after)) {
    if (before.length === after.length)
      return before.flatMap((value, index) => changes(value, after[index], `${at}[${index}]`));
    const without = (list: unknown[], other: unknown[]) => {
      const known = new Set(other.map((value) => JSON.stringify(value)));
      return list.filter((value) => !known.has(JSON.stringify(value)));
    };
    return [
      `${at}: ${before.length} → ${after.length} entries`,
      ...without(before, after).map((value) => `${at}: without ${shown(value, at)}`),
      ...without(after, before).map((value) => `${at}: with ${shown(value, at)}`),
    ];
  }
  // A variable the new plist doesn't have was set by hand: its name can't tell whether it is a secret.
  const byHand = after === undefined && at.startsWith("EnvironmentVariables.");
  return [`${at}: ${byHand ? "(not shown)" : shown(before, at)} → ${shown(after, at)}`];
}

/** What writing `content` over an installed file would change in it. */
export function fileChanges(file: string, content: string): string[] {
  if (!existsSync(file)) return [];
  const plist = file.endsWith(".plist");
  const before = plist ? readPlist(file) : readJsonFile(file);
  if (before === undefined) return [`in ${file}: everything, it isn't JSON this can read`];
  const after: unknown = plist ? parsePlist(content) : JSON.parse(content);
  return changes(before, after).map((line) => `in ${file}: ${line}`);
}

/** The version of an OpenCode that is new enough; an older one, or one that doesn't say, is refused. */
export function acceptedOpenCode(file: string, env: NodeJS.ProcessEnv): string {
  // OpenCode makes its folders in HOME before it answers.
  const home = mkdtempSync(join(tmpdir(), "trustme-opencode-version-"));
  let version: string;
  try {
    const answer = Bun.spawnSync([file, "--version"], {
      env: { PATH: env.PATH ?? "", HOME: home },
      stdout: "pipe",
      stderr: "ignore",
      timeout: 30_000,
    });
    version = parseOpenCodeVersion(answer.stdout.toString());
  } catch (error) {
    throw new Error(`OpenCode ${file} doesn't say its version: ${errorMessage(error)}`, {
      cause: error,
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
  if (!meetsMinimum(version))
    throw new Error(
      `OpenCode ${file} is ${version}, older than ${TESTED_OPENCODE_VERSION}, which Trustme needs: nothing was changed`,
    );
  return version;
}
