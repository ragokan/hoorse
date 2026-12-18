// The Board's settings file: a dotenv file that the plugin options name (`boardEnvFile`), and the keys it
// reads from it (`boardTokenKey`, `boardOwnersKey`). The plugin only knows the file and the key names it is
// given. The user's GitHub token is read here and held in this process's memory only: never in an
// environment, a log line, an error, an answer or storage. The owners are a comma-separated list of GitHub users
// or organizations the Board is limited to. A missing file or key is no setting, not an error.
// The file is read on the first call and again when its modification time or size changes, looked at once a
// minute, so an edit takes effect without a restart.
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { Effect } from "effect";
import { BOARD } from "./shared";

export interface BoardEnvOptions {
  /** Absolute. */
  file: string;
  tokenKey?: string;
  ownersKey?: string;
}
export interface BoardSettings {
  token?: string;
  /** The GitHub owners the Board is limited to: lower-case, de-duplicated, in the order given, at most `BOARD.ownersMax`. */
  owners?: string[];
}

const KEY_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** The file is looked at no more often than this. */
export const ENV_CHECK_MS = 60_000;

/** One line's value: a quoted one without its quotes, else up to a trailing `# comment`. */
function valueOf(rest: string): string {
  const quote = rest[0];
  if (quote === '"' || quote === "'") {
    const end = rest.indexOf(quote, 1);
    if (end > 0) return rest.slice(1, end);
  }
  const comment = rest.search(/\s#/);
  return (comment < 0 ? rest : rest.slice(0, comment)).trim();
}

/**
 * The `wanted` keys of dotenv `text`: `KEY=value` lines with an optional `export `, quotes stripped, `#`
 * comments and blank lines skipped. The first line for a key wins. Any other key is never held, and an
 * empty value is no value.
 */
export function parseDotenv(text: string, wanted: readonly string[]): Record<string, string> {
  const found: Record<string, string> = {};
  const seen = new Set<string>();
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    const name = match?.[1];
    if (!name || !wanted.includes(name) || seen.has(name)) continue;
    seen.add(name);
    const value = valueOf(match[2] ?? "");
    if (value) found[name] = value;
  }
  return found;
}

const LOGIN = /^[a-z0-9](?:[a-z0-9-]{0,38})$/;

/**
 * The owners of a comma-separated list: trimmed, lower-cased and de-duplicated, in the order given. An entry that
 * isn't a GitHub login, or comes after the first `BOARD.ownersMax`, is dropped and counted. Empty entries are not.
 */
export function parseOwners(value: string): { owners: string[]; dropped: number } {
  const owners: string[] = [];
  let dropped = 0;
  for (const entry of value.split(",")) {
    const owner = entry.trim().toLowerCase();
    if (owner === "" || owners.includes(owner)) continue;
    if (LOGIN.test(owner) && owners.length < BOARD.ownersMax) owners.push(owner);
    else dropped++;
  }
  return { owners, dropped };
}

/** The owners' part of a cache key: nothing when unset (v1's key), else the sorted list. */
export function ownersKeyPart(owners: readonly string[] | undefined): string {
  return owners && owners.length > 0 ? ":owners=" + owners.toSorted().join(",") : "";
}

/**
 * The options that name the file and its keys. An option that is present and invalid is named in `invalid`
 * and ignored; with no valid file there is nothing to read.
 */
export function boardEnvOptions(raw: Record<string, unknown> | undefined): {
  options: BoardEnvOptions | undefined;
  invalid: string[];
} {
  const invalid: string[] = [];
  const key = (name: "boardTokenKey" | "boardOwnersKey") => {
    const value = raw?.[name];
    if (value === undefined) return undefined;
    if (typeof value === "string" && KEY_NAME.test(value)) return value;
    invalid.push(name);
    return undefined;
  };
  const given = raw?.boardEnvFile;
  let file: string | undefined;
  if (typeof given === "string" && given.startsWith("~/")) file = join(homedir(), given.slice(2));
  else if (typeof given === "string" && isAbsolute(given)) file = given;
  else if (given !== undefined) invalid.push("boardEnvFile");
  const tokenKey = key("boardTokenKey");
  const ownersKey = key("boardOwnersKey");
  if (file === undefined) return { options: undefined, invalid };
  return {
    options: {
      file,
      ...(tokenKey === undefined ? {} : { tokenKey }),
      ...(ownersKey === undefined ? {} : { ownersKey }),
    },
    invalid,
  };
}

type Level = "info" | "warn";
type Log = (entry: Record<string, unknown>, level: Level) => void;
const defaultLog: Log = (entry, level) =>
  Effect.runSync(level === "warn" ? Effect.logWarning(entry) : Effect.logInfo(entry));

interface Loaded {
  /** The file's modification time and size when it was read; "" when it isn't there. */
  stamp: string;
  token?: string;
  owners?: string[];
  /** GitHub refused `token`: it isn't used until the file changes. */
  refused: boolean;
}
interface State {
  /** The raw options last configured, so every Location registering the area configures once. */
  configured?: string;
  options?: BoardEnvOptions;
  loaded?: Loaded;
  checkedAt?: number;
  pending?: Promise<void>;
  source?: "file" | "gh";
  now: () => number;
  log: Log;
}

// Process-wide, like the service: every Location's module copy shares the one reading of the file.
const stateKey = Symbol.for("opencode-improved.board.env.v1");
const globals = globalThis as typeof globalThis & { [stateKey]?: State };
const current = (): State => (globals[stateKey] ??= { now: Date.now, log: defaultLog });

/** Test hook: forget the options, what was read and what was logged. */
export function resetBoardEnv() {
  delete globals[stateKey];
}

/**
 * Read the plugin options (`boardEnvFile`, `boardTokenKey`, `boardOwnersKey`). The same options again keep
 * what was read. `now` and `log` replace the clock and the log, for tests.
 */
export function configureBoardEnv(
  raw: Record<string, unknown> | undefined,
  hooks: { now?: () => number; log?: (entry: Record<string, unknown>) => void } = {},
) {
  const state = current();
  if (hooks.now) state.now = hooks.now;
  const hook = hooks.log;
  if (hook) state.log = (entry) => hook(entry);
  const configured = JSON.stringify([raw?.boardEnvFile, raw?.boardTokenKey, raw?.boardOwnersKey]);
  if (state.configured === configured) return;
  state.configured = configured;
  const { options, invalid } = boardEnvOptions(raw);
  state.options = options;
  delete state.loaded;
  delete state.checkedAt;
  delete state.pending;
  // The names of the options, never what they held.
  if (invalid.length > 0)
    state.log({ code: "board.env_options_invalid", options: invalid }, "warn");
}

function isMissing(error: unknown): boolean {
  return typeof error === "object" && error !== null && Reflect.get(error, "code") === "ENOENT";
}

async function look(state: State, options: BoardEnvOptions) {
  state.checkedAt = state.now();
  let stamp: string;
  try {
    const info = await Bun.file(options.file).stat();
    stamp = `${info.mtimeMs}:${info.size}`;
  } catch (error) {
    // A file that is gone takes its token with it; one that can't be looked at keeps what was read.
    if (isMissing(error)) state.loaded = { stamp: "", refused: false };
    return;
  }
  if (state.loaded?.stamp === stamp) return;
  let text: string;
  try {
    text = await Bun.file(options.file).text();
  } catch {
    return;
  }
  const keys = [options.tokenKey, options.ownersKey].filter((key) => key !== undefined);
  const found = parseDotenv(text, keys);
  const token = options.tokenKey === undefined ? undefined : found[options.tokenKey];
  const listed = options.ownersKey === undefined ? undefined : found[options.ownersKey];
  const { owners, dropped } = parseOwners(listed ?? "");
  // Counted, never named: what was dropped isn't logged.
  if (dropped > 0) state.log({ code: "board.owners_invalid", count: dropped }, "warn");
  state.loaded = {
    stamp,
    refused: false,
    ...(token === undefined ? {} : { token }),
    ...(owners.length === 0 ? {} : { owners }),
  };
}

/** The settings now: the file's token unless GitHub refused it since the file last changed. */
export async function readBoardSettings(): Promise<BoardSettings> {
  const state = current();
  const options = state.options;
  if (!options) return {};
  if (state.checkedAt === undefined || state.now() - state.checkedAt >= ENV_CHECK_MS)
    state.pending ??= look(state, options).finally(() => {
      delete state.pending;
    });
  await state.pending;
  const loaded = state.loaded;
  return {
    ...(loaded?.token !== undefined && !loaded.refused ? { token: loaded.token } : {}),
    ...(loaded?.owners === undefined ? {} : { owners: loaded.owners }),
  };
}

/** The owners the Board is limited to now, or undefined when none are set. */
export async function boardOwners(): Promise<string[] | undefined> {
  return (await readBoardSettings()).owners;
}

/** GitHub refused the file's `token`: leave it be until the file changes. Logged with no value. */
export function refuseFileToken(token: string) {
  const state = current();
  const loaded = state.loaded;
  if (!loaded || loaded.token !== token || loaded.refused) return;
  loaded.refused = true;
  state.log({ code: "board.token_rejected" }, "warn");
}

/**
 * Which token the Board reads GitHub with, logged each time it changes. A host with no settings file
 * configured reads as it always did, and says nothing.
 */
export function noteTokenSource(source: "file" | "gh") {
  const state = current();
  if (!state.options || state.source === source) return;
  state.source = source;
  state.log({ code: "board.token_source", source }, "info");
}
